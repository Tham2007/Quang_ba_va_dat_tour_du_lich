import { safeJsonStringArray, formatVndServer, parseEndTimestamp } from "./formatters.js";

export function publicVoucher(v, stats = null) {
  const scopeRegions = safeJsonStringArray(v.scope_regions_json);
  const scopeTourIds = safeJsonStringArray(v.scope_tour_ids_json);
  const usageLimit = Number(v.usage_limit || 0);
  const usedCount = Number(v.used_count || 0);
  const remainingUses = usageLimit > 0 ? Math.max(0, usageLimit - usedCount) : null;
  const now = Date.now();
  const startMs = Date.parse(v.start_at);
  const endMs = parseEndTimestamp(v.end_at);

  let lifecycleStatus = "ACTIVE";
  if (!v.active) lifecycleStatus = "INACTIVE";
  else if (!isNaN(startMs) && now < startMs) lifecycleStatus = "SCHEDULED";
  else if (!isNaN(endMs) && now > endMs) lifecycleStatus = "EXPIRED";
  else if (usageLimit > 0 && usedCount >= usageLimit) lifecycleStatus = "EXHAUSTED";

  const dto = {
    id: v.id,
    code: String(v.code || "").toUpperCase(),
    name: v.name,
    description: v.description || "",
    discountType: v.discount_type,
    discountValue: Number(v.discount_value),
    maxDiscount: v.max_discount !== null && v.max_discount !== undefined && Number(v.max_discount) > 0 ? Number(v.max_discount) : null,
    minOrderValue: Number(v.min_order_value || 0),
    scopeType: v.scope_type || "all",
    scopeRegions,
    scopeTourIds,
    startAt: v.start_at,
    endAt: v.end_at,
    usageLimit,
    usedCount,
    remainingUses,
    perUserLimit: Number(v.per_user_limit ?? 1),
    targetAudience: v.target_audience || "all",
    active: Boolean(v.active),
    lifecycleStatus,
    createdAt: v.created_at || null,
    updatedAt: v.updated_at || null
  };
  if (stats) dto.stats = stats;
  return dto;
}

export function calculateVoucherDiscount(voucher, subtotal) {
  const safeSubtotal = Math.max(0, Number(subtotal) || 0);
  let discount = 0;
  if (voucher.discount_type === "percent") {
    const pct = Math.max(0, Math.min(100, Number(voucher.discount_value) || 0));
    discount = Math.round((safeSubtotal * pct) / 100);
    const maxCap = Number(voucher.max_discount || 0);
    if (maxCap > 0) discount = Math.min(discount, maxCap);
  } else {
    discount = Math.max(0, Math.round(Number(voucher.discount_value) || 0));
  }
  discount = Math.max(0, Math.min(safeSubtotal, discount));
  return { discountAmount: discount, finalTotal: Math.max(0, safeSubtotal - discount) };
}

