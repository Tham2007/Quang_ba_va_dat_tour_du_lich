const express = require("express");
const crypto = require("node:crypto");
const repository = require("../../database/sqlserver_repository");
const { sqlServerService } = require("../../database/sqlserver");
const { bookingDict, audit } = require("../../utils/formatters");
const { sendBookingEmailNotification } = require("../../utils/mailer");

async function handleOutgoingRefundWebhook(body, res) {
  const expectedAccount = String(process.env.SEPAY_ACCOUNT_NUMBER || "0325536936").trim();
  const accountNumber = String(body.accountNumber || "").trim();
  if (accountNumber !== expectedAccount) {
    return res.status(200).json({ success: false, message: "Giao dịch không phát sinh từ tài khoản SePay đã cấu hình." });
  }

  const content = String(body.content || body.description || body.code || "").trim();
  const referenceMatch = content.match(/\bREFUND\s+(RF[A-F0-9]{16})\b/i);
  if (!referenceMatch) {
    return res.status(200).json({ success: false, message: "Nội dung chuyển khoản không có mã yêu cầu hoàn hợp lệ." });
  }

  const transactionId = String(body.id || body.transaction_id || body.referenceCode || "").trim();
  const amount = Number(body.transferAmount || body.amount || 0);
  if (!transactionId || !Number.isSafeInteger(amount) || amount <= 0) {
    return res.status(422).json({ success: false, message: "Webhook hoàn tiền thiếu mã giao dịch hoặc số tiền hợp lệ." });
  }

  try {
    const refund = await repository.getRefundByReference(referenceMatch[1].toUpperCase());
    if (!refund) return res.status(200).json({ success: false, message: "Không tìm thấy yêu cầu hoàn tiền tương ứng." });
    if (refund.status !== "CHO_DUYET") {
      if (refund.transaction_id === transactionId) {
        return res.status(200).json({ success: true, message: "Webhook hoàn tiền này đã được xử lý trước đó." });
      }
      return res.status(200).json({ success: false, message: "Yêu cầu hoàn tiền không còn ở trạng thái chờ xử lý." });
    }
    if (amount !== refund.amount) {
      return res.status(200).json({ success: false, message: "Số tiền chuyển ra không khớp số tiền hoàn đang chờ." });
    }

    await sqlServerService.approveRefund({
      bookingId: refund.booking_id,
      requestId: refund.request_id,
      refundReference: transactionId,
      amount,
      notes: `SePay refund ${body.gateway || "bank"}; reference ${refund.refund_reference}`,
      userId: null
    });
    const booking = await repository.getBookingById(refund.booking_id);
    await audit("SEPAY_WEBHOOK", "BOOKING_REFUND_COMPLETED", booking.id, {
      provider: "SePay",
      transactionId,
      amount,
      refundReference: refund.refund_reference
    });
    const emailNotification = await sendBookingEmailNotification({
      booking: { ...bookingDict(booking), userId: booking.user_id, refundTransactionId: transactionId },
      eventType: "REFUNDED"
    });
    return res.status(200).json({
      success: true,
      message: `Đã xác nhận hoàn tiền cho đơn #${booking.reference}.`,
      bookingId: booking.id,
      reference: booking.reference,
      refundTransactionId: transactionId,
      refundAmount: amount,
      emailNotification
    });
  } catch (error) {
    return res.status(503).json({ success: false, detail: "Không thể ghi nhận hoàn tiền trên SQL Server: " + error.message });
  }
}

