const express = require("express");
const mssql = require("mssql");
const repository = require("../../database/sqlserver_repository");
const { safeJsonStringArray, formatVndServer, parseEndTimestamp, audit, calculateTotals } = require("../../utils/formatters");
const { getSessionUser, requireAdmin } = require("../../middleware/auth");
const {
  publicVoucher,
  mapSqlServerVoucherRow,
  buildSqlServerVoucherJson,
  ssNewRequest,
  ssListActiveVouchers,
  ssGetVoucherByIdOrCode,
  ssValidateVoucherForOrder,
  ssBuildAllAdminVouchersWithStats,
  parseAdminVoucherInput
} = require("./voucher.service");

function validateVoucherDatesAndScope(data) {
  if (data.discount_type === "percent" && Number(data.discount_value) > 100) {
    return "Phần trăm giảm giá chỉ được từ 1% đến 100%.";
  }
  if (parseEndTimestamp(data.end_at) < Date.parse(data.start_at)) {
    return "Thời gian kết thúc phải sau hoặc bằng thời gian bắt đầu.";
  }
  if (data.scope_type === "region" && data.scope_regions.length === 0) {
    return "Vui lòng chọn ít nhất 1 khu vực áp dụng.";
  }
  if (data.scope_type === "tours" && data.scope_tour_ids.length === 0) {
    return "Vui lòng chọn ít nhất 1 tour áp dụng.";
  }
  return null;
}