export async function validateVoucherForOrder(db, { code, tour, subtotal, sessionUser = null, resolvedUserId = null, customerEmail = "", customerPhone = "" }) {
  const normCode = String(code || "").trim().toUpperCase();
  if (!normCode) {
    return { ok: false, status: 422, errorCode: "EMPTY_CODE", detail: "Vui lòng nhập mã ưu đãi." };
  }
  const v = await db.prepare("SELECT * FROM vouchers WHERE UPPER(code) = ?").bind(normCode).first();
  if (!v) return { ok: false, status: 422, errorCode: "VOUCHER_NOT_FOUND", detail: `Mã ưu đãi "${normCode}" không tồn tại.` };
  if (!v.active) return { ok: false, status: 422, errorCode: "VOUCHER_INACTIVE", detail: `Mã ưu đãi "${normCode}" hiện đang tạm ngưng hoạt động.` };

  const now = Date.now();
  const startMs = Date.parse(v.start_at);
  const endMs = parseEndTimestamp(v.end_at);
  if (!isNaN(startMs) && now < startMs) {
    return { ok: false, status: 422, errorCode: "VOUCHER_NOT_STARTED", detail: `Mã ưu đãi "${normCode}" chưa đến thời gian áp dụng.` };
  }
  if (!isNaN(endMs) && now > endMs) {
    return { ok: false, status: 422, errorCode: "VOUCHER_EXPIRED", detail: `Mã ưu đãi "${normCode}" đã hết hạn.` };
  }

  const usageLimit = Number(v.usage_limit || 0);
  const usedCount = Number(v.used_count || 0);
  if (usageLimit > 0 && usedCount >= usageLimit) {
    return { ok: false, status: 422, errorCode: "VOUCHER_EXHAUSTED", detail: `Mã ưu đãi "${normCode}" đã hết lượt sử dụng.` };
  }

  if (tour) {
    if (v.scope_type === "region") {
      const regions = safeJsonStringArray(v.scope_regions_json);
      if (!regions.includes(tour.region)) {
        return { ok: false, status: 422, errorCode: "VOUCHER_WRONG_SCOPE", detail: `Mã ưu đãi "${normCode}" không áp dụng cho khu vực này.` };
      }
    } else if (v.scope_type === "tours") {
      const allowedTours = safeJsonStringArray(v.scope_tour_ids_json).map(x => String(x).toUpperCase());
      if (!allowedTours.includes(String(tour.id).toUpperCase())) {
        return { ok: false, status: 422, errorCode: "VOUCHER_WRONG_TOUR", detail: `Mã ưu đãi "${normCode}" không áp dụng cho tour "${tour.title}".` };
      }
    }
  }

  const minOrder = Number(v.min_order_value || 0);
  if (minOrder > 0 && subtotal < minOrder) {
    return { ok: false, status: 422, errorCode: "VOUCHER_MIN_ORDER", detail: `Mã ưu đãi "${normCode}" yêu cầu đơn tối thiểu ${formatVndServer(minOrder)}.` };
  }

  const audience = v.target_audience || "all";
  if (audience === "logged_in" && !sessionUser) {
    return { ok: false, status: 422, errorCode: "VOUCHER_LOGIN_REQUIRED", detail: `Mã ưu đãi "${normCode}" chỉ áp dụng cho khách hàng đã đăng nhập tài khoản.` };
  }

  const effectiveUserId = sessionUser?.id || resolvedUserId || null;
  const effectiveEmail = customerEmail || sessionUser?.email || "";
  const effectivePhone = customerPhone || sessionUser?.phone || "";

  if (audience === "new_customer") {
    const clauses = [];
    const params = [];
    if (effectiveUserId) { clauses.push("user_id = ?"); params.push(effectiveUserId); }
    if (effectiveEmail) { clauses.push("LOWER(customer_email) = LOWER(?)"); params.push(effectiveEmail.trim()); }
    if (effectivePhone && effectivePhone !== "0900000000") { clauses.push("customer_phone = ?"); params.push(effectivePhone.trim()); }
    if (clauses.length > 0) {
      const row = await db.prepare(`SELECT COUNT(*) AS c FROM bookings WHERE status != 'CANCELLED' AND (${clauses.join(" OR ")})`).bind(...params).first();
      if (Number(row?.c || 0) > 0) {
        return { ok: false, status: 422, errorCode: "VOUCHER_NEW_CUSTOMER_ONLY", detail: `Mã ưu đãi "${normCode}" chỉ dành cho khách hàng đặt tour lần đầu.` };
      }
    }
  }

  const perUserLimit = Number(v.per_user_limit || 0);
  if (perUserLimit > 0 && (effectiveUserId || effectiveEmail || effectivePhone)) {
    const clauses = [];
    const params = [v.id];
    if (effectiveUserId) { clauses.push("user_id = ?"); params.push(effectiveUserId); }
    if (effectiveEmail) { clauses.push("LOWER(customer_email) = LOWER(?)"); params.push(effectiveEmail.trim()); }
    if (effectivePhone && effectivePhone !== "0900000000") { clauses.push("customer_phone = ?"); params.push(effectivePhone.trim()); }
    const rRow = await db.prepare(`SELECT COUNT(*) AS c FROM voucher_redemptions WHERE voucher_id = ? AND status = 'ACTIVE' AND (${clauses.join(" OR ")})`).bind(...params).first();
    if (Number(rRow?.c || 0) >= perUserLimit) {
      return { ok: false, status: 422, errorCode: "VOUCHER_USER_LIMIT_REACHED", detail: `Bạn đã sử dụng hết ${perUserLimit} lượt áp dụng mã ưu đãi "${normCode}".` };
    }
  }

  const { discountAmount, finalTotal } = calculateVoucherDiscount(v, subtotal);
  return { ok: true, voucher: publicVoucher(v), voucherRow: v, subtotalPrice: subtotal, discountAmount, finalTotal };
}

