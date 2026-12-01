const express = require("express");
const crypto = require("node:crypto");
const { db } = require("../../database/sqlite");
const { getRawPool, useSqlServerVouchers } = require("../../database/sqlserver");
const { safeJsonStringArray, formatVndServer, parseEndTimestamp, audit, calculateTotals } = require("../../utils/formatters");
const { getSessionUser, requireAdmin } = require("../../middleware/auth");
const {
  publicVoucher,
  validateVoucherForOrder,
  mapSqlServerVoucherRow,
  buildSqlServerVoucherJson,
  ssNewRequest,
  ssListActiveVouchers,
  ssGetVoucherByIdOrCode,
  ssValidateVoucherForOrder,
  ssBuildAllAdminVouchersWithStats,
  parseAdminVoucherInput,
  buildAdminVoucherStats
} = require("./voucher.service");

function createVoucherRouter() {
  const router = express.Router();

  router.get("/api/v1/vouchers", async (req, res) => {
    if (process.env.THAM_SQLSERVER_CATALOG_API_URL && !useSqlServerVouchers()) {
      return res.json([]);
    }
    try {
      const tourId = String(req.query.tour_id || req.query.tourId || "").trim();
      const tour = tourId ? db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").get(tourId) : null;
      const now = Date.now();
      const rows = useSqlServerVouchers()
        ? await ssListActiveVouchers()
        : db.prepare("SELECT * FROM vouchers WHERE active = 1 ORDER BY created_at DESC").all();

      const visible = rows
        .filter(v => {
          const startMs = Date.parse(v.start_at);
          const endMs = parseEndTimestamp(v.end_at);
          if (!isNaN(startMs) && now < startMs) return false;
          if (!isNaN(endMs) && now > endMs) return false;
          const limit = Number(v.usage_limit || 0);
          if (limit > 0 && Number(v.used_count || 0) >= limit) return false;
          if (tour) {
            if (v.scope_type === "region") {
              return safeJsonStringArray(v.scope_regions_json).includes(tour.region);
            }
            if (v.scope_type === "tours") {
              const ids = safeJsonStringArray(v.scope_tour_ids_json).map(x => String(x).toUpperCase());
              return ids.includes(String(tour.id).toUpperCase());
            }
          }
          return true;
        })
        .map(v => publicVoucher(v));
      res.json(visible);
    } catch (err) {
      res.status(503).json({ detail: "Không thể tải danh sách mã ưu đãi: " + err.message });
    }
  });

  router.post("/api/v1/vouchers/validate", async (req, res) => {
    if (process.env.THAM_SQLSERVER_CATALOG_API_URL && !useSqlServerVouchers()) {
      return res.status(503).json({ valid: false, detail: "Chế độ chỉ đọc SQL Server không hỗ trợ xác thực mã ưu đãi." });
    }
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

      let tour = tourId ? db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").get(tourId) : null;
      if (!tour && scheduleId) {
        const sched = db.prepare("SELECT * FROM schedules WHERE id = ? AND active = 1").get(scheduleId);
        if (sched) tour = db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").get(sched.tour_id);
      }
      if (!tour) {
        return res.status(404).json({ valid: false, errorCode: "TOUR_NOT_FOUND", detail: "Không tìm thấy tour để kiểm tra điều kiện mã ưu đãi." });
      }

      const subtotal = calculateTotals(tour.price, adults, children, infants);
      const sessionUser = getSessionUser(req);
      const params = {
        code,
        tour,
        subtotal,
        sessionUser,
        resolvedUserId: sessionUser?.id || null,
        customerEmail,
        customerPhone
      };
      const result = useSqlServerVouchers()
        ? await ssValidateVoucherForOrder(params)
        : validateVoucherForOrder(params);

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
    } catch (err) {
      res.status(503).json({ valid: false, detail: "Lỗi kiểm tra mã ưu đãi trên máy chủ: " + err.message });
    }
  });

  router.get("/api/v1/admin/vouchers", requireAdmin, async (req, res) => {
    try {
      if (useSqlServerVouchers()) {
        const list = await ssBuildAllAdminVouchersWithStats();
        return res.json(list);
      }
      const rows = db.prepare("SELECT * FROM vouchers ORDER BY created_at DESC").all();
      res.json(rows.map(v => publicVoucher(v, buildAdminVoucherStats(v.id))));
    } catch (err) {
      res.status(503).json({ detail: "Lỗi tải mã ưu đãi từ SQL Server: " + err.message });
    }
  });

  router.post("/api/v1/admin/vouchers", requireAdmin, async (req, res) => {
    const parsed = parseAdminVoucherInput(req.body, false);
    if (parsed.error) return res.status(422).json({ detail: parsed.error });
    const d = parsed.data;

    if (d.discount_type === "percent" && d.discount_value > 100) {
      return res.status(422).json({ detail: "Phần trăm giảm giá chỉ được từ 1% đến 100%." });
    }
    if (parseEndTimestamp(d.end_at) < Date.parse(d.start_at)) {
      return res.status(422).json({ detail: "Thời gian kết thúc phải sau hoặc bằng thời gian bắt đầu." });
    }
    if (d.scope_type === "region" && d.scope_regions.length === 0) {
      return res.status(422).json({ detail: "Vui lòng chọn ít nhất 1 khu vực áp dụng." });
    }
    if (d.scope_type === "tours" && d.scope_tour_ids.length === 0) {
      return res.status(422).json({ detail: "Vui lòng chọn ít nhất 1 tour áp dụng." });
    }

    if (useSqlServerVouchers()) {
      try {
        const existing = await ssGetVoucherByIdOrCode(d.code);
        if (existing) return res.status(409).json({ detail: `Mã ưu đãi "${d.code}" đã tồn tại.` });
        const payload = buildSqlServerVoucherJson(d);
        const ssReq = ssNewRequest(getRawPool());
        ssReq.input("code", d.code);
        ssReq.input("payload", JSON.stringify(payload));
        const insRes = await ssReq.query(`
          INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
          OUTPUT INSERTED.*
          VALUES (NULL, N'VOUCHER_DEF', @code, @payload, GETDATE())
        `);
        const created = mapSqlServerVoucherRow(insRes.recordset?.[0]);
        audit(req.user.id, "VOUCHER_CREATED", created.id, { code: d.code, backend: "sqlserver_12table" });
        return res.status(201).json(publicVoucher(created, {
          activeRedemptions: 0,
          completedRedemptions: 0,
          totalDiscountGranted: 0,
          totalRevenue: 0,
          recentRedemptions: []
        }));
      } catch (err) {
        return res.status(503).json({ detail: "Lỗi tạo mã ưu đãi trên SQL Server: " + err.message });
      }
    }

    const dup = db.prepare("SELECT id FROM vouchers WHERE UPPER(code) = ?").get(d.code);
    if (dup) return res.status(409).json({ detail: `Mã ưu đãi "${d.code}" đã tồn tại.` });

    const id = "VCH-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO vouchers (
        id, code, name, description, discount_type, discount_value, max_discount, min_order_value,
        scope_type, scope_regions_json, scope_tour_ids_json, start_at, end_at,
        usage_limit, used_count, per_user_limit, target_audience, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
    `).run(
      id, d.code, d.name, d.description, d.discount_type, d.discount_value, d.max_discount, d.min_order_value,
      d.scope_type, JSON.stringify(d.scope_regions), JSON.stringify(d.scope_tour_ids),
      d.start_at, d.end_at, d.usage_limit, d.per_user_limit, d.target_audience, d.active, now, now
    );

    const created = db.prepare("SELECT * FROM vouchers WHERE id = ?").get(id);
    audit(req.user.id, "VOUCHER_CREATED", id, { code: d.code });
    res.status(201).json(publicVoucher(created, buildAdminVoucherStats(id)));
  });

  router.patch("/api/v1/admin/vouchers/:voucher_id", requireAdmin, async (req, res) => {
    const { voucher_id } = req.params;
    const parsed = parseAdminVoucherInput(req.body, true);
    if (parsed.error) return res.status(422).json({ detail: parsed.error });
    const d = parsed.data;

    if (useSqlServerVouchers()) {
      try {
        const existing = await ssGetVoucherByIdOrCode(voucher_id);
        if (!existing) return res.status(404).json({ detail: "Không tìm thấy mã ưu đãi." });

        const merged = {
          code: d.code ?? existing.code,
          name: d.name ?? existing.name,
          description: d.description ?? existing.description,
          discount_type: d.discount_type ?? existing.discount_type,
          discount_value: d.discount_value ?? existing.discount_value,
          max_discount: Object.hasOwn(d, "max_discount") ? d.max_discount : existing.max_discount,
          min_order_value: d.min_order_value ?? existing.min_order_value,
          scope_type: d.scope_type ?? existing.scope_type,
          scope_regions: Object.hasOwn(d, "scope_regions") ? d.scope_regions : safeJsonStringArray(existing.scope_regions_json),
          scope_tour_ids: Object.hasOwn(d, "scope_tour_ids") ? d.scope_tour_ids : safeJsonStringArray(existing.scope_tour_ids_json),
          start_at: d.start_at ?? existing.start_at,
          end_at: d.end_at ?? existing.end_at,
          usage_limit: d.usage_limit ?? existing.usage_limit,
          per_user_limit: d.per_user_limit ?? existing.per_user_limit,
          target_audience: d.target_audience ?? existing.target_audience,
          active: Object.hasOwn(d, "active") ? d.active : existing.active
        };

        if (merged.discount_type === "percent" && Number(merged.discount_value) > 100) {
          return res.status(422).json({ detail: "Phần trăm giảm giá chỉ được từ 1% đến 100%." });
        }
        if (parseEndTimestamp(merged.end_at) < Date.parse(merged.start_at)) {
          return res.status(422).json({ detail: "Thời gian kết thúc phải sau hoặc bằng thời gian bắt đầu." });
        }
        if (merged.scope_type === "region" && merged.scope_regions.length === 0) {
          return res.status(422).json({ detail: "Vui lòng chọn ít nhất 1 khu vực áp dụng." });
        }
        if (merged.scope_type === "tours" && merged.scope_tour_ids.length === 0) {
          return res.status(422).json({ detail: "Vui lòng chọn ít nhất 1 tour áp dụng." });
        }
        if (Number(merged.usage_limit) > 0 && Number(merged.usage_limit) < Number(existing.used_count || 0)) {
          return res.status(422).json({ detail: `Tổng lượt sử dụng không được nhỏ hơn số lượt đã dùng (${existing.used_count}).` });
        }

        const dupCheck = await ssGetVoucherByIdOrCode(merged.code);
        if (dupCheck && dupCheck.id !== existing.id) {
          return res.status(409).json({ detail: `Mã ưu đãi "${merged.code}" đã tồn tại.` });
        }

        const payload = buildSqlServerVoucherJson(merged, existing);
        const ssReq = ssNewRequest(getRawPool());
        ssReq.input("maLog", existing.maLog);
        ssReq.input("code", merged.code);
        ssReq.input("payload", JSON.stringify(payload));
        await ssReq.query(`
          UPDATE dbo.AUDITLOG
          SET DuLieuCu = @code, DuLieuMoi = @payload
          WHERE MaLog = @maLog AND HanhDong = N'VOUCHER_DEF'
        `);

        const allWithStats = await ssBuildAllAdminVouchersWithStats();
        const updated = allWithStats.find(item => item.id === existing.id);
        audit(req.user.id, "VOUCHER_UPDATED", existing.id, { code: merged.code, active: Boolean(merged.active), backend: "sqlserver_12table" });
        return res.json(updated);
      } catch (err) {
        return res.status(503).json({ detail: "Lỗi cập nhật mã ưu đãi trên SQL Server: " + err.message });
      }
    }

    const existing = db.prepare("SELECT * FROM vouchers WHERE id = ? OR UPPER(code) = UPPER(?)").get(voucher_id, voucher_id);
    if (!existing) return res.status(404).json({ detail: "Không tìm thấy mã ưu đãi." });

    const merged = {
      code: d.code ?? existing.code,
      name: d.name ?? existing.name,
      description: d.description ?? existing.description,
      discount_type: d.discount_type ?? existing.discount_type,
      discount_value: d.discount_value ?? existing.discount_value,
      max_discount: Object.hasOwn(d, "max_discount") ? d.max_discount : existing.max_discount,
      min_order_value: d.min_order_value ?? existing.min_order_value,
      scope_type: d.scope_type ?? existing.scope_type,
      scope_regions: Object.hasOwn(d, "scope_regions") ? d.scope_regions : safeJsonStringArray(existing.scope_regions_json),
      scope_tour_ids: Object.hasOwn(d, "scope_tour_ids") ? d.scope_tour_ids : safeJsonStringArray(existing.scope_tour_ids_json),
      start_at: d.start_at ?? existing.start_at,
      end_at: d.end_at ?? existing.end_at,
      usage_limit: d.usage_limit ?? existing.usage_limit,
      per_user_limit: d.per_user_limit ?? existing.per_user_limit,
      target_audience: d.target_audience ?? existing.target_audience,
      active: Object.hasOwn(d, "active") ? d.active : existing.active
    };

    if (merged.discount_type === "percent" && Number(merged.discount_value) > 100) {
      return res.status(422).json({ detail: "Phần trăm giảm giá chỉ được từ 1% đến 100%." });
    }
    if (parseEndTimestamp(merged.end_at) < Date.parse(merged.start_at)) {
      return res.status(422).json({ detail: "Thời gian kết thúc phải sau hoặc bằng thời gian bắt đầu." });
    }
    if (merged.scope_type === "region" && merged.scope_regions.length === 0) {
      return res.status(422).json({ detail: "Vui lòng chọn ít nhất 1 khu vực áp dụng." });
    }
    if (merged.scope_type === "tours" && merged.scope_tour_ids.length === 0) {
      return res.status(422).json({ detail: "Vui lòng chọn ít nhất 1 tour áp dụng." });
    }
    if (Number(merged.usage_limit) > 0 && Number(merged.usage_limit) < Number(existing.used_count || 0)) {
      return res.status(422).json({ detail: `Tổng lượt sử dụng không được nhỏ hơn số lượt đã dùng (${existing.used_count}).` });
    }

    const dup = db.prepare("SELECT id FROM vouchers WHERE UPPER(code) = ? AND id != ?").get(merged.code, existing.id);
    if (dup) return res.status(409).json({ detail: `Mã ưu đãi "${merged.code}" đã tồn tại.` });

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE vouchers SET
        code = ?, name = ?, description = ?, discount_type = ?, discount_value = ?,
        max_discount = ?, min_order_value = ?, scope_type = ?, scope_regions_json = ?,
        scope_tour_ids_json = ?, start_at = ?, end_at = ?, usage_limit = ?,
        per_user_limit = ?, target_audience = ?, active = ?, updated_at = ?
      WHERE id = ?
    `).run(
      merged.code, merged.name, merged.description, merged.discount_type, merged.discount_value,
      merged.max_discount, merged.min_order_value, merged.scope_type,
      JSON.stringify(merged.scope_regions), JSON.stringify(merged.scope_tour_ids),
      merged.start_at, merged.end_at, merged.usage_limit, merged.per_user_limit,
      merged.target_audience, merged.active ? 1 : 0, now, existing.id
    );

    const updated = db.prepare("SELECT * FROM vouchers WHERE id = ?").get(existing.id);
    audit(req.user.id, "VOUCHER_UPDATED", existing.id, { code: merged.code, active: Boolean(merged.active) });
    res.json(publicVoucher(updated, buildAdminVoucherStats(existing.id)));
  });

  router.delete("/api/v1/admin/vouchers/:voucher_id", requireAdmin, async (req, res) => {
    const { voucher_id } = req.params;
    if (useSqlServerVouchers()) {
      try {
        const existing = await ssGetVoucherByIdOrCode(voucher_id);
        if (!existing) return res.status(404).json({ detail: "Không tìm thấy mã ưu đãi." });
        const ssReq = ssNewRequest(getRawPool());
        ssReq.input("maLog", existing.maLog);
        await ssReq.query("DELETE FROM dbo.AUDITLOG WHERE MaLog = @maLog AND HanhDong = N'VOUCHER_DEF'");
        audit(req.user.id, "VOUCHER_DELETED", existing.id, { code: existing.code, backend: "sqlserver_12table" });
        return res.json({ status: "ok", id: existing.id, code: existing.code });
      } catch (err) {
        return res.status(503).json({ detail: "Lỗi xóa mã ưu đãi trên SQL Server: " + err.message });
      }
    }

    const existing = db.prepare("SELECT * FROM vouchers WHERE id = ? OR UPPER(code) = UPPER(?)").get(voucher_id, voucher_id);
    if (!existing) return res.status(404).json({ detail: "Không tìm thấy mã ưu đãi." });

    db.prepare("DELETE FROM vouchers WHERE id = ?").run(existing.id);
    audit(req.user.id, "VOUCHER_DELETED", existing.id, { code: existing.code });
    res.json({ status: "ok", id: existing.id, code: existing.code });
  });

  return router;
}

module.exports = { createVoucherRouter };