function createVoucherRouter() {
  const router = express.Router();

  router.get("/api/v1/vouchers", async (req, res) => {
    try {
      const tourId = String(req.query.tour_id || req.query.tourId || "").trim();
      const tour = tourId ? await repository.getTourById(tourId, true) : null;
      const now = Date.now();
      const vouchers = await ssListActiveVouchers();
      const visible = vouchers.filter(voucher => {
        const start = Date.parse(voucher.start_at);
        const end = parseEndTimestamp(voucher.end_at);
        if (!Number.isNaN(start) && now < start) return false;
        if (!Number.isNaN(end) && now > end) return false;
        if (voucher.usage_limit > 0 && voucher.used_count >= voucher.usage_limit) return false;
        if (!tour) return !tourId;
        if (voucher.scope_type === "region") {
          return safeJsonStringArray(voucher.scope_regions_json).includes(tour.region);
        }
        if (voucher.scope_type === "tours") {
          const ids = safeJsonStringArray(voucher.scope_tour_ids_json).map(id => id.toUpperCase());
          return ids.includes(String(tour.id).toUpperCase());
        }
        return true;
      });
      res.json(visible.map(voucher => publicVoucher(voucher)));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải danh sách mã ưu đãi từ SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/vouchers/validate", async (req, res) => {
    try {
      const body = req.body || {};
      const code = body.code || body.voucher_code || body.voucherCode || "";
      const tourId = body.tour_id || body.tourId || "";
      const scheduleId = body.schedule_id || body.scheduleId || "";
      const adults = Math.max(1, parseInt(body.adults || 1, 10) || 1);
      const children = Math.max(0, parseInt(body.children || 0, 10) || 0);
      const infants = Math.max(0, parseInt(body.infants || 0, 10) || 0);
      const customerEmail = String(body.customer_email || body.customerEmail || "").trim();
      const customerPhone = String(body.customer_phone || body.customerPhone || "").trim();

      let tour = tourId ? await repository.getTourById(tourId, true) : null;
      if (!tour && scheduleId) {
        const schedule = await repository.getScheduleById(scheduleId, true);
        if (schedule) tour = await repository.getTourById(schedule.tour_id, true);
      }
      if (!tour) {
        return res.status(404).json({ valid: false, errorCode: "TOUR_NOT_FOUND", detail: "Không tìm thấy tour để kiểm tra điều kiện mã ưu đãi." });
      }

      const subtotal = calculateTotals(tour.price, adults, children, infants);
      const sessionUser = getSessionUser(req);
      const result = await ssValidateVoucherForOrder({
        code,
        tour,
        subtotal,
        sessionUser,
        resolvedUserId: sessionUser?.id || null,
        customerEmail,
        customerPhone
      });
      if (!result.ok) {
        return res.status(result.status || 422).json({
          valid: false,
          errorCode: result.errorCode,
          detail: result.detail,
          subtotalPrice: subtotal,
          discountAmount: 0,
          totalPrice: subtotal
        });
      }
      res.json({
        valid: true,
        voucher: result.voucher,
        subtotalPrice: result.subtotalPrice,
        discountAmount: result.discountAmount,
        totalPrice: result.finalTotal,
        message: `Áp dụng thành công mã ${result.voucher.code}: Giảm ${formatVndServer(result.discountAmount)}`
      });
    } catch (error) {
      res.status(503).json({ valid: false, detail: "Không thể xác thực mã ưu đãi trên SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/admin/vouchers", requireAdmin, async (req, res) => {
    try {
      res.json(await ssBuildAllAdminVouchersWithStats());
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải mã ưu đãi từ SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/admin/vouchers", requireAdmin, async (req, res) => {
    const parsed = parseAdminVoucherInput(req.body, false);
    if (parsed.error) return res.status(422).json({ detail: parsed.error });
    const data = parsed.data;
    const validationError = validateVoucherDatesAndScope(data);
    if (validationError) return res.status(422).json({ detail: validationError });

    try {
      if (await ssGetVoucherByIdOrCode(data.code)) {
        return res.status(409).json({ detail: `Mã ưu đãi "${data.code}" đã tồn tại.` });
      }
      const payload = buildSqlServerVoucherJson(data);
      const request = await ssNewRequest();
      request.input("actor", mssql.Int, Number(req.user.id) || null);
      request.input("code", mssql.NVarChar(100), data.code);
      request.input("payload", mssql.NVarChar(mssql.MAX), JSON.stringify(payload));
      const result = await request.query(`
        INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
        OUTPUT INSERTED.MaLog, INSERTED.DuLieuCu, INSERTED.DuLieuMoi, INSERTED.ThoiGian
        VALUES (@actor, N'VOUCHER_DEF', @code, @payload, SYSUTCDATETIME())
      `);
      const created = mapSqlServerVoucherRow(result.recordset[0]);
      await audit(req.user.id, "VOUCHER_CREATED", created.id, { code: data.code });
      res.status(201).json(publicVoucher(created, {
        activeRedemptions: 0, completedRedemptions: 0, totalDiscountGranted: 0,
        totalRevenue: 0, recentRedemptions: []
      }));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tạo mã ưu đãi trong SQL Server: " + error.message });
    }
  });

  router.patch("/api/v1/admin/vouchers/:voucher_id", requireAdmin, async (req, res) => {
    const parsed = parseAdminVoucherInput(req.body, true);
    if (parsed.error) return res.status(422).json({ detail: parsed.error });
    const data = parsed.data;
    try {
      const existing = await ssGetVoucherByIdOrCode(req.params.voucher_id);
      if (!existing) return res.status(404).json({ detail: "Không tìm thấy mã ưu đãi." });
      const merged = {
        code: data.code ?? existing.code,
        name: data.name ?? existing.name,
        description: data.description ?? existing.description,
        discount_type: data.discount_type ?? existing.discount_type,
        discount_value: data.discount_value ?? existing.discount_value,
        max_discount: Object.hasOwn(data, "max_discount") ? data.max_discount : existing.max_discount,
        min_order_value: data.min_order_value ?? existing.min_order_value,
        scope_type: data.scope_type ?? existing.scope_type,
        scope_regions: Object.hasOwn(data, "scope_regions") ? data.scope_regions : safeJsonStringArray(existing.scope_regions_json),
        scope_tour_ids: Object.hasOwn(data, "scope_tour_ids") ? data.scope_tour_ids : safeJsonStringArray(existing.scope_tour_ids_json),
        start_at: data.start_at ?? existing.start_at,
        end_at: data.end_at ?? existing.end_at,
        usage_limit: data.usage_limit ?? existing.usage_limit,
        per_user_limit: data.per_user_limit ?? existing.per_user_limit,
        target_audience: data.target_audience ?? existing.target_audience,
        active: Object.hasOwn(data, "active") ? data.active : existing.active
      };
      const validationError = validateVoucherDatesAndScope(merged);
      if (validationError) return res.status(422).json({ detail: validationError });
      if (Number(merged.usage_limit) > 0 && Number(merged.usage_limit) < Number(existing.used_count || 0)) {
        return res.status(422).json({ detail: `Tổng lượt sử dụng không được nhỏ hơn số lượt đã dùng (${existing.used_count}).` });
      }
      const duplicate = await ssGetVoucherByIdOrCode(merged.code);
      if (duplicate && duplicate.id !== existing.id) {
        return res.status(409).json({ detail: `Mã ưu đãi "${merged.code}" đã tồn tại.` });
      }

      const payload = buildSqlServerVoucherJson(merged, existing);
      const request = await ssNewRequest();
      request.input("actor", mssql.Int, Number(req.user.id) || null);
      request.input("maLog", mssql.BigInt, existing.maLog);
      request.input("code", mssql.NVarChar(100), merged.code);
      request.input("payload", mssql.NVarChar(mssql.MAX), JSON.stringify(payload));
      await request.query(`
        UPDATE dbo.AUDITLOG
        SET MaNguoiThucHien = @actor, DuLieuCu = @code, DuLieuMoi = @payload, ThoiGian = SYSUTCDATETIME()
        WHERE MaLog = @maLog AND HanhDong = N'VOUCHER_DEF'
      `);
      const updatedList = await ssBuildAllAdminVouchersWithStats();
      const updated = updatedList.find(item => item.id === existing.id);
      await audit(req.user.id, "VOUCHER_UPDATED", existing.id, { code: merged.code, active: Boolean(merged.active) });
      res.json(updated);
    } catch (error) {
      res.status(503).json({ detail: "Không thể cập nhật mã ưu đãi trong SQL Server: " + error.message });
    }
  });

  router.delete("/api/v1/admin/vouchers/:voucher_id", requireAdmin, async (req, res) => {
    try {
      const voucher = await ssGetVoucherByIdOrCode(req.params.voucher_id);
      if (!voucher) return res.status(404).json({ detail: "Không tìm thấy mã ưu đãi." });
      const request = await ssNewRequest();
      request.input("actor", mssql.Int, Number(req.user.id) || null);
      request.input("maLog", mssql.BigInt, voucher.maLog);
      await request.query(`
        DELETE FROM dbo.AUDITLOG
        OUTPUT DELETED.MaLog
        WHERE MaLog = @maLog AND HanhDong = N'VOUCHER_DEF'
      `);
      await audit(req.user.id, "VOUCHER_DELETED", voucher.id, { code: voucher.code });
      res.json({ status: "ok", id: voucher.id, code: voucher.code });
    } catch (error) {
      res.status(503).json({ detail: "Không thể xóa mã ưu đãi trong SQL Server: " + error.message });
    }
  });

  return router;
}

module.exports = { createVoucherRouter };
