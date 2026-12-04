let nodemailer = null;
try {
  nodemailer = require("nodemailer");
} catch (_) { }

const { audit, formatVndServer } = require("./formatters");

let cachedMailTransport = null;
let cachedMailKey = "";
let testMailTransport = null;

function setMailTransportForTest(transport) {
  testMailTransport = transport || null;
}

function escapeHtmlServer(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getMailTransport() {
  if (testMailTransport) {
    return {
      transport: testMailTransport,
      from: process.env.DELTA_SMTP_FROM || process.env.SMTP_FROM || "Delta Travel <no-reply@deltatravel.vn>"
    };
  }
  if (!nodemailer) return null;
  const user = (process.env.DELTA_SMTP_USER || process.env.SMTP_USER || "").trim();
  const pass = (process.env.DELTA_SMTP_PASS || process.env.SMTP_PASS || "").trim();
  const host = (process.env.DELTA_SMTP_HOST || process.env.SMTP_HOST || "").trim();
  const port = Number.parseInt(process.env.DELTA_SMTP_PORT || process.env.SMTP_PORT || "587", 10);
  const secure = String(process.env.DELTA_SMTP_SECURE || process.env.SMTP_SECURE || (port === 465 ? "true" : "false")).toLowerCase() === "true";
  const from = (process.env.DELTA_SMTP_FROM || process.env.SMTP_FROM || (user ? `Delta Travel <${user}>` : "")).trim();

  if (!user || !pass) return null;

  const key = `${host}|${port}|${secure}|${user}|${pass}`;
  if (!cachedMailTransport || cachedMailKey !== key) {
    cachedMailTransport = host
      ? nodemailer.createTransport({ host, port, secure, auth: { user, pass } })
      : nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
    cachedMailKey = key;
  }
  return { transport: cachedMailTransport, from: from || user };
}

function buildBookingConfirmationEmail({ booking, schedule = null, eventType = "CREATED" }) {
  const isRefunded = eventType === "REFUNDED";
  const isPaid = !isRefunded && (eventType === "PAID" || booking.paid || ["PAID", "CONFIRMED", "COMPLETED"].includes(booking.status));
  const departureText = schedule?.departure_at
    ? new Date(schedule.departure_at).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" })
    : "Theo lịch đã chọn";
  const statusLabel = isRefunded
    ? "ĐÃ HOÀN TIỀN"
    : (isPaid ? "ĐÃ THANH TOÁN & XÁC NHẬN VÉ" : "ĐÃ TIẾP NHẬN ĐƠN — CHỜ THANH TOÁN");
  const subject = isRefunded
    ? `[Delta Travel] Xác nhận hoàn tiền #${booking.reference}`
    : (isPaid
      ? `[Delta Travel] Xác nhận thanh toán & Vé điện tử #${booking.reference}`
      : `[Delta Travel] Xác nhận đặt tour #${booking.reference} - ${booking.tourTitle}`);

  const guestSummary = `${booking.adults} người lớn` +
    (booking.children > 0 ? `, ${booking.children} trẻ em` : "") +
    (booking.infants > 0 ? `, ${booking.infants} em bé` : "");

  const discountLine = booking.discountAmount > 0
    ? `\n- Ưu đãi (${booking.voucherCode || "Voucher"}): -${formatVndServer(booking.discountAmount)}`
    : "";

  const text = [
    `Xin chào ${booking.customerName},`,
    "",
    isRefunded
      ? `Delta Travel xác nhận đã hoàn tiền cho đơn đặt tour #${booking.reference}.`
      : (isPaid
        ? `Delta Travel xác nhận đã nhận thanh toán cho đơn đặt tour #${booking.reference}.`
        : `Cảm ơn bạn đã đặt tour tại Delta Travel! Đơn hàng #${booking.reference} của bạn đã được ghi nhận.`),
    "",
    "THÔNG TIN CHUYẾN ĐI:",
    `- Mã đặt chỗ: ${booking.reference}`,
    `- Trạng thái: ${statusLabel}`,
    `- Tour: ${booking.tourTitle}`,
    `- Ngày khởi hành: ${departureText}`,
    `- Số lượng khách: ${guestSummary} (${booking.seats} chỗ)`,
    `- Tạm tính: ${formatVndServer(booking.subtotalPrice)}${discountLine}`,
    `- Tổng thanh toán: ${formatVndServer(booking.totalPrice)}`,
    isRefunded ? `- Mã giao dịch hoàn tiền: ${booking.refundTransactionId || "Đã xác nhận qua SePay"}` : "",
    booking.paymentEvidence ? `- Mã giao dịch: ${booking.paymentEvidence}` : "",
    "",
    "Quý khách có thể xem chi tiết vé điện tử tại mục Đơn của tôi trên website Delta Travel.",
    "Hotline hỗ trợ: 1900 6688 | Delta Travel"
  ].filter(Boolean).join("\n");

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;color:#0f172a">
    <div style="background:linear-gradient(135deg,#0f4c5c,#0f766e);padding:22px 24px;color:#ffffff">
      <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;opacity:0.9">Delta Travel E-Ticket</div>
      <h2 style="margin:6px 0 0;font-size:20px">${escapeHtmlServer(isRefunded ? "Xác nhận hoàn tiền thành công" : (isPaid ? "Xác nhận thanh toán thành công" : "Xác nhận đặt tour thành công"))}</h2>
    </div>
    <div style="padding:22px 24px;background:#ffffff">
      <p style="margin-top:0">Xin chào <strong>${escapeHtmlServer(booking.customerName)}</strong>,</p>
      <p>${isRefunded
        ? `Chúng tôi đã xác nhận hoàn tiền cho đơn đặt tour <strong>#${escapeHtmlServer(booking.reference)}</strong>.`
        : (isPaid
          ? `Chúng tôi đã xác nhận thanh toán cho đơn đặt tour <strong>#${escapeHtmlServer(booking.reference)}</strong>.`
          : `Đơn đặt tour <strong>#${escapeHtmlServer(booking.reference)}</strong> của bạn đã được giữ chỗ thành công.`)}</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;margin:16px 0">
        <div><strong>Mã đặt chỗ:</strong> ${escapeHtmlServer(booking.reference)}</div>
        <div style="margin-top:6px"><strong>Trạng thái:</strong> <span style="color:${isPaid ? "#059669" : "#b45309"};font-weight:bold">${escapeHtmlServer(statusLabel)}</span></div>
        <div style="margin-top:6px"><strong>Tour:</strong> ${escapeHtmlServer(booking.tourTitle)}</div>
        <div style="margin-top:6px"><strong>Ngày khởi hành:</strong> ${escapeHtmlServer(departureText)}</div>
        <div style="margin-top:6px"><strong>Hành khách:</strong> ${escapeHtmlServer(guestSummary)}</div>
        ${booking.discountAmount > 0 ? `<div style="margin-top:6px;color:#059669"><strong>Ưu đãi (${escapeHtmlServer(booking.voucherCode || "Voucher")}):</strong> -${escapeHtmlServer(formatVndServer(booking.discountAmount))}</div>` : ""}
        <div style="margin-top:8px;font-size:16px"><strong>Tổng thanh toán:</strong> <span style="color:#b45309">${escapeHtmlServer(formatVndServer(booking.totalPrice))}</span></div>
        ${booking.paymentEvidence ? `<div style="margin-top:6px"><strong>Mã giao dịch:</strong> ${escapeHtmlServer(booking.paymentEvidence)}</div>` : ""}
        ${isRefunded ? `<div style="margin-top:6px"><strong>Mã giao dịch hoàn:</strong> ${escapeHtmlServer(booking.refundTransactionId || "Đã xác nhận qua SePay")}</div>` : ""}
      </div>
      <p style="font-size:13px;color:#475569;margin-bottom:0">Trân trọng,<br/><strong>Delta Travel</strong> — Hotline 1900 6688</p>
    </div>
  </div>`;

  return { subject, text, html };
}

async function sendBookingEmailNotification({ booking, schedule = null, eventType = "CREATED" }) {
  const to = String(booking.customerEmail || "").trim();
  const txInfo = getMailTransport();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return { sent: false, configured: Boolean(txInfo), recipient: to, reason: "INVALID_EMAIL" };
  }
  if (!txInfo) {
    console.warn(`[EMAIL] Chưa cấu hình DELTA_SMTP_USER / DELTA_SMTP_PASS — bỏ qua gửi email tới ${to}.`);
    return { sent: false, configured: false, recipient: to, reason: "SMTP_NOT_CONFIGURED" };
  }
  const { subject, text, html } = buildBookingConfirmationEmail({ booking, schedule, eventType });
  try {
    const info = await txInfo.transport.sendMail({
      from: txInfo.from,
      to,
      subject,
      text,
      html
    });
    audit(booking.userId || null, "BOOKING_EMAIL_SENT", booking.id, {
      to,
      eventType,
      messageId: info?.messageId || null
    });
    return {
      sent: true,
      configured: true,
      recipient: to,
      messageId: info?.messageId || null
    };
  } catch (err) {
    console.warn(`[EMAIL] Lỗi gửi email tới ${to}:`, err.message);
    audit(booking.userId || null, "BOOKING_EMAIL_FAILED", booking.id, {
      to,
      eventType,
      error: err.message
    });
    return {
      sent: false,
      configured: true,
      recipient: to,
      reason: "SEND_FAILED",
      error: err.message
    };
  }
}

module.exports = {
  setMailTransportForTest,
  escapeHtmlServer,
  getMailTransport,
  buildBookingConfirmationEmail,
  sendBookingEmailNotification
};
