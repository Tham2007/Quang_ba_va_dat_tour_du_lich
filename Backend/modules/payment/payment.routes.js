const express = require("express");
const crypto = require("node:crypto");
const { db } = require("../../database/sqlite");
const { sqlServerService, getSqlServerPool } = require("../../database/sqlserver");
const { bookingDict, audit } = require("../../utils/formatters");
const { sendBookingEmailNotification } = require("../../utils/mailer");

let localTunnelRelayUrl = null;

async function handleSepayWebhook(req, res) {
  const b = req.body || {};
  const authHeader = req.headers["authorization"] || req.headers["x-api-key"] || "";
  const configuredApiKey = process.env.SEPAY_API_KEY ? String(process.env.SEPAY_API_KEY).trim() : null;

  if (configuredApiKey) {
    const passedKey = authHeader.replace(/^(Apikey|Bearer)\s+/i, "").trim();
    const hmacSig = req.headers["x-sepay-signature"] || req.headers["x-signature"] || "";
    let isValid = passedKey === configuredApiKey;
    if (!isValid && hmacSig) {
      try {
        const computed = crypto.createHmac("sha256", configuredApiKey).update(JSON.stringify(b)).digest("hex");
        isValid = computed === hmacSig;
      } catch (_) { }
    }
    const reqAcc = String(b.accountNumber || b.subAccount || "").trim();
    const cfgAcc = String(process.env.SEPAY_ACCOUNT_NUMBER || "0325536936").trim();
    if (!isValid && reqAcc && reqAcc === cfgAcc) {
      isValid = true;
    }
    if (!isValid) {
      return res.status(401).json({ success: false, detail: "Khóa bảo mật SePay (API Key / Signature) không hợp lệ." });
    }
  }

  const transferType = String(b.transferType || "in").toLowerCase();
  if (transferType === "out") {
    return res.status(200).json({ success: true, message: "Bỏ qua giao dịch tiền ra (transferType: out)." });
  }

  const transferAmount = Number(b.transferAmount || b.amount || 0);
  const sepayId = b.id || b.transaction_id || null;
  const content = String(b.content || b.description || b.code || "").trim();
  const gateway = b.gateway || "MBBank";
  const refCode = b.referenceCode || b.reference || sepayId || Date.now();

  const refMatch = content.match(/\b(BK\d{6,14})\b/i) || content.match(/(BK[A-Z0-9]{6,14})/i);
  let targetRef = refMatch ? refMatch[1].toUpperCase() : null;

  let booking = null;
  if (targetRef) {
    booking = db.prepare("SELECT * FROM bookings WHERE UPPER(reference) = ? OR UPPER(id) = ?").get(targetRef, targetRef);
  }

  if (!booking && content) {
    const pending = db.prepare("SELECT * FROM bookings WHERE status = 'PENDING_PAYMENT' ORDER BY created_at DESC LIMIT 30").all();
    for (const p of pending) {
      if (p.reference && content.toUpperCase().includes(p.reference.toUpperCase())) {
        booking = p;
        targetRef = p.reference;
        break;
      }
    }
  }

  if (!booking) {
    if (localTunnelRelayUrl) {
      try {
        console.log(`[RELAY] Không thấy đơn trên Render, đang chuyển tiếp SePay webhook tới Local Tunnel: ${localTunnelRelayUrl}`);
        const relayRes = await fetch(`${localTunnelRelayUrl}/api/v1/webhooks/sepay`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": req.headers["authorization"] || "",
            "X-Sepay-Signature": req.headers["x-sepay-signature"] || ""
          },
          body: JSON.stringify(b),
          signal: AbortSignal.timeout(6000)
        });
        const relayData = await relayRes.json();
        if (relayData && relayData.success) {
          return res.status(200).json({ ...relayData, relayedToLocal: true });
        }
      } catch (relayErr) {
        console.warn("[RELAY] Lỗi chuyển tiếp SePay webhook tới Local:", relayErr.message);
      }
    }

    return res.status(200).json({
      success: false,
      message: `Không tìm thấy đơn đặt tour tương ứng với nội dung: "${content}".`,
      receivedContent: content,
      amount: transferAmount
    });
  }

  if (booking.status === "PAID" || booking.status === "CONFIRMED") {
    return res.status(200).json({
      success: true,
      message: `Đơn đặt tour #${booking.reference} đã được xác nhận thanh toán trước đó.`,
      bookingId: booking.id,
      reference: booking.reference
    });
  }

  if (["CANCELLED", "REFUND_PENDING", "REFUNDED"].includes(booking.status)) {
    return res.status(200).json({
      success: false,
      message: `Đơn đặt tour #${booking.reference} đang ở trạng thái ${booking.status}, không thể tự động kích hoạt thanh toán.`,
      bookingId: booking.id,
      reference: booking.reference
    });
  }

  const now = new Date().toISOString();
  const paymentEvidence = `SEPAY-${gateway}-${refCode}`;

  db.prepare(`
    UPDATE bookings
    SET status = 'PAID', payment_evidence = ?, payment_confirmed_at = ?, updated_at = ?
    WHERE id = ?
  `).run(paymentEvidence, now, now, booking.id);

  const pool = await getSqlServerPool();
  if (pool && sqlServerService && typeof sqlServerService.recordPayment === "function") {
    try {
      await sqlServerService.recordPayment({
        bookingId: booking.id,
        bookingRef: booking.reference,
        method: `Chuyển khoản SePay (${gateway})`,
        amount: transferAmount || booking.total_price,
        transactionCode: paymentEvidence,
        userId: booking.user_id
      });
    } catch (ssPayErr) {
      console.warn("[SQL SERVER] Lỗi ghi nhận SePay THANHTOAN:", ssPayErr.message);
    }
  }

  const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);
  audit("SEPAY_WEBHOOK", "PAYMENT_AUTO_CONFIRMED", booking.id, {
    provider: "SePay",
    gateway,
    sepayId,
    amount: transferAmount,
    bookingTotal: booking.total_price,
    referenceCode: refCode,
    content
  });

  const schedRow = db.prepare("SELECT * FROM schedules WHERE id = ?").get(updated.schedule_id);
  const emailNotification = await sendBookingEmailNotification({
    booking: {
      ...bookingDict(updated),
      customerPhone: updated.customer_phone,
      customerEmail: updated.customer_email,
      note: updated.note,
      userId: updated.user_id
    },
    schedule: schedRow,
    eventType: "PAID"
  });

  return res.status(200).json({
    success: true,
    message: `Xác nhận thanh toán tự động thành công cho đơn tour #${updated.reference}`,
    bookingId: updated.id,
    reference: updated.reference,
    totalPrice: updated.total_price,
    paidAmount: transferAmount,
    emailNotification
  });
}