async function handleSepayWebhook(req, res) {
  const body = req.body || {};
  const authHeader = req.headers.authorization || req.headers["x-api-key"] || "";
  const configuredApiKey = process.env.SEPAY_API_KEY ? String(process.env.SEPAY_API_KEY).trim() : null;

  if (!configuredApiKey) {
    return res.status(503).json({ success: false, detail: "Chưa cấu hình SEPAY_API_KEY để xác thực webhook." });
  }
  const passedKey = authHeader.replace(/^(Apikey|Bearer)\s+/i, "").trim();
  const signature = req.headers["x-sepay-signature"] || req.headers["x-signature"] || "";
  let valid = passedKey === configuredApiKey;
  if (!valid && signature) {
    const expected = crypto.createHmac("sha256", configuredApiKey).update(JSON.stringify(body)).digest("hex");
    const expectedBytes = Buffer.from(expected);
    const actualBytes = Buffer.from(String(signature));
    valid = expectedBytes.length === actualBytes.length && crypto.timingSafeEqual(expectedBytes, actualBytes);
  }
  if (!valid) return res.status(401).json({ success: false, detail: "Khóa bảo mật SePay không hợp lệ." });

  const transferType = String(body.transferType || "in").toLowerCase();
  if (transferType === "out") return handleOutgoingRefundWebhook(body, res);
  if (transferType !== "in") return res.status(422).json({ success: false, detail: "Loại giao dịch SePay không hợp lệ." });

  const transferAmount = Number(body.transferAmount || body.amount || 0);
  const sepayId = body.id || body.transaction_id || null;
  const content = String(body.content || body.description || body.code || "").trim();
  const gateway = body.gateway || "MBBank";
  const transactionRef = body.referenceCode || body.reference || sepayId || Date.now();
  const refMatch = content.match(/\b(BK\d{6,14})\b/i) || content.match(/(BK[A-Z0-9]{6,14})/i);
  const targetRef = refMatch ? refMatch[1].toUpperCase() : null;
  const expectedAccount = String(process.env.SEPAY_ACCOUNT_NUMBER || "0325536936").trim();
  if (String(body.accountNumber || "").trim() !== expectedAccount) {
    return res.status(200).json({ success: false, message: "Giao dịch không phát sinh từ tài khoản SePay đã cấu hình." });
  }

  let booking = null;
  try {
    booking = targetRef ? await repository.getBookingById(targetRef) : null;
    if (!booking) {
      return res.status(200).json({
        success: false,
        message: `Không tìm thấy đơn đặt tour tương ứng với nội dung: "${content}".`,
        receivedContent: content,
        amount: transferAmount
      });
    }
    if (["PAID", "CONFIRMED", "COMPLETED"].includes(booking.status)) {
      return res.status(200).json({
        success: true,
        message: `Đơn đặt tour #${booking.reference} đã được xác nhận thanh toán trước đó.`,
        bookingId: booking.id,
        reference: booking.reference
      });
    }
    if (["CANCELLED", "REFUND_PENDING", "REFUNDED"].includes(booking.status)) {
      if (booking.status === "CANCELLED" &&
          String(booking.cancellation_reason || "").includes("PAYMENT_EXPIRED")) {
        await audit("SEPAY_WEBHOOK", "PAYMENT_LATE_AFTER_EXPIRY", booking.id, {
          provider: "SePay",
          gateway,
          sepayId,
          amount: transferAmount,
          referenceCode: transactionRef,
          content
        });
        return res.status(200).json({
          success: false,
          message: "Đơn đã hết hạn nên không thể tự động ghi nhận khoản chuyển tiền này. Vui lòng liên hệ hỗ trợ để được đối soát.",
          bookingId: booking.id,
          reference: booking.reference
        });
      }
      return res.status(200).json({
        success: false,
        message: `Đơn đặt tour #${booking.reference} đang ở trạng thái ${booking.status}, không thể kích hoạt thanh toán.`,
        bookingId: booking.id,
        reference: booking.reference
      });
    }
    if (!Number.isSafeInteger(transferAmount) || transferAmount !== booking.total_price) {
      return res.status(200).json({
        success: false,
        message: "Số tiền thanh toán không khớp tổng tiền của đơn.",
        bookingId: booking.id,
        reference: booking.reference,
        expectedAmount: booking.total_price,
        receivedAmount: transferAmount
      });
    }

    const evidence = `SEPAY-${gateway}-${transactionRef}`;
    await sqlServerService.recordPayment({
      bookingId: booking.id,
      bookingRef: booking.reference,
      method: `Chuyển khoản SePay (${gateway})`,
      amount: transferAmount,
      transactionCode: evidence,
      userId: booking.user_id
    });

    const updated = await repository.getBookingById(booking.id);
    await audit("SEPAY_WEBHOOK", "PAYMENT_AUTO_CONFIRMED", booking.id, {
      provider: "SePay",
      gateway,
      sepayId,
      amount: transferAmount,
      bookingTotal: booking.total_price,
      referenceCode: transactionRef,
      content
    });
    const schedule = await repository.getScheduleById(updated.schedule_id);
    const emailNotification = await sendBookingEmailNotification({
      booking: { ...bookingDict(updated), userId: updated.user_id },
      schedule,
      eventType: "PAID"
    });
    res.status(200).json({
      success: true,
      message: `Xác nhận thanh toán tự động thành công cho đơn tour #${updated.reference}`,
      bookingId: updated.id,
      reference: updated.reference,
      totalPrice: updated.total_price,
      paidAmount: transferAmount,
      emailNotification
    });
  } catch (error) {
    if (Number(error.number) === 51028) {
      try {
        await sqlServerService.expireUnpaidBookings(booking.sql_id);
        await audit("SEPAY_WEBHOOK", "PAYMENT_LATE_AFTER_EXPIRY", booking.id, {
          provider: "SePay",
          gateway,
          sepayId,
          amount: transferAmount,
          referenceCode: transactionRef,
          content
        });
        return res.status(200).json({
          success: false,
          message: "Đơn đã hết hạn nên không thể tự động ghi nhận khoản chuyển tiền này. Vui lòng liên hệ hỗ trợ để được đối soát.",
          bookingId: booking.id,
          reference: booking.reference
        });
      } catch (expiryError) {
        return res.status(503).json({ success: false, detail: "Không thể xử lý đơn đã hết hạn trên SQL Server: " + expiryError.message });
      }
    }
    res.status(503).json({ success: false, detail: "Không thể ghi nhận thanh toán trên SQL Server: " + error.message });
  }
}

function createPaymentRouter() {
  const router = express.Router();
  const sepayRoutes = [
    "/api/v1/webhooks/sepay", "/api/webhooks/sepay", "/api/v1/sepay",
    "/api/sepay", "/webhooks/sepay", "/webhook", "/webhooks", "/sepay",
    "/hooks/sepay-payment"
  ];

  sepayRoutes.forEach(route => {
    router.post(route, handleSepayWebhook);
    router.get(route, (req, res) => res.json({ status: "ready", service: "SePay Webhook Listener", bank: "MBBank" }));
  });
  router.post("/", (req, res) => {
    const body = req.body || {};
    if (body.gateway || body.accountNumber || body.transferType || body.transferAmount || body.content || req.headers["x-sepay-signature"]) {
      return handleSepayWebhook(req, res);
    }
    return res.status(200).json({ status: "ready", service: "Delta Travel API" });
  });
  return router;
}

module.exports = { createPaymentRouter, handleSepayWebhook };
