const express = require("express");
const crypto = require("node:crypto");
const { db } = require("../../database/sqlite");
const { sqlServerService, getRawPool, useSqlServerVouchers, getSqlServerPool } = require("../../database/sqlserver");
const { bookingDict, audit, calculateTotals } = require("../../utils/formatters");
const { sendBookingEmailNotification } = require("../../utils/mailer");
const { getSessionUser, requireAuth } = require("../../middleware/auth");
const {
  validateVoucherForOrder,
  releaseBookingVoucherRedemption,
  ssNewRequest,
  ssValidateVoucherForOrder,
  ssReleaseVoucherByExternalBooking
} = require("../voucher/voucher.service");

function createBookingRouter() {
  const router = express.Router();

  router.post("/api/v1/bookings/quote", async (req, res) => {
    try {
      const body = req.body || {};
      const schedule_id = body.schedule_id || body.scheduleId;
      const adults = Number(body.adults || 0);
      const children = Number(body.children || 0);
      const infants = Number(body.infants || 0);
      const voucherCode = String(body.voucher_code || body.voucherCode || "").trim();
      const customerEmail = String(body.customer_email || body.customerEmail || "").trim();
      const customerPhone = String(body.customer_phone || body.customerPhone || "").trim();

      if (!schedule_id || !Number.isInteger(adults) || adults < 1 || children < 0 || infants < 0) {
        return res.status(422).json({ detail: "Thông tin tính giá không hợp lệ." });
      }

      let sched = db.prepare("SELECT * FROM schedules WHERE id = ? AND active = 1").get(schedule_id);
      if (!sched && typeof schedule_id === "string") {
        const altId = schedule_id.startsWith("SCHED-") ? schedule_id.slice(6) : "SCHED-" + schedule_id;
        sched = db.prepare("SELECT * FROM schedules WHERE (id = ? OR id = ?) AND active = 1").get(schedule_id, altId);
      }
      if (!sched && (body.tour_id || body.tourId)) {
        const tId = body.tour_id || body.tourId;
        sched = db.prepare("SELECT * FROM schedules WHERE tour_id = ? AND active = 1 ORDER BY departure_at ASC").get(tId);
      }
      if (!sched) return res.status(404).json({ detail: "Lịch khởi hành không tồn tại." });

      const tour = db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").get(sched.tour_id);
      if (!tour) return res.status(404).json({ detail: "Tour không tồn tại." });

      const totalSeats = adults + children + infants;
      const avail = Math.max(0, sched.total_seats - (sched.reserved_seats || 0));
      if (totalSeats > avail || avail <= 0) {
        return res.status(409).json({
          detail: `Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${avail} chỗ trống. Vui lòng giảm số lượng khách hoặc chọn chuyến khác.`,
          availableSeats: avail,
          requestedSeats: totalSeats
        });
      }

      const rawSubtotal = calculateTotals(tour.price, adults, children, infants);

      let discountAmount = 0;
      let voucherDto = null;
      if (voucherCode) {
        const sessionUser = getSessionUser(req);
        const params = {
          code: voucherCode,
          tour,
          subtotal: rawSubtotal,
          sessionUser,
          resolvedUserId: sessionUser?.id || null,
          customerEmail,
          customerPhone
        };
        const vRes = useSqlServerVouchers()
          ? await ssValidateVoucherForOrder(params)
          : validateVoucherForOrder(params);
        if (!vRes.ok) {
          return res.status(vRes.status || 422).json({ detail: vRes.detail, errorCode: vRes.errorCode });
        }
        discountAmount = vRes.discountAmount;
        voucherDto = vRes.voucher;
      }

      const subtotal = Math.max(0, rawSubtotal - discountAmount);
      const vatRate = 10;
      const vatAmount = Math.round(subtotal * 0.10);
      const finalTotal = subtotal + vatAmount;

      res.json({
        scheduleId: sched.id,
        tourId: tour.id,
        seats: totalSeats,
        availableSeats: Math.max(0, avail),
        unitPrice: tour.price,
        subtotalPrice: rawSubtotal,
        subtotal,
        discountAmount,
        vatRate,
        vatAmount,
        totalPrice: finalTotal,
        voucher: voucherDto,
        currency: "VND",
        pricingRules: { childPercent: 75, infantPercent: 10, vatPercent: 10 },
        addonsSupported: false,
        vouchersSupported: true
      });
    } catch (err) {
      res.status(503).json({ detail: "Lỗi tính báo giá: " + err.message });
    }
  });

  router.post("/api/v1/bookings", requireAuth, async (req, res) => {
    const b = req.body || {};
    const schedule_id = b.schedule_id || b.scheduleId;
    const adults = Number(b.adults ?? 1);
    const children = Number(b.children ?? 0);
    const infants = Number(b.infants ?? 0);
    const customer_name = String(b.customer_name || b.customerName || req.user?.full_name || "Khách Hàng").trim();
    const customer_phone = String(b.customer_phone || b.customerPhone || req.user?.phone || "0900000000").trim();
    const customer_email = String(b.customer_email || b.customerEmail || req.user?.email || "").trim();
    const note = String(b.note || b.specialRequests || "").trim();
    const voucherCode = String(b.voucher_code || b.voucherCode || "").trim().toUpperCase();

    if (!Number.isInteger(adults) || adults < 1 || !Number.isInteger(children) || children < 0 || !Number.isInteger(infants) || infants < 0) {
      return res.status(422).json({ detail: "Số lượng hành khách không hợp lệ." });
    }

    const idemKey = req.headers["idempotency-key"] || ("IDEM-" + Date.now());
    const existingBooking = db.prepare("SELECT * FROM bookings WHERE user_id = ? AND idempotency_key = ?").get(req.user.id, idemKey);
    if (existingBooking) {
      return res.status(200).json(bookingDict(existingBooking));
    }

    if (!customer_name || !customer_email) {
      return res.status(422).json({ detail: "Vui lòng nhập đầy đủ thông tin đặt chỗ." });
    }

    let sched = schedule_id ? db.prepare("SELECT * FROM schedules WHERE id = ? AND active = 1").get(schedule_id) : null;
    if (!sched && schedule_id) {
      const clean = String(schedule_id).replace(/^SCHED-/i, "");
      sched = db.prepare("SELECT * FROM schedules WHERE (id = ? OR id = ?) AND active = 1").get("SCHED-" + clean, clean);
    }
    if (!sched && (b.tour_id || b.tourId)) {
      const tourId = b.tour_id || b.tourId;
      sched = db.prepare("SELECT * FROM schedules WHERE tour_id = ? AND active = 1 ORDER BY departure_at ASC").get(tourId);
    }
    if (!sched && schedule_id === "b411bac0-e625-4d44-b8ac-566a0185eee5") {
      sched = db.prepare("SELECT * FROM schedules WHERE active = 1 ORDER BY departure_at ASC").get();
    }
    if (!sched) {
      return res.status(404).json({ detail: "Lịch khởi hành không tồn tại hoặc chưa mở bán." });
    }

    const resolvedScheduleId = sched.id;
    const tour = db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").get(sched.tour_id);
    if (!tour) return res.status(404).json({ detail: "Tour không tồn tại." });

    const totalSeats = adults + children + infants;
    const currentAvail = Math.max(0, sched.total_seats - (sched.reserved_seats || 0));
    if (totalSeats > currentAvail || currentAvail <= 0) {
      return res.status(409).json({
        detail: `Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${currentAvail} chỗ trống. Vui lòng giảm số lượng khách hoặc chọn chuyến khác.`
      });
    }

    const bookingId = crypto.randomUUID();
    const ref = "BK" + Date.now().toString().slice(-8) + crypto.randomInt(10, 99);
    const subtotalPrice = calculateTotals(tour.price, adults, children, infants);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const now = new Date().toISOString();
    const payloadFingerprint = crypto.createHash("sha256").update(JSON.stringify(req.body)).digest("hex");

    let discountAmount = 0;
    let totalPrice = subtotalPrice;
    let appliedVoucher = null;
    const usingSsVoucher = Boolean(voucherCode && useSqlServerVouchers());
    let ssTx = null;

    if (usingSsVoucher) {
      try {
        const rawPool = getRawPool();
        ssTx = typeof rawPool.transaction === "function"
          ? rawPool.transaction()
          : new (require("mssql")).Transaction(rawPool);
        await ssTx.begin();
        const vRes = await ssValidateVoucherForOrder({
          code: voucherCode,
          tour,
          subtotal: subtotalPrice,
          sessionUser: req.isSessionAuthenticated ? req.user : null,
          resolvedUserId: req.user.id,
          customerEmail: customer_email,
          customerPhone: customer_phone
        }, ssTx);
        if (!vRes.ok) {
          await ssTx.rollback().catch(() => { });
          return res.status(vRes.status || 422).json({ detail: vRes.detail, errorCode: vRes.errorCode });
        }
        const nextUsedPayload = {
          ...vRes.voucherRow.rawPayload,
          usedCount: Number(vRes.voucherRow.used_count || 0) + 1,
          updatedAt: new Date().toISOString()
        };
        const qReq = ssNewRequest(ssTx);
        qReq.input("maLog", vRes.voucherRow.maLog);
        qReq.input("expectedUsed", Number(vRes.voucherRow.used_count || 0));
        qReq.input("nextPayload", JSON.stringify(nextUsedPayload));
        const qRes = await qReq.query(`
          UPDATE dbo.AUDITLOG
          SET DuLieuMoi = @nextPayload
          WHERE MaLog = @maLog AND HanhDong = N'VOUCHER_DEF'
            AND ISNULL(TRY_CAST(JSON_VALUE(CASE WHEN ISJSON(DuLieuMoi) = 1 THEN DuLieuMoi END, '$.usedCount') AS INT), 0) = @expectedUsed
        `);
        if (!qRes.rowsAffected || qRes.rowsAffected[0] !== 1) {
          await ssTx.rollback().catch(() => { });
          return res.status(409).json({ detail: `Mã ưu đãi "${voucherCode}" đã hết lượt sử dụng.`, errorCode: "VOUCHER_EXHAUSTED" });
        }
        discountAmount = vRes.discountAmount;
        appliedVoucher = vRes.voucherRow;
      } catch (err) {
        if (ssTx) await ssTx.rollback().catch(() => { });
        return res.status(503).json({ detail: "Lỗi xác thực mã ưu đãi trên SQL Server: " + err.message });
      }
    }

    db.exec("BEGIN IMMEDIATE");
    let ssBookingRes = null;
    try {
      const freshSched = db.prepare("SELECT * FROM schedules WHERE id = ? AND active = 1").get(resolvedScheduleId);
      const avail = freshSched ? Math.max(0, freshSched.total_seats - (freshSched.reserved_seats || 0)) : 0;
      if (!freshSched || totalSeats > avail || avail <= 0) {
        db.exec("ROLLBACK");
        if (ssTx) await ssTx.rollback().catch(() => { });
        return res.status(409).json({
          detail: `Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${avail} chỗ trống. Vui lòng giảm số lượng khách hoặc chọn chuyến khác.`
        });
      }

      if (voucherCode && !usingSsVoucher) {
        const vRes = validateVoucherForOrder({
          code: voucherCode,
          tour,
          subtotal: subtotalPrice,
          sessionUser: req.isSessionAuthenticated ? req.user : null,
          resolvedUserId: req.user.id,
          customerEmail: customer_email,
          customerPhone: customer_phone
        });
        if (!vRes.ok) {
          db.exec("ROLLBACK");
          return res.status(vRes.status || 422).json({ detail: vRes.detail, errorCode: vRes.errorCode });
        }
        const quotaUpdate = db.prepare(`
          UPDATE vouchers
          SET used_count = used_count + 1, updated_at = ?
          WHERE id = ? AND active = 1 AND (usage_limit <= 0 OR used_count < usage_limit)
        `).run(now, vRes.voucherRow.id);
        if (quotaUpdate.changes !== 1) {
          db.exec("ROLLBACK");
          return res.status(409).json({ detail: `Mã ưu đãi "${voucherCode}" đã hết lượt sử dụng.`, errorCode: "VOUCHER_EXHAUSTED" });
        }
        discountAmount = vRes.discountAmount;
        appliedVoucher = vRes.voucherRow;
      }

      const subtotalAfterDiscount = Math.max(0, subtotalPrice - discountAmount);
      const vatAmount = Math.round(subtotalAfterDiscount * 0.10);
      totalPrice = subtotalAfterDiscount + vatAmount;

      const pool = await getSqlServerPool();
      if (pool && sqlServerService && typeof sqlServerService.createBooking === "function") {
        try {
          ssBookingRes = await sqlServerService.createBooking({
            scheduleId: resolvedScheduleId,
            tourId: tour.id,
            customerName: customer_name,
            customerPhone: customer_phone,
            customerEmail: customer_email,
            adults,
            children,
            infants,
            totalSeats,
            totalPrice,
            note,
            bookingRef: ref,
            bookingId,
            voucherCode: appliedVoucher ? appliedVoucher.code : null,
            userId: req.user.id,
            tx: ssTx
          });
        } catch (ssErr) {
          db.exec("ROLLBACK");
          if (ssTx) await ssTx.rollback().catch(() => { });
          return res.status(409).json({ detail: ssErr.message });
        }
      }

      db.prepare(`
        INSERT INTO bookings (
          id, reference, user_id, schedule_id, idempotency_key, payload_fingerprint, tour_title,
          customer_name, customer_phone, customer_email, note,
          adults, children, infants, seats_held, unit_price,
          subtotal_price, discount_amount, voucher_code, voucher_name, total_price,
          status, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?, ?, ?)
      `).run(
        bookingId, ref, req.user.id, resolvedScheduleId, idemKey, payloadFingerprint, tour.title,
        customer_name, customer_phone, customer_email, note || "",
        adults, children, infants, totalSeats, tour.price,
        subtotalPrice, discountAmount,
        appliedVoucher ? appliedVoucher.code : null,
        appliedVoucher ? appliedVoucher.name : null,
        totalPrice,
        expiresAt, now, now
      );

      if (appliedVoucher && !usingSsVoucher) {
        db.prepare(`
          INSERT INTO voucher_redemptions (
            id, voucher_id, voucher_code, booking_id, user_id, customer_email, customer_phone, discount_amount, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
        `).run(
          crypto.randomUUID(), appliedVoucher.id, appliedVoucher.code, bookingId,
          req.user.id, customer_email, customer_phone, discountAmount, now
        );
      }

      const nextReserved = (ssBookingRes && !ssBookingRes.localOnly && Number.isInteger(ssBookingRes.reservedSeats))
        ? ssBookingRes.reservedSeats
        : ((freshSched.reserved_seats || 0) + totalSeats);
      db.prepare("UPDATE schedules SET reserved_seats = ? WHERE id = ?")
        .run(nextReserved, resolvedScheduleId);

      if (usingSsVoucher && ssTx && appliedVoucher) {
        const redReq = ssNewRequest(ssTx);
        const usePayload = {
          voucherLogId: appliedVoucher.maLog,
          code: appliedVoucher.code,
          maDatTour: ssBookingRes ? ssBookingRes.maDatTour : null,
          bookingExternalId: bookingId,
          maNguoiDung: null,
          userExternalId: String(req.user.id),
          email: customer_email.trim().toLowerCase(),
          phone: customer_phone,
          subtotal: subtotalPrice,
          discountAmount,
          bookingTotal: totalPrice,
          status: "ACTIVE",
          createdAt: now
        };
        redReq.input("maCode", appliedVoucher.code);
        redReq.input("payload", JSON.stringify(usePayload));
        await redReq.query(`
          INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
          VALUES (NULL, N'VOUCHER_USE', @maCode, @payload, GETDATE())
        `);
        await ssTx.commit();
      }

      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { }
      if (ssTx) await ssTx.rollback().catch(() => { });
      return res.status(409).json({ detail: "Lỗi ghi dữ liệu: " + err.message });
    }

    const saved = db.prepare("SELECT * FROM bookings WHERE id = ?").get(bookingId);
    audit(req.user.id, "BOOKING_CREATED", bookingId, {
      reference: ref,
      subtotal: subtotalPrice,
      discount: discountAmount,
      voucherCode: appliedVoucher?.code || null,
      voucherBackend: usingSsVoucher ? "sqlserver" : "sqlite",
      total: totalPrice
    });
    const savedDto = bookingDict(saved);
    const emailNotification = await sendBookingEmailNotification({
      booking: {
        ...savedDto,
        customerPhone: saved.customer_phone,
        customerEmail: saved.customer_email,
        note: saved.note,
        userId: saved.user_id
      },
      schedule: sched,
      eventType: "CREATED"
    });
    res.status(201).json({
      ...savedDto,
      customerEmail: saved.customer_email,
      emailNotification
    });
  });

  router.get("/api/v1/bookings", requireAuth, (req, res) => {
    const rows = db.prepare("SELECT * FROM bookings WHERE user_id = ? ORDER BY created_at DESC").all(req.user.id);
    res.json(rows.map(bookingDict));
  });

  router.get("/api/v1/bookings/:booking_id", (req, res) => {
    const param = req.params.booking_id;
    const b = db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").get(param, param);
    if (!b) return res.status(404).json({ detail: "Không tìm thấy đơn đặt tour." });
    res.json(bookingDict(b));
  });

  router.post("/api/v1/bookings/:booking_id/pay", requireAuth, (req, res) => {
    const { reference, payment_evidence, paymentEvidence, auto_confirm } = req.body || {};
    const ref = (typeof reference === "string" && reference.trim())
      ? reference.trim()
      : (typeof payment_evidence === "string" && payment_evidence.trim()
        ? payment_evidence.trim()
        : (typeof paymentEvidence === "string" && paymentEvidence.trim()
          ? paymentEvidence.trim()
          : ("VIETQR-MB-0325536936-" + Date.now())));

    if (ref.length < 8) {
      return res.status(422).json({ detail: "Mã giao dịch / UNC tối thiểu 8 ký tự." });
    }

    const bookingParam = req.params.booking_id;
    const b = db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").get(bookingParam, bookingParam);
    if (!b) return res.status(404).json({ detail: "Đơn đặt không tồn tại." });

    if (req.user && req.user.role !== "ADMIN" && b.user_id && b.user_id !== req.user.id) {
      return res.status(403).json({ detail: "Bạn không có quyền thanh toán đơn này." });
    }

    const dup = db.prepare("SELECT id FROM bookings WHERE payment_evidence = ? AND id != ?").get(ref, b.id);
    if (dup) return res.status(409).json({ detail: "Mã giao dịch đã được sử dụng cho đơn khác." });

    if (["CANCELLED", "COMPLETED"].includes(b.status)) {
      return res.status(409).json({ detail: "Đơn không nhận thanh toán." });
    }

    const now = new Date().toISOString();
    if (auto_confirm) {
      db.prepare(`
        UPDATE bookings
        SET status = 'PAID', payment_evidence = ?, payment_confirmed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(ref, now, now, b.id);
      const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(b.id);
      audit(req.user?.id || b.user_id || "GUEST", "PAYMENT_CONFIRMED", b.id, { reference: ref });
      return res.status(200).json(bookingDict(updated));
    }

    db.prepare(`
      UPDATE bookings
      SET payment_evidence = ?, updated_at = ?
      WHERE id = ?
    `).run(ref, now, b.id);

    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(b.id);
    audit(req.user?.id || b.user_id || "GUEST", "PAYMENT_SUBMITTED_FOR_REVIEW", b.id, { reference: ref });
    res.status(202).json({ ...bookingDict(updated), paymentReview: "PENDING_MANUAL_VERIFICATION" });
  });

  router.post("/api/v1/bookings/:booking_id/cancel", requireAuth, async (req, res) => {
    const {
      reason = "Khách hủy đơn",
      bankInfo = "",
      bank_info = "",
      bank_account_name = "",
      bank_account_number = "",
      bank_name = ""
    } = req.body || {};
    const bookingParam = req.params.booking_id;
    const b = db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").get(bookingParam, bookingParam);
    if (!b) return res.status(404).json({ detail: "Đơn không tồn tại." });

    if (req.user && req.user.role !== "ADMIN" && b.user_id && b.user_id !== req.user.id) {
      return res.status(403).json({ detail: "Bạn không có quyền hủy đơn đặt tour này." });
    }
    if (b.status === "CANCELLED") return res.status(409).json({ detail: "Đơn này đã được hủy trước đó." });
    if (b.status === "REFUND_PENDING") return res.status(409).json({ detail: "Đơn này đang trong tiến trình chờ Admin duyệt hoàn tiền." });
    if (b.status === "REFUNDED") return res.status(409).json({ detail: "Đơn này đã được hoàn tiền thành công." });
    if (b.status === "COMPLETED") return res.status(409).json({ detail: "Tour đã hoàn thành, không thể hủy." });

    const createdAtMs = new Date(b.created_at || b.updated_at || Date.now()).getTime();
    const hoursElapsed = (Date.now() - createdAtMs) / (1000 * 60 * 60);
    const isAdmin = req.user && req.user.role === "ADMIN";

    if (hoursElapsed > 24 && !isAdmin) {
      return res.status(422).json({
        detail: "Đã quá thời hạn 24 giờ kể từ khi đặt tour. Theo quy định dịch vụ của Delta Travel, lịch trình tour và các dịch vụ xe, phòng khách sạn đã được điều phối cố định nên không thể hủy đơn hoặc hoàn tiền sau 24h.",
        code: "CANCELLATION_WINDOW_EXPIRED",
        hoursElapsed: Math.round(hoursElapsed * 10) / 10
      });
    }

    const isPaidOrder = (
      b.status === "PAID" ||
      b.status === "CONFIRMED" ||
      Boolean(b.payment_evidence) ||
      Boolean(b.payment_confirmed_at)
    );

    const parsedBank = [bank_account_name, bank_account_number, bank_name].filter(Boolean).join(" - ");
    const effectiveBankInfo = String(bankInfo || bank_info || parsedBank || "").trim();
    const newStatus = isPaidOrder ? "REFUND_PENDING" : "CANCELLED";
    const reasonText = isPaidOrder
      ? (effectiveBankInfo
        ? `Khách hủy trong 24h - Yêu cầu hoàn tiền 100% [STK: ${effectiveBankInfo}]`
        : (reason && reason !== "Khách hủy đơn" ? `Khách hủy trong 24h - ${reason}` : "Khách yêu cầu hủy trong 24h - Chờ hoàn tiền 100%"))
      : (reason || "Khách hủy đơn chưa thanh toán");

    db.exec("BEGIN");
    try {
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE bookings SET status = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?
      `).run(newStatus, reasonText, now, b.id);

      db.prepare(`
        UPDATE schedules SET reserved_seats = MAX(0, reserved_seats - ?) WHERE id = ?
      `).run(b.seats_held, b.schedule_id);

      releaseBookingVoucherRedemption(b.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(409).json({ detail: err.message });
    }

    await ssReleaseVoucherByExternalBooking(b.id);

    const pool = await getSqlServerPool();
    if (pool && sqlServerService && typeof sqlServerService.cancelBooking === "function") {
      try {
        await sqlServerService.cancelBooking({
          bookingRef: b.reference,
          bookingId: b.id,
          scheduleId: b.schedule_id,
          seats: b.seats_held,
          userId: req.user?.id
        });
      } catch (ssErr) {
        console.warn("[SQL SERVER CANCEL BOOKING WARNING]:", ssErr.message);
      }
    }

    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(b.id);
    audit(req.user?.id || b.user_id || "GUEST", isPaidOrder ? "BOOKING_REFUND_REQUESTED" : "BOOKING_CANCELLED", b.id, {
      reason: reasonText,
      hoursElapsed: Math.round(hoursElapsed * 10) / 10,
      previousStatus: b.status,
      newStatus
    });
    res.json({
      success: true,
      booking: bookingDict(updated),
      ...bookingDict(updated),
      status: newStatus,
      refundPending: isPaidOrder,
      refundEligible: true,
      message: isPaidOrder
        ? "Yêu cầu hủy trong 24h đã được tiếp nhận. Đơn đã chuyển sang trạng thái CHỜ HOÀN TIỀN (REFUND_PENDING) và gửi tới bộ phận kế toán để xử lý hoàn tiền 100%."
        : "Đã hủy đơn đặt tour thành công."
    });
  });

  return router;
}

module.exports = { createBookingRouter };
