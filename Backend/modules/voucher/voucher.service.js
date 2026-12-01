const { db } = require("../../database/sqlite");
const { getRawPool, useSqlServerVouchers } = require("../../database/sqlserver");
const { iso } = require("../../utils/crypto");
const { safeJsonStringArray, formatVndServer, parseEndTimestamp } = require("../../utils/formatters");

function toSqlDateValue(val, isEnd = false) {
  const s = String(val || "").trim();
  if (!s) return new Date();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return new Date(`${s}T${isEnd ? "23:59:59.000Z" : "00:00:00.000Z"}`);
  }
  const ms = isEnd ? parseEndTimestamp(s) : Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms) : new Date();
}

function publicVoucher(v, stats = null) {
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

function calculateVoucherDiscount(voucher, subtotal) {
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
  return {
    discountAmount: discount,
    finalTotal: Math.max(0, safeSubtotal - discount)
  };
}

function countPriorCustomerBookings({ userId, customerEmail, customerPhone }) {
  const clauses = [];
  const params = [];
  if (userId) {
    clauses.push("user_id = ?");
    params.push(userId);
  }
  if (customerEmail) {
    clauses.push("LOWER(customer_email) = LOWER(?)");
    params.push(customerEmail.trim());
  }
  if (customerPhone && customerPhone.trim() && customerPhone.trim() !== "0900000000") {
    clauses.push("customer_phone = ?");
    params.push(customerPhone.trim());
  }
  if (clauses.length === 0) return 0;
  const row = db.prepare(`
    SELECT COUNT(*) AS c FROM bookings
    WHERE status != 'CANCELLED' AND (${clauses.join(" OR ")})
  `).get(...params);
  return Number(row?.c || 0);
}

function countUserVoucherRedemptions({ voucherId, userId, customerEmail, customerPhone }) {
  const clauses = [];
  const params = [voucherId];
  if (userId) {
    clauses.push("user_id = ?");
    params.push(userId);
  }
  if (customerEmail) {
    clauses.push("LOWER(customer_email) = LOWER(?)");
    params.push(customerEmail.trim());
  }
  if (customerPhone && customerPhone.trim() && customerPhone.trim() !== "0900000000") {
    clauses.push("customer_phone = ?");
    params.push(customerPhone.trim());
  }
  if (clauses.length === 0) return 0;
  const row = db.prepare(`
    SELECT COUNT(*) AS c FROM voucher_redemptions
    WHERE voucher_id = ? AND status = 'ACTIVE' AND (${clauses.join(" OR ")})
  `).get(...params);
  return Number(row?.c || 0);
}

function evaluateVoucherRules(v, { normCode, tour, subtotal, sessionUser, priorCustomerCount = 0, userRedemptionsCount = 0 }) {
  if (!v) {
    return { ok: false, status: 422, errorCode: "VOUCHER_NOT_FOUND", detail: `Mã ưu đãi "${normCode}" không tồn tại.` };
  }
  if (!v.active) {
    return { ok: false, status: 422, errorCode: "VOUCHER_INACTIVE", detail: `Mã ưu đãi "${normCode}" hiện đang tạm ngưng hoạt động.` };
  }

  const now = Date.now();
  const startMs = Date.parse(v.start_at);
  const endMs = parseEndTimestamp(v.end_at);
  if (!isNaN(startMs) && now < startMs) {
    const startDisplay = new Date(startMs).toLocaleDateString("vi-VN");
    return { ok: false, status: 422, errorCode: "VOUCHER_NOT_STARTED", detail: `Mã ưu đãi "${normCode}" chưa đến thời gian áp dụng (bắt đầu từ ${startDisplay}).` };
  }
  if (!isNaN(endMs) && now > endMs) {
    const endDisplay = new Date(endMs).toLocaleDateString("vi-VN");
    return { ok: false, status: 422, errorCode: "VOUCHER_EXPIRED", detail: `Mã ưu đãi "${normCode}" đã hết hạn vào ngày ${endDisplay}.` };
  }

  const usageLimit = Number(v.usage_limit || 0);
  const usedCount = Number(v.used_count || 0);
  if (usageLimit > 0 && usedCount >= usageLimit) {
    return { ok: false, status: 422, errorCode: "VOUCHER_EXHAUSTED", detail: `Mã ưu đãi "${normCode}" đã hết lượt sử dụng.` };
  }

  const scopeType = v.scope_type || "all";
  if (tour) {
    if (scopeType === "region") {
      const regions = safeJsonStringArray(v.scope_regions_json);
      if (!regions.includes(tour.region)) {
        const regionLabel = { north: "Miền Bắc", central: "Miền Trung", south: "Miền Nam" };
        const names = regions.map(r => regionLabel[r] || r).join(", ") || "chỉ định";
        return { ok: false, status: 422, errorCode: "VOUCHER_WRONG_SCOPE", detail: `Mã ưu đãi "${normCode}" chỉ áp dụng cho tour thuộc khu vực: ${names}.` };
      }
    } else if (scopeType === "tours") {
      const allowedTours = safeJsonStringArray(v.scope_tour_ids_json).map(x => String(x).toUpperCase());
      const tourCandidates = [tour.id, tour.code, tour.sqlServerTourId].filter(Boolean).map(x => String(x).toUpperCase());
      if (!tourCandidates.some(tid => allowedTours.includes(tid))) {
        return { ok: false, status: 422, errorCode: "VOUCHER_WRONG_TOUR", detail: `Mã ưu đãi "${normCode}" không áp dụng cho tour "${tour.title}".` };
      }
    }
  }

  const minOrder = Number(v.min_order_value || 0);
  if (minOrder > 0 && subtotal < minOrder) {
    return {
      ok: false,
      status: 422,
      errorCode: "VOUCHER_MIN_ORDER",
      detail: `Mã ưu đãi "${normCode}" yêu cầu đơn tối thiểu ${formatVndServer(minOrder)} (hiện tại ${formatVndServer(subtotal)}).`
    };
  }

  const audience = v.target_audience || "all";
  if (audience === "logged_in" && !sessionUser) {
    return { ok: false, status: 422, errorCode: "VOUCHER_LOGIN_REQUIRED", detail: `Mã ưu đãi "${normCode}" chỉ áp dụng cho khách hàng đã đăng nhập tài khoản.` };
  }
  if (audience === "new_customer" && priorCustomerCount > 0) {
    return { ok: false, status: 422, errorCode: "VOUCHER_NEW_CUSTOMER_ONLY", detail: `Mã ưu đãi "${normCode}" chỉ dành cho khách hàng đặt tour lần đầu.` };
  }

  const perUserLimit = Number(v.per_user_limit || 0);
  if (perUserLimit > 0 && userRedemptionsCount >= perUserLimit) {
    return { ok: false, status: 422, errorCode: "VOUCHER_USER_LIMIT_REACHED", detail: `Bạn đã sử dụng hết ${perUserLimit} lượt áp dụng mã ưu đãi "${normCode}".` };
  }

  const { discountAmount, finalTotal } = calculateVoucherDiscount(v, subtotal);
  return {
    ok: true,
    voucher: publicVoucher(v),
    voucherRow: v,
    subtotalPrice: subtotal,
    discountAmount,
    finalTotal
  };
}

function validateVoucherForOrder({ code, tour, subtotal, sessionUser = null, resolvedUserId = null, customerEmail = "", customerPhone = "" }) {
  const normCode = String(code || "").trim().toUpperCase();
  if (!normCode) {
    return { ok: false, status: 422, errorCode: "EMPTY_CODE", detail: "Vui lòng nhập mã ưu đãi." };
  }

  const v = db.prepare("SELECT * FROM vouchers WHERE UPPER(code) = ?").get(normCode);
  const effectiveUserId = sessionUser?.id || resolvedUserId || null;
  const effectiveEmail = customerEmail || sessionUser?.email || "";
  const effectivePhone = customerPhone || sessionUser?.phone || "";
  const priorCustomerCount = v && v.target_audience === "new_customer"
    ? countPriorCustomerBookings({ userId: effectiveUserId, customerEmail: effectiveEmail, customerPhone: effectivePhone })
    : 0;
  const userRedemptionsCount = v && Number(v.per_user_limit || 0) > 0 && (effectiveUserId || effectiveEmail || effectivePhone)
    ? countUserVoucherRedemptions({ voucherId: v.id, userId: effectiveUserId, customerEmail: effectiveEmail, customerPhone: effectivePhone })
    : 0;

  return evaluateVoucherRules(v, {
    normCode,
    tour,
    subtotal,
    sessionUser,
    priorCustomerCount,
    userRedemptionsCount
  });
}

function releaseBookingVoucherRedemption(bookingId) {
  const activeRedemption = db.prepare(`
    SELECT id, voucher_id FROM voucher_redemptions
    WHERE booking_id = ? AND status = 'ACTIVE'
  `).get(bookingId);
  if (activeRedemption) {
    db.prepare("UPDATE voucher_redemptions SET status = 'RELEASED' WHERE id = ?").run(activeRedemption.id);
    db.prepare("UPDATE vouchers SET used_count = MAX(0, used_count - 1), updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), activeRedemption.voucher_id);
  }
}

function mapSqlServerVoucherRow(r) {
  if (!r) return null;
  let data = {};
  try {
    data = typeof r.DuLieuMoi === "string" ? JSON.parse(r.DuLieuMoi) : (r.DuLieuMoi || {});
  } catch {
    data = {};
  }
  const code = String(data.code || r.DuLieuCu || "").trim().toUpperCase();
  if (!code) return null;
  return {
    id: r.MaLog != null ? String(r.MaLog) : String(r.id),
    maLog: r.MaLog != null ? Number(r.MaLog) : null,
    rawPayload: data,
    code,
    name: data.name || "",
    description: data.description || "",
    discount_type: data.discountType || "percent",
    discount_value: Number(data.discountValue || 0),
    max_discount: data.maxDiscount !== null && data.maxDiscount !== undefined ? Number(data.maxDiscount) : null,
    min_order_value: Number(data.minOrderValue || 0),
    scope_type: data.scopeType || "all",
    scope_regions_json: JSON.stringify(Array.isArray(data.scopeRegions) ? data.scopeRegions : []),
    scope_tour_ids_json: JSON.stringify(Array.isArray(data.scopeTourIds) ? data.scopeTourIds : []),
    start_at: data.startAt || iso(r.ThoiGian),
    end_at: data.endAt || iso(r.ThoiGian),
    usage_limit: Number(data.usageLimit ?? 0),
    used_count: Number(data.usedCount ?? 0),
    per_user_limit: Number(data.perUserLimit ?? 1),
    target_audience: data.targetAudience || "all",
    active: data.active === false || data.active === 0 ? 0 : 1,
    created_at: data.createdAt || iso(r.ThoiGian),
    updated_at: data.updatedAt || iso(r.ThoiGian)
  };
}

function buildSqlServerVoucherJson(d, existing = null) {
  const nowIso = new Date().toISOString();
  return {
    code: d.code,
    name: d.name,
    description: d.description || "",
    discountType: d.discount_type,
    discountValue: Number(d.discount_value),
    maxDiscount: d.max_discount !== null && d.max_discount !== undefined ? Number(d.max_discount) : null,
    minOrderValue: Number(d.min_order_value || 0),
    scopeType: d.scope_type || "all",
    scopeRegions: Array.isArray(d.scope_regions) ? d.scope_regions : [],
    scopeTourIds: Array.isArray(d.scope_tour_ids) ? d.scope_tour_ids : [],
    startAt: toSqlDateValue(d.start_at, false).toISOString(),
    endAt: toSqlDateValue(d.end_at, true).toISOString(),
    usageLimit: Number(d.usage_limit ?? 0),
    usedCount: existing ? Number(existing.used_count || 0) : 0,
    perUserLimit: Number(d.per_user_limit ?? 1),
    targetAudience: d.target_audience || "all",
    active: Boolean(d.active),
    createdAt: existing?.created_at || nowIso,
    updatedAt: nowIso
  };
}

function ssNewRequest(txOrPool) {
  return txOrPool.request();
}

async function ssListActiveVouchers() {
  const pool = getRawPool();
  const res = await ssNewRequest(pool).query(`
    SELECT MaLog, DuLieuCu, DuLieuMoi, ThoiGian
    FROM dbo.AUDITLOG
    WHERE HanhDong = N'VOUCHER_DEF'
    ORDER BY MaLog DESC
  `);
  return (res.recordset || []).map(mapSqlServerVoucherRow).filter(v => v && v.active);
}

async function ssGetVoucherByIdOrCode(idOrCode, tx = null, lockForUpdate = false) {
  const req = ssNewRequest(tx || getRawPool());
  const raw = String(idOrCode || "").trim();
  const numericId = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : -1;
  req.input("numericId", numericId);
  req.input("normCode", raw.toUpperCase());
  const hint = lockForUpdate ? "WITH (UPDLOCK, HOLDLOCK)" : "";
  const res = await req.query(`
    SELECT TOP 1 MaLog, DuLieuCu, DuLieuMoi, ThoiGian
    FROM dbo.AUDITLOG ${hint}
    WHERE HanhDong = N'VOUCHER_DEF'
      AND (MaLog = @numericId OR UPPER(DuLieuCu) = @normCode)
    ORDER BY MaLog DESC
  `);
  return mapSqlServerVoucherRow(res.recordset?.[0] || null);
}

async function ssListVoucherUses(normCode = null, tx = null) {
  const req = ssNewRequest(tx || getRawPool());
  let where = "WHERE HanhDong = N'VOUCHER_USE'";
  if (normCode) {
    req.input("normCode", normCode.toUpperCase());
    where += " AND UPPER(DuLieuCu) = @normCode";
  }
  const res = await req.query(`
    SELECT TOP 1000 MaLog, MaNguoiThucHien, DuLieuCu, DuLieuMoi, ThoiGian
    FROM dbo.AUDITLOG ${where}
    ORDER BY MaLog DESC
  `);
  return (res.recordset || []).map(row => {
    let p = {};
    try { p = JSON.parse(row.DuLieuMoi || "{}"); } catch { }
    return {
      maLog: row.MaLog,
      code: String(p.code || row.DuLieuCu || "").toUpperCase(),
      voucherLogId: p.voucherLogId != null ? String(p.voucherLogId) : null,
      maDatTour: p.maDatTour ?? null,
      bookingExternalId: p.bookingExternalId || null,
      userExternalId: p.userExternalId || null,
      maNguoiDung: p.maNguoiDung ?? row.MaNguoiThucHien ?? null,
      email: String(p.email || "").trim().toLowerCase(),
      phone: String(p.phone || "").trim(),
      discountAmount: Number(p.discountAmount || 0),
      bookingTotal: Number(p.bookingTotal || 0),
      status: String(p.status || "ACTIVE").toUpperCase(),
      createdAt: p.createdAt || iso(row.ThoiGian)
    };
  });
}

async function ssValidateVoucherForOrder({ code, tour, subtotal, sessionUser = null, resolvedUserId = null, customerEmail = "", customerPhone = "" }, tx = null) {
  const normCode = String(code || "").trim().toUpperCase();
  if (!normCode) {
    return { ok: false, status: 422, errorCode: "EMPTY_CODE", detail: "Vui lòng nhập mã ưu đãi." };
  }
  const v = await ssGetVoucherByIdOrCode(normCode, tx, Boolean(tx));
  const effectiveUserId = sessionUser?.id || resolvedUserId || null;
  const effectiveEmail = (customerEmail || sessionUser?.email || "").trim().toLowerCase();
  const effectivePhone = (customerPhone || sessionUser?.phone || "").trim();

  let priorCustomerCount = 0;
  if (v && v.target_audience === "new_customer") {
    priorCustomerCount = countPriorCustomerBookings({
      userId: effectiveUserId,
      customerEmail: effectiveEmail,
      customerPhone: effectivePhone
    });
    if (priorCustomerCount === 0 && (effectiveUserId || effectiveEmail || effectivePhone)) {
      const allUses = await ssListVoucherUses(null, tx);
      const ssActiveMatch = allUses.some(u =>
        u.status === "ACTIVE" && (
          (effectiveUserId && (u.userExternalId === String(effectiveUserId) || String(u.maNguoiDung) === String(effectiveUserId))) ||
          (effectiveEmail && u.email === effectiveEmail) ||
          (effectivePhone && effectivePhone !== "0900000000" && u.phone === effectivePhone)
        )
      );
      if (ssActiveMatch) priorCustomerCount = 1;
    }
  }

  let userRedemptionsCount = 0;
  if (v && Number(v.per_user_limit || 0) > 0 && (effectiveUserId || effectiveEmail || effectivePhone)) {
    const uses = await ssListVoucherUses(normCode, tx);
    userRedemptionsCount = uses.filter(u =>
      u.status === "ACTIVE" && (
        (effectiveUserId && (u.userExternalId === String(effectiveUserId) || String(u.maNguoiDung) === String(effectiveUserId))) ||
        (effectiveEmail && u.email === effectiveEmail) ||
        (effectivePhone && effectivePhone !== "0900000000" && u.phone === effectivePhone)
      )
    ).length;
  }

  return evaluateVoucherRules(v, {
    normCode,
    tour,
    subtotal,
    sessionUser,
    priorCustomerCount,
    userRedemptionsCount
  });
}

async function ssBuildAllAdminVouchersWithStats() {
  const vouchersRes = await ssNewRequest(getRawPool()).query(`
    SELECT MaLog, DuLieuCu, DuLieuMoi, ThoiGian
    FROM dbo.AUDITLOG
    WHERE HanhDong = N'VOUCHER_DEF'
    ORDER BY MaLog DESC
  `);
  const allUses = await ssListVoucherUses(null);

  const extIds = [...new Set(allUses.map(u => u.bookingExternalId).filter(Boolean))];
  const localBookingsMap = new Map();
  if (extIds.length > 0) {
    const placeholders = extIds.map(() => "?").join(",");
    const bRows = db.prepare(`SELECT id, reference, customer_name, status, total_price FROM bookings WHERE id IN (${placeholders})`).all(...extIds);
    for (const br of bRows) localBookingsMap.set(br.id, br);
  }

  const byCode = new Map();
  for (const u of allUses) {
    if (!byCode.has(u.code)) byCode.set(u.code, []);
    byCode.get(u.code).push(u);
  }

  return (vouchersRes.recordset || []).map(row => {
    const v = mapSqlServerVoucherRow(row);
    if (!v) return null;
    const rawList = byCode.get(v.code) || [];
    const list = rawList.filter(u => u.voucherLogId ? String(u.voucherLogId) === String(v.maLog) : true);
    let activeRedemptions = 0;
    let completedRedemptions = 0;
    let totalDiscountGranted = 0;
    let totalRevenue = 0;

    const recentRedemptions = [];
    for (const u of list) {
      const lb = u.bookingExternalId ? localBookingsMap.get(u.bookingExternalId) : null;
      const bStatus = lb?.status || u.status;
      const bTotal = lb ? Number(lb.total_price || 0) : Number(u.bookingTotal || 0);
      if (u.status === "ACTIVE" && bStatus !== "CANCELLED") {
        activeRedemptions += 1;
        totalDiscountGranted += Number(u.discountAmount || 0);
        totalRevenue += bTotal;
        if (["PAID", "CONFIRMED", "COMPLETED"].includes(bStatus)) completedRedemptions += 1;
      }
      if (recentRedemptions.length < 10) {
        recentRedemptions.push({
          bookingId: u.bookingExternalId || (u.maDatTour != null ? String(u.maDatTour) : String(u.maLog)),
          bookingRef: lb?.reference || (u.maDatTour != null ? `SQL-${u.maDatTour}` : u.bookingExternalId || String(u.maLog)),
          customerName: lb?.customer_name || u.email || "Khách hàng",
          customerEmail: u.email || "",
          bookingStatus: bStatus,
          discountAmount: Number(u.discountAmount || 0),
          bookingTotal: bTotal,
          status: u.status,
          createdAt: u.createdAt
        });
      }
    }

    return publicVoucher(v, {
      activeRedemptions,
      completedRedemptions,
      totalDiscountGranted,
      totalRevenue,
      recentRedemptions
    });
  }).filter(Boolean);
}

async function ssReleaseVoucherByExternalBooking(bookingId) {
  if (!useSqlServerVouchers() || !bookingId) return;
  try {
    const allUses = await ssListVoucherUses(null);
    const matches = allUses.filter(u => u.bookingExternalId === String(bookingId) && u.status === "ACTIVE");
    if (matches.length === 0) return;

    const req = ssNewRequest(getRawPool());
    req.input("bookingExtId", String(bookingId));
    const updRes = await req.query(`
      UPDATE dbo.AUDITLOG
      SET DuLieuMoi = JSON_MODIFY(DuLieuMoi, '$.status', N'RELEASED')
      OUTPUT UPPER(inserted.DuLieuCu) AS MaCode
      WHERE HanhDong = N'VOUCHER_USE'
        AND ISJSON(DuLieuMoi) = 1
        AND JSON_VALUE(CASE WHEN ISJSON(DuLieuMoi) = 1 THEN DuLieuMoi END, '$.bookingExternalId') = @bookingExtId
        AND JSON_VALUE(CASE WHEN ISJSON(DuLieuMoi) = 1 THEN DuLieuMoi END, '$.status') = N'ACTIVE'
    `);
    const releasedCodes = new Map();
    for (const r of (updRes.recordset || [])) {
      const c = String(r.MaCode || "").toUpperCase();
      if (c) releasedCodes.set(c, (releasedCodes.get(c) || 0) + 1);
    }
    for (const [code, cnt] of releasedCodes.entries()) {
      const v = await ssGetVoucherByIdOrCode(code);
      if (v) {
        const nextPayload = { ...v.rawPayload, usedCount: Math.max(0, Number(v.used_count || 0) - cnt), updatedAt: new Date().toISOString() };
        const dReq = ssNewRequest(getRawPool());
        dReq.input("maLog", v.maLog);
        dReq.input("payload", JSON.stringify(nextPayload));
        await dReq.query("UPDATE dbo.AUDITLOG SET DuLieuMoi = @payload WHERE MaLog = @maLog AND HanhDong = N'VOUCHER_DEF'");
      }
    }
  } catch (err) {
    console.warn("[SQL SERVER] Release voucher warning:", err.message);
  }
}

function parseAdminVoucherInput(body, isPatch = false) {
  const b = body || {};
  const out = {};

  if (!isPatch || b.code !== undefined) {
    const code = String(b.code || "").trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,32}$/.test(code)) {
      return { error: "Mã ưu đãi phải dài 3-32 ký tự (chữ in hoa, số, gạch ngang hoặc gạch dưới)." };
    }
    out.code = code;
  }
  if (!isPatch || b.name !== undefined) {
    const name = String(b.name || "").trim();
    if (name.length < 2 || name.length > 160) {
      return { error: "Tên chương trình khuyến mãi phải từ 2 đến 160 ký tự." };
    }
    out.name = name;
  }
  if (!isPatch || b.description !== undefined) {
    out.description = String(b.description || "").trim();
  }
  const rawType = b.discount_type ?? b.discountType;
  if (!isPatch || rawType !== undefined) {
    const discountType = String(rawType || "percent").trim().toLowerCase();
    if (!["percent", "fixed"].includes(discountType)) {
      return { error: "Loại giảm giá phải là 'percent' (%) hoặc 'fixed' (số tiền cố định)." };
    }
    out.discount_type = discountType;
  }
  const rawVal = b.discount_value ?? b.discountValue;
  if (!isPatch || rawVal !== undefined) {
    const valNum = Math.round(Number(rawVal));
    if (isNaN(valNum) || valNum <= 0) return { error: "Giá trị giảm phải lớn hơn 0." };
    out.discount_value = valNum;
  }
  const rawMax = b.max_discount ?? b.maxDiscount;
  if (!isPatch || rawMax !== undefined) {
    if (rawMax === undefined || rawMax === null || rawMax === "" || Number(rawMax) <= 0) {
      out.max_discount = null;
    } else {
      const m = Math.round(Number(rawMax));
      if (isNaN(m) || m < 0) return { error: "Số tiền giảm tối đa không hợp lệ." };
      out.max_discount = m;
    }
  }
  const rawMinOrder = b.min_order_value ?? b.minOrderValue;
  if (!isPatch || rawMinOrder !== undefined) {
    const minVal = Math.round(Number(rawMinOrder || 0));
    if (isNaN(minVal) || minVal < 0) return { error: "Giá trị đơn hàng tối thiểu không được âm." };
    out.min_order_value = minVal;
  }
  const rawScope = b.scope_type ?? b.scopeType;
  if (!isPatch || rawScope !== undefined) {
    const scopeType = String(rawScope || "all").trim().toLowerCase();
    if (!["all", "region", "tours"].includes(scopeType)) {
      return { error: "Phạm vi áp dụng chỉ hỗ trợ: all, region, tours." };
    }
    out.scope_type = scopeType;
  }
  const rawRegions = b.scope_regions ?? b.scopeRegions;
  if (!isPatch || rawRegions !== undefined) {
    const allowedRegions = new Set(["north", "central", "south"]);
    const arr = safeJsonStringArray(rawRegions).map(r => r.toLowerCase()).filter(r => allowedRegions.has(r));
    out.scope_regions = [...new Set(arr)];
  }
  const rawTours = b.scope_tour_ids ?? b.scopeTourIds;
  if (!isPatch || rawTours !== undefined) {
    const arr = safeJsonStringArray(rawTours).map(t => t.toUpperCase());
    out.scope_tour_ids = [...new Set(arr)];
  }
  const rawStart = b.start_at ?? b.startAt;
  if (!isPatch || rawStart !== undefined) {
    const startMs = Date.parse(rawStart);
    if (isNaN(startMs)) return { error: "Thời gian bắt đầu không hợp lệ." };
    out.start_at = new Date(startMs).toISOString();
  }
  const rawEnd = b.end_at ?? b.endAt;
  if (!isPatch || rawEnd !== undefined) {
    const endMs = parseEndTimestamp(rawEnd);
    if (isNaN(endMs)) return { error: "Thời gian kết thúc không hợp lệ." };
    out.end_at = /^\d{4}-\d{2}-\d{2}$/.test(String(rawEnd).trim())
      ? new Date(endMs).toISOString()
      : new Date(Date.parse(rawEnd)).toISOString();
  }
  const rawLimit = b.usage_limit ?? b.usageLimit;
  if (!isPatch || rawLimit !== undefined) {
    const lim = Math.round(Number(rawLimit ?? 100));
    if (isNaN(lim) || lim < 0) return { error: "Tổng số lượt sử dụng không hợp lệ." };
    out.usage_limit = lim;
  }
  const rawPerUser = b.per_user_limit ?? b.perUserLimit;
  if (!isPatch || rawPerUser !== undefined) {
    const pLim = Math.round(Number(rawPerUser ?? 1));
    if (isNaN(pLim) || pLim < 0) return { error: "Giới hạn lượt mỗi khách không hợp lệ." };
    out.per_user_limit = pLim;
  }
  const rawAud = b.target_audience ?? b.targetAudience;
  if (!isPatch || rawAud !== undefined) {
    const aud = String(rawAud || "all").trim().toLowerCase();
    if (!["all", "new_customer", "logged_in"].includes(aud)) {
      return { error: "Đối tượng áp dụng phải là: all, logged_in, hoặc new_customer." };
    }
    out.target_audience = aud;
  }
  if (!isPatch || b.active !== undefined) {
    out.active = b.active === undefined ? 1 : (b.active ? 1 : 0);
  }
  return { data: out };
}