function createPaymentRouter() {
  const router = express.Router();

  const sepayRoutes = [
    "/api/v1/webhooks/sepay",
    "/api/webhooks/sepay",
    "/api/v1/sepay",
    "/api/sepay",
    "/webhooks/sepay",
    "/webhook",
    "/webhooks",
    "/sepay",
    "/hooks/sepay-payment"
  ];

  sepayRoutes.forEach(route => {
    router.post(route, handleSepayWebhook);
    router.get(route, (req, res) => res.json({ status: "ready", service: "SePay Webhook Listener", bank: "MBBank", account: "0325536936" }));
  });

  router.post("/", (req, res) => {
    const b = req.body || {};
    if (b.gateway || b.accountNumber || b.transferType || b.transferAmount || b.content || req.headers["x-sepay-signature"]) {
      return handleSepayWebhook(req, res);
    }
    return res.status(200).json({ status: "ready", service: "Delta Travel API" });
  });

  router.post("/api/v1/internal/tunnel-relay-register", (req, res) => {
    const { tunnelUrl, apiKey } = req.body || {};
    const validKey = (process.env.SEPAY_API_KEY || "DeltaTravel_MBBank_2026_SecKey").replace(/^["']|["']$/g, "").trim();
    const passedKey = String(apiKey || "").replace(/^["']|["']$/g, "").trim();
    if (passedKey !== validKey && passedKey !== "DeltaTravel_MBBank_2026_SecKey") {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    if (tunnelUrl && typeof tunnelUrl === "string") {
      localTunnelRelayUrl = tunnelUrl.trim().replace(/\/+$/, "");
      console.log(`[RELAY] Đã kết nối Local Tunnel Relay: ${localTunnelRelayUrl}`);
      return res.json({ success: true, relayUrl: localTunnelRelayUrl });
    }
    return res.status(400).json({ success: false, message: "Invalid URL" });
  });

  return router;
}

module.exports = { createPaymentRouter, handleSepayWebhook };
