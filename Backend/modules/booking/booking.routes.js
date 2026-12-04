const express = require("express");
const crypto = require("node:crypto");
const mssql = require("mssql");
const repository = require("../../database/sqlserver_repository");
const { sqlServerService, getSqlServerPool, useSqlServerVouchers } = require("../../database/sqlserver");
const { bookingDict, audit, availableSeatsForSchedule, calculateTotals } = require("../../utils/formatters");
const { sendBookingEmailNotification } = require("../../utils/mailer");
const { getSessionUser, requireAuth } = require("../../middleware/auth");
const {
  ssNewRequest,
  ssValidateVoucherForOrder,
  ssReleaseVoucherByExternalBooking
} = require("../voucher/voucher.service");

function createBookingRouter() {
  const router = express.Router();

  router.post("/api/v1/bookings/quote", async (req, res) => {
    try {
      const body = req.body || {};
      const scheduleId = body.schedule_id || body.scheduleId;
      const adults = Number(body.adults || 0);
      const children = Number(body.children || 0);
      const infants = Number(body.infants || 0);
      const voucherCode = String(body.voucher_code || body.voucherCode || "").trim();
      const customerEmail = String(body.customer_email || body.customerEmail || "").trim();
      const customerPhone = String(body.customer_phone || body.customerPhone || "").trim();
      if (!scheduleId || !Number.isInteger(adults) || adults < 1 ||
          !Number.isInteger(children) || children < 0 ||
          !Number.isInteger(infants) || infants < 0) {
        return res.status(422).json({ detail: "Thông tin tính giá không hợp lệ." });
      }

      const schedule = await repository.getScheduleById(scheduleId, true);
      if (!schedule) return res.status(404).json({ detail: "Lịch khởi hành không tồn tại." });
      const tour = await repository.getTourById(schedule.tour_id, true);
      if (!tour) return res.status(404).json({ detail: "Tour không tồn tại." });

      const seats = adults + children + infants;
      const availableSeats = availableSeatsForSchedule(schedule);
      if (seats > availableSeats || availableSeats <= 0) {
        return res.status(409).json({
          detail: `Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${availableSeats} chỗ trống.`,
          availableSeats,
          requestedSeats: seats
        });
      }

      const subtotalPrice = calculateTotals(tour.price, adults, children, infants);
      let discountAmount = 0;
      let voucher = null;
      if (voucherCode) {
        if (!useSqlServerVouchers()) {
          return res.status(503).json({ detail: "Dịch vụ mã ưu đãi SQL Server chưa sẵn sàng." });
        }
        const sessionUser = await getSessionUser(req);
        const validation = await ssValidateVoucherForOrder({
          code: voucherCode,
          tour,
          subtotal: subtotalPrice,
          sessionUser,
          resolvedUserId: sessionUser?.id || null,
          customerEmail,
          customerPhone
        });
        if (!validation.ok) {
          return res.status(validation.status || 422).json({
            detail: validation.detail,
            errorCode: validation.errorCode
          });
        }
        discountAmount = validation.discountAmount;
        voucher = validation.voucher;
      }

      const afterDiscount = Math.max(0, subtotalPrice - discountAmount);
      const vatAmount = Math.round(afterDiscount * 0.1);
      res.json({
        scheduleId: schedule.id,
        tourId: tour.id,
        seats,
        availableSeats,
        unitPrice: tour.price,
        subtotalPrice,
        subtotal: afterDiscount,
        discountAmount,
        vatRate: 10,
        vatAmount,
        totalPrice: afterDiscount + vatAmount,
        voucher,
        currency: "VND",
        pricingRules: { childPercent: 75, infantPercent: 10, vatPercent: 10 },
        addonsSupported: false,
        vouchersSupported: true
      });
    } catch (error) {
      res.status(503).json({ detail: "Không thể lấy báo giá từ SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/bookings", requireAuth, async (req, res) => {
    const body = req.body || {};
    const scheduleId = body.schedule_id || body.scheduleId;
    const adults = Number(body.adults ?? 1);
    const children = Number(body.children ?? 0);
    const infants = Number(body.infants ?? 0);
    const customerName = String(body.customer_name || body.customerName || req.user.full_name || "").trim();
    const customerPhone = String(body.customer_phone || body.customerPhone || req.user.phone || "").trim();
    const customerEmail = String(body.customer_email || body.customerEmail || req.user.email || "").trim();
    const note = String(body.note || body.specialRequests || "").trim();
    const voucherCode = String(body.voucher_code || body.voucherCode || "").trim().toUpperCase();
    if (!Number.isInteger(adults) || adults < 1 || !Number.isInteger(children) || children < 0 ||
        !Number.isInteger(infants) || infants < 0) {
      return res.status(422).json({ detail: "Số lượng hành khách không hợp lệ." });
    }
    if (!scheduleId || !customerName || !customerEmail) {
      return res.status(422).json({ detail: "Vui lòng nhập đầy đủ thông tin đặt chỗ." });
    }

    const idempotencyKey = String(req.headers["idempotency-key"] || crypto.randomUUID()).slice(0, 100);
    const payloadFingerprint = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const existing = await repository.getBookingByIdempotency(req.user.id, idempotencyKey);
    if (existing) {
      if (existing.payload_fingerprint && existing.payload_fingerprint !== payloadFingerprint) {
        return res.status(409).json({ detail: "Idempotency-Key đã được dùng với nội dung khác." });
      }
      return res.status(200).json(bookingDict(existing));
    }

    const schedule = await repository.getScheduleById(scheduleId, true);
    if (!schedule) return res.status(404).json({ detail: "Lịch khởi hành không tồn tại hoặc chưa mở bán." });
    const tour = await repository.getTourById(schedule.tour_id, true);
    if (!tour) return res.status(404).json({ detail: "Tour không tồn tại." });
    const seats = adults + children + infants;
    const subtotalPrice = calculateTotals(tour.price, adults, children, infants);
    let discountAmount = 0;
    let voucher = null;
    let transaction = null;

    try {
      const pool = await getSqlServerPool();
      if (!pool) throw new Error(sqlServerService.getLastError() || "SQL Server is unavailable.");

      if (voucherCode) {
        if (!useSqlServerVouchers()) throw new Error("Dịch vụ mã ưu đãi SQL Server chưa sẵn sàng.");
        transaction = new mssql.Transaction(pool);
        await transaction.begin();
        const validation = await ssValidateVoucherForOrder({
          code: voucherCode,
          tour,
          subtotal: subtotalPrice,
          sessionUser: req.user,
          resolvedUserId: req.user.id,
          customerEmail,
          customerPhone
        }, transaction);
        if (!validation.ok) {
          await transaction.rollback();
          return res.status(validation.status || 422).json({ detail: validation.detail, errorCode: validation.errorCode });
        }

        const nextUsedPayload = {
          ...validation.voucherRow.rawPayload,
          usedCount: Number(validation.voucherRow.used_count || 0) + 1,
          updatedAt: new Date().toISOString()
        };
        const quota = await ssNewRequest(transaction);
        quota.input("maLog", validation.voucherRow.maLog);
        quota.input("expectedUsed", Number(validation.voucherRow.used_count || 0));
        quota.input("nextPayload", JSON.stringify(nextUsedPayload));
        const updatedQuota = await quota.query(`
          UPDATE dbo.AUDITLOG
          SET DuLieuMoi = @nextPayload
          WHERE MaLog = @maLog AND HanhDong = N'VOUCHER_DEF'
            AND ISNULL(TRY_CAST(JSON_VALUE(CASE WHEN ISJSON(DuLieuMoi) = 1 THEN DuLieuMoi END, '$.usedCount') AS INT), 0) = @expectedUsed
        `);
        if (updatedQuota.rowsAffected?.[0] !== 1) {
          await transaction.rollback();
          return res.status(409).json({
            detail: `Mã ưu đãi "${voucherCode}" đã hết lượt sử dụng.`,
            errorCode: "VOUCHER_EXHAUSTED"
          });
        }
        discountAmount = validation.discountAmount;
        voucher = validation.voucherRow;
      }

      const afterDiscount = Math.max(0, subtotalPrice - discountAmount);
      const totalPrice = afterDiscount + Math.round(afterDiscount * 0.1);
      const bookingId = crypto.randomUUID();
      const reference = "BK" + Date.now().toString().slice(-8) + crypto.randomInt(10, 99);
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
      const bookingResult = await sqlServerService.createBooking({
        scheduleId: schedule.id,
        tourId: tour.id,
        tourTitle: tour.title,
        customerName,
        customerPhone,
        customerEmail,
        adults,
        children,
        infants,
        totalSeats: seats,
        subtotalPrice,
        discountAmount,
        totalPrice,
        note,
        bookingRef: reference,
        bookingId,
        idempotencyKey,
        payloadFingerprint,
        voucherCode: voucher?.code || null,
        voucherName: voucher?.name || null,
        userId: req.user.id,
        expiresAt,
        tx: transaction
      });

      if (transaction && voucher) {
        const useRequest = await ssNewRequest(transaction);
        useRequest.input("code", voucher.code);
        useRequest.input("payload", JSON.stringify({
          voucherLogId: voucher.maLog,
          code: voucher.code,
          maDatTour: bookingResult.maDatTour,
          bookingExternalId: bookingId,
          userExternalId: req.user.id,
          email: customerEmail.trim().toLowerCase(),
          phone: customerPhone,
          subtotal: subtotalPrice,
          discountAmount,
          bookingTotal: totalPrice,
          status: "ACTIVE",
          createdAt: new Date().toISOString()
        }));
        await useRequest.query(`
          INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
          VALUES (NULL, N'VOUCHER_USE', @code, @payload, SYSUTCDATETIME())
        `);
        await transaction.commit();
        transaction = null;
      }

      const saved = await repository.getBookingById(bookingId);
      await audit(req.user.id, "BOOKING_CREATED", bookingId, {
        reference,
        subtotal: subtotalPrice,
        discount: discountAmount,
        voucherCode: voucher?.code || null,
        total: totalPrice
      });
      const dto = bookingDict(saved);
      const emailNotification = await sendBookingEmailNotification({
        booking: {
          ...dto,
          customerPhone: saved.customer_phone,
          customerEmail: saved.customer_email,
          note: saved.note,
          userId: saved.user_id
        },
        schedule,
        eventType: "CREATED"
      });
      return res.status(201).json({ ...dto, customerEmail: saved.customer_email, emailNotification });
    } catch (error) {
      if (transaction) {
        try { await transaction.rollback(); } catch (rollbackError) {
          console.error("[SQL SERVER] Booking rollback failed:", rollbackError.message);
        }
      }
      if (error.number === 2601 || error.number === 2627) {
        const duplicate = await repository.getBookingByIdempotency(req.user.id, idempotencyKey);
        if (duplicate?.payload_fingerprint === payloadFingerprint) {
          return res.status(200).json(bookingDict(duplicate));
        }
        return res.status(409).json({ detail: "Đơn đặt tour trùng lặp hoặc chuyến vừa hết chỗ." });
      }
      return res.status(409).json({ detail: "Không thể lưu đơn đặt tour trên SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/bookings", requireAuth, async (req, res) => {
    const rows = await repository.listBookings(req.user.id);
    res.json(rows.map(bookingDict));
  });

  router.get("/api/v1/bookings/:booking_id", requireAuth, async (req, res) => {
    const booking = await repository.getBookingById(req.params.booking_id);
    if (!booking) return res.status(404).json({ detail: "Không tìm thấy đơn đặt tour." });
    if (req.user.role !== "ADMIN" && booking.user_id !== req.user.id) {
      return res.status(403).json({ detail: "Bạn không có quyền xem đơn đặt tour này." });
    }
    res.json(bookingDict(booking));
  });

  router.post("/api/v1/bookings/:booking_id/expire", requireAuth, async (req, res) => {
    const booking = await repository.getBookingById(req.params.booking_id);
    if (!booking) return res.status(404).json({ detail: "Không tìm thấy đơn đặt tour." });
    if (req.user.role !== "ADMIN" && booking.user_id !== req.user.id) {
      return res.status(403).json({ detail: "Bạn không có quyền cập nhật đơn đặt tour này." });
    }

    try {
      await sqlServerService.expireUnpaidBookings(booking.sql_id);
      const updated = await repository.getBookingById(booking.id);
      return res.json(bookingDict(updated));
    } catch (error) {
      return res.status(503).json({ detail: "Không thể xác nhận thời hạn đơn đặt tour trên SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/bookings/:booking_id/pay", requireAuth, async (req, res) => {
    const body = req.body || {};
    const reference = String(body.reference || body.payment_evidence || body.paymentEvidence ||
      ("VIETQR-MB-0325536936-" + Date.now())).trim();
    if (reference.length < 8) return res.status(422).json({ detail: "Mã giao dịch / UNC tối thiểu 8 ký tự." });
    const booking = await repository.getBookingById(req.params.booking_id);
    if (!booking) return res.status(404).json({ detail: "Đơn đặt không tồn tại." });
    if (req.user.role !== "ADMIN" && booking.user_id !== req.user.id) {
      return res.status(403).json({ detail: "Bạn không có quyền thanh toán đơn này." });
    }
    if (["CANCELLED", "COMPLETED", "REFUND_PENDING", "REFUNDED"].includes(booking.status)) {
      return res.status(409).json({ detail: "Đơn không nhận thanh toán." });
    }
    if (body.auto_confirm && req.user.role !== "ADMIN") {
      return res.status(403).json({ detail: "Chỉ quản trị viên được xác nhận thanh toán." });
    }

    if (body.auto_confirm) {
      await sqlServerService.recordPayment({
        bookingId: booking.id,
        bookingRef: booking.reference,
        method: "Chuyển khoản / Quản trị viên duyệt",
        amount: booking.total_price,
        transactionCode: reference,
        userId: req.user.id
      });
    } else {
      await repository.updatePaymentEvidence(booking.id, reference);
    }
    const updated = await repository.getBookingById(booking.id);
    await audit(req.user.id, body.auto_confirm ? "PAYMENT_CONFIRMED" : "PAYMENT_SUBMITTED_FOR_REVIEW", booking.id, { reference });
    res.status(body.auto_confirm ? 200 : 202).json({
      ...bookingDict(updated),
      ...(body.auto_confirm ? {} : { paymentReview: "PENDING_MANUAL_VERIFICATION" })
    });
  });

  router.post("/api/v1/bookings/:booking_id/cancel", requireAuth, async (req, res) => {
    const body = req.body || {};
    const booking = await repository.getBookingById(req.params.booking_id);
    if (!booking) return res.status(404).json({ detail: "Đơn không tồn tại." });
    if (req.user.role !== "ADMIN" && booking.user_id !== req.user.id) {
      return res.status(403).json({ detail: "Bạn không có quyền hủy đơn đặt tour này." });
    }
    if (["CANCELLED", "REFUND_PENDING", "REFUNDED", "COMPLETED"].includes(booking.status)) {
      return res.status(409).json({ detail: "Đơn không thể hủy ở trạng thái hiện tại." });
    }

    const hoursElapsed = (Date.now() - new Date(booking.created_at).getTime()) / 3600000;
    if (hoursElapsed > 24 && req.user.role !== "ADMIN") {
      return res.status(422).json({
        detail: "Đã quá thời hạn 24 giờ kể từ khi đặt tour nên không thể hủy đơn hoặc hoàn tiền.",
        code: "CANCELLATION_WINDOW_EXPIRED",
        hoursElapsed: Math.round(hoursElapsed * 10) / 10
      });
    }

    const isPaid = ["PAID", "CONFIRMED"].includes(booking.status) ||
      Boolean(booking.payment_evidence || booking.payment_confirmed_at);
    const refundBank = body.refundBank && typeof body.refundBank === "object" ? body.refundBank : {};
    const reason = String(body.reason || "Khách hủy đơn").trim();

    try {
      if (isPaid) {
        await sqlServerService.createRefundRequest({
          bookingId: booking.id,
          bookingRef: booking.reference,
          reason,
          bankInfo: refundBank,
          userId: booking.user_id
        });
      } else {
        await sqlServerService.cancelBooking({
          bookingId: booking.id,
          bookingRef: booking.reference,
          scheduleId: booking.schedule_id,
          seats: booking.seats_held,
          userId: req.user.id
        });
      }
      await ssReleaseVoucherByExternalBooking(booking.id);
      const updated = await repository.getBookingById(booking.id);
      await audit(req.user.id, isPaid ? "BOOKING_REFUND_REQUESTED" : "BOOKING_CANCELLED", booking.id, {
        reason,
        hoursElapsed: Math.round(hoursElapsed * 10) / 10,
        previousStatus: booking.status,
        newStatus: updated.status
      });
      return res.json({
        success: true,
        booking: bookingDict(updated),
        ...bookingDict(updated),
        status: updated.status,
        refundPending: isPaid,
        refundEligible: isPaid,
        message: isPaid
          ? "Yêu cầu hoàn tiền đã được ghi nhận trên SQL Server và đang chờ quản trị viên xử lý."
          : "Đã hủy đơn đặt tour thành công."
      });
    } catch (error) {
      if (error.code === "REFUND_BANK_DETAILS_REQUIRED") {
        return res.status(422).json({ detail: error.message, code: error.code });
      }
      return res.status(409).json({ detail: error.message });
    }
  });

  return router;
}

module.exports = { createBookingRouter };