function buildAdminVoucherStats(voucherId) {
  const redRows = db.prepare(`
    SELECT vr.*, b.reference AS booking_ref, b.customer_name AS booking_customer_name,
           b.status AS booking_status, b.total_price AS booking_total_price
    FROM voucher_redemptions vr
    LEFT JOIN bookings b ON b.id = vr.booking_id
    WHERE vr.voucher_id = ?
    ORDER BY vr.created_at DESC
    LIMIT 20
  `).all(voucherId);

  const agg = db.prepare(`
    SELECT
      COUNT(CASE WHEN vr.status = 'ACTIVE' AND COALESCE(b.status, '') != 'CANCELLED' THEN 1 END) AS active_cnt,
      COUNT(CASE WHEN vr.status = 'ACTIVE' AND b.status IN ('PAID', 'CONFIRMED', 'COMPLETED') THEN 1 END) AS paid_cnt,
      COALESCE(SUM(CASE WHEN vr.status = 'ACTIVE' AND COALESCE(b.status, '') != 'CANCELLED' THEN vr.discount_amount ELSE 0 END), 0) AS discount_sum,
      COALESCE(SUM(CASE WHEN vr.status = 'ACTIVE' AND COALESCE(b.status, '') != 'CANCELLED' THEN COALESCE(b.total_price, 0) ELSE 0 END), 0) AS revenue_sum
    FROM voucher_redemptions vr
    LEFT JOIN bookings b ON b.id = vr.booking_id
    WHERE vr.voucher_id = ?
  `).get(voucherId);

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

module.exports = {
  toSqlDateValue,
  publicVoucher,
  calculateVoucherDiscount,
  validateVoucherForOrder,
  releaseBookingVoucherRedemption,
  mapSqlServerVoucherRow,
  buildSqlServerVoucherJson,
  ssNewRequest,
  ssListActiveVouchers,
  ssGetVoucherByIdOrCode,
  ssListVoucherUses,
  ssValidateVoucherForOrder,
  ssBuildAllAdminVouchersWithStats,
  ssReleaseVoucherByExternalBooking,
  parseAdminVoucherInput,
  buildAdminVoucherStats
};