export async function releaseBookingVoucherRedemption(db, bookingId) {
  const activeRedemption = await db.prepare(`
    SELECT id, voucher_id FROM voucher_redemptions
    WHERE booking_id = ? AND status = 'ACTIVE'
  `).bind(bookingId).first();
  if (activeRedemption) {
    await db.prepare("UPDATE voucher_redemptions SET status = 'RELEASED' WHERE id = ?").bind(activeRedemption.id).run();
    await db.prepare("UPDATE vouchers SET used_count = MAX(0, used_count - 1), updated_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), activeRedemption.voucher_id).run();
  }
}

export async function buildAdminVoucherStats(db, voucherId) {
  const redRes = await db.prepare(`
    SELECT vr.*, b.reference AS booking_ref, b.customer_name AS booking_customer_name,
           b.status AS booking_status, b.total_price AS booking_total_price
    FROM voucher_redemptions vr
    LEFT JOIN bookings b ON b.id = vr.booking_id
    WHERE vr.voucher_id = ?
    ORDER BY vr.created_at DESC
    LIMIT 20
  `).bind(voucherId).all();
  const redRows = redRes.results || [];

  const agg = await db.prepare(`
    SELECT
      COUNT(CASE WHEN vr.status = 'ACTIVE' AND COALESCE(b.status, '') != 'CANCELLED' THEN 1 END) AS active_cnt,
      COUNT(CASE WHEN vr.status = 'ACTIVE' AND b.status IN ('PAID', 'CONFIRMED', 'COMPLETED') THEN 1 END) AS paid_cnt,
      COALESCE(SUM(CASE WHEN vr.status = 'ACTIVE' AND COALESCE(b.status, '') != 'CANCELLED' THEN vr.discount_amount ELSE 0 END), 0) AS discount_sum,
      COALESCE(SUM(CASE WHEN vr.status = 'ACTIVE' AND COALESCE(b.status, '') != 'CANCELLED' THEN COALESCE(b.total_price, 0) ELSE 0 END), 0) AS revenue_sum
    FROM voucher_redemptions vr
    LEFT JOIN bookings b ON b.id = vr.booking_id
    WHERE vr.voucher_id = ?
  `).bind(voucherId).first();

  return {
    activeRedemptions: Number(agg?.active_cnt ?? 0),
    completedRedemptions: Number(agg?.paid_cnt ?? 0),
    totalDiscountGranted: Number(agg?.discount_sum ?? 0),
    totalRevenue: Number(agg?.revenue_sum ?? 0),
    recentRedemptions: redRows.slice(0, 10).map(r => ({
      bookingId: r.booking_id,
      bookingRef: r.booking_ref || r.booking_id,
      customerName: r.booking_customer_name || r.customer_email || "Khách hàng",
      customerEmail: r.customer_email || "",
      bookingStatus: r.booking_status || r.status,
      discountAmount: Number(r.discount_amount || 0),
      bookingTotal: Number(r.booking_total_price || 0),
      status: r.status,
      createdAt: r.created_at
    }))
  };
}
