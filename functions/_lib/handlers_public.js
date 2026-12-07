import { hashPassword, verifyPassword, tokenHash } from "./crypto.js";
import { jsonResponse, parseBody, parseCookies, getSessionUser, createSession, clearSessionCookies, requireAuth } from "./http.js";
import { releaseBookingInventory } from "./booking_expiry.js";
import {
  publicSchedule,
  tourDepartureStatus,
  safeJsonStringArray,
  publicTour,
  userDict,
  bookingDict,
  formatVndServer,
  parseEndTimestamp,
  calculateTotals,
  audit
} from "./formatters.js";
import { publicVoucher, validateVoucherForOrder } from "./vouchers.js";
import { handleAssistantChat } from "./ai.js";

function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function validateSepayWebhook(request, env) {
  const apiKey = typeof env.SEPAY_API_KEY === "string" ? env.SEPAY_API_KEY.trim() : "";
  if (!apiKey) return { ok: false, status: 503, detail: "SePay webhook chưa được cấu hình khóa xác thực." };

  const authorization = request.headers.get("authorization") || "";
  const suppliedKey = (
    authorization.replace(/^(?:Apikey|Bearer)\s+/i, "") ||
    request.headers.get("x-api-key") ||
    ""
  ).trim();
  if (constantTimeEqual(suppliedKey, apiKey)) return { ok: true };

  const signature = (request.headers.get("x-sepay-signature") || request.headers.get("x-signature") || "")
    .replace(/^sha256=/i, "")
    .trim()
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(signature)) return { ok: false, status: 401, detail: "Khóa bảo mật SePay không hợp lệ." };

  const body = await request.clone().text();
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(apiKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const expected = bytesToHex(await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(body)));
  return constantTimeEqual(signature, expected)
    ? { ok: true }
    : { ok: false, status: 401, detail: "Chữ ký SePay không hợp lệ." };
}

export async function handlePublicRoutes(db, env, request, subPath) {
  const url = new URL(request.url);
  const method = request.method;

  // 1. Health check
  if (subPath === "/health/ready" && method === "GET") {
    const row = await db.prepare("SELECT COUNT(*) AS c FROM tours").first();
    return jsonResponse({
      status: "ok",
      db: "Cloudflare D1 (delta-travel-db)",
      catalogMode: "d1",
      sqlServerConnected: false,
      voucherDatabase: "Cloudflare D1",
      writesDatabase: "Cloudflare D1",
      tours: Number(row?.c || 0)
    });
  }

  // 2. Auth Routes
  if (subPath === "/auth/bootstrap-admin" && method === "POST") {
    const bootstrapToken = typeof env.ADMIN_BOOTSTRAP_TOKEN === "string" ? env.ADMIN_BOOTSTRAP_TOKEN.trim() : "";
    const suppliedToken = request.headers.get("x-admin-bootstrap-token") || "";
    if (!bootstrapToken) {
      return jsonResponse({ detail: "Tạo quản trị viên đầu tiên chưa được bật trên máy chủ." }, 404);
    }
    if (!constantTimeEqual(suppliedToken, bootstrapToken)) {
      return jsonResponse({ detail: "Mã khởi tạo quản trị không hợp lệ." }, 401);
    }

    const body = await parseBody(request);
    const fullName = typeof body.full_name === "string" ? body.full_name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const password = body.password;
    if (fullName.length < 2 || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email) ||
        !/^0[35789]\d{8}$/.test(phone) || typeof password !== "string" ||
        password.length < 12 || password.length > 128) {
      return jsonResponse({ detail: "Thông tin quản trị viên không hợp lệ." }, 422);
    }
    const duplicate = await db.prepare("SELECT id FROM users WHERE LOWER(email) = ? OR phone = ?")
      .bind(email, phone).first();
    if (duplicate) return jsonResponse({ detail: "Email hoặc số điện thoại đã được sử dụng." }, 409);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const passwordHash = await hashPassword(password);
    const results = await db.batch([
      db.prepare(`
        INSERT INTO system_settings (key, value, updated_at)
        SELECT 'initial_admin_id', ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'ADMIN')
          AND NOT EXISTS (SELECT 1 FROM system_settings WHERE key = 'initial_admin_id')
      `).bind(id, now),
      db.prepare(`
        INSERT INTO users (id, full_name, email, phone, password_hash, role, active, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, 'ADMIN', 1, ?, ?
        WHERE EXISTS (SELECT 1 FROM system_settings WHERE key = 'initial_admin_id' AND value = ?)
      `).bind(id, fullName, email, phone, passwordHash, now, now, id)
    ]);
    if (Number(results[0]?.meta?.changes || 0) !== 1 || Number(results[1]?.meta?.changes || 0) !== 1) {
      return jsonResponse({ detail: "Quản trị viên đầu tiên đã được khởi tạo." }, 409);
    }
    const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
    const session = await createSession(db, env, user, request);
    await audit(db, id, "INITIAL_ADMIN_CREATED", id);
    return jsonResponse({
      ...(await userDict(db, user)),
      token: session.rawSession,
      csrfToken: session.rawCsrf,
      expiresAt: session.expires.toISOString()
    }, 201, { "Set-Cookie": session.setCookies });
  }

  if (subPath === "/auth/register" && method === "POST") {
    const body = await parseBody(request);
    const { full_name, email, phone, password } = body || {};
    if (typeof full_name !== "string" || full_name.trim().length < 2) return jsonResponse({ detail: "Họ tên phải có ít nhất 2 ký tự." }, 422);
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email.trim())) return jsonResponse({ detail: "Email không hợp lệ." }, 422);
    if (typeof phone !== "string" || !/^0[35789]\d{8}$/.test(phone.trim())) return jsonResponse({ detail: "Số điện thoại Việt Nam không hợp lệ." }, 422);
    if (typeof password !== "string" || password.length < 12 || password.length > 128) return jsonResponse({ detail: "Mật khẩu phải có từ 12 đến 128 ký tự." }, 422);

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    const existing = await db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR phone = ?").bind(cleanEmail, cleanPhone).first();
    const now = new Date().toISOString();
    if (existing) {
      return jsonResponse({ detail: "Email hoặc số điện thoại đã tồn tại trên hệ thống." }, 409);
    }

    const pwdHash = await hashPassword(password);
    const id = crypto.randomUUID();
    await db.prepare(`
      INSERT INTO users (id, full_name, email, phone, password_hash, role, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'CUSTOMER', 1, ?, ?)
    `).bind(id, full_name.trim(), cleanEmail, cleanPhone, pwdHash, now, now).run();

    const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
    const sess = await createSession(db, env, user, request);
    await audit(db, id, "USER_REGISTERED", id, { email: user.email });
    return jsonResponse(await userDict(db, user), 201, { "Set-Cookie": sess.setCookies });
  }

  if (subPath === "/auth/login" && method === "POST") {
    const body = await parseBody(request);
    const { email, username, password } = body || {};
    const ident = String(email || username || "").trim();
    if (!ident || !password) return jsonResponse({ detail: "Vui lòng nhập tài khoản và mật khẩu." }, 422);

    const user = await db.prepare(`
      SELECT * FROM users
      WHERE LOWER(email) = LOWER(?) OR phone = ?
    `).bind(ident, ident).first();

    if (!user || !user.active || !await verifyPassword(password, user.password_hash)) {
      return jsonResponse({ detail: "Thông tin đăng nhập không chính xác." }, 401);
    }

    if (user.password_hash.startsWith("scrypt$")) {
      const upgradedHash = await hashPassword(password);
      await db.prepare(`
        UPDATE users SET password_hash = ?, updated_at = ?
        WHERE id = ? AND password_hash = ?
      `).bind(upgradedHash, new Date().toISOString(), user.id, user.password_hash).run();
    }

    const sess = await createSession(db, env, user, request);
    await audit(db, user.id, "USER_LOGIN", user.id);
    return jsonResponse({
      ...(await userDict(db, user)),
      token: sess.rawSession,
      csrfToken: sess.rawCsrf,
      expiresAt: sess.expires.toISOString()
    }, 200, { "Set-Cookie": sess.setCookies });
  }

  if (subPath === "/auth/reset-password" && method === "POST") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const body = await parseBody(request);
    const currentPassword = body?.currentPassword;
    const pass = body?.newPassword;
    if (typeof currentPassword !== "string" || typeof pass !== "string" ||
        pass.length < 12 || pass.length > 128) {
      return jsonResponse({ detail: "Cần xác nhận mật khẩu hiện tại; mật khẩu mới phải có từ 12 đến 128 ký tự." }, 422);
    }
    if (!await verifyPassword(currentPassword, auth.user.password_hash)) {
      return jsonResponse({ detail: "Mật khẩu hiện tại không chính xác." }, 401);
    }

    const newHash = await hashPassword(pass);
    await db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
      .bind(newHash, new Date().toISOString(), auth.user.id).run();
    await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(auth.user.id).run();
    await audit(db, auth.user.id, "PASSWORD_RESET", auth.user.id);
    const updatedUser = await db.prepare("SELECT * FROM users WHERE id = ?").bind(auth.user.id).first();
    const sess = await createSession(db, env, updatedUser, request);
    return jsonResponse({
      success: true,
      message: "Đặt lại mật khẩu thành công!",
      user: await userDict(db, updatedUser),
      token: sess.rawSession,
      csrfToken: sess.rawCsrf,
      expiresAt: sess.expires.toISOString()
    }, 200, { "Set-Cookie": sess.setCookies });
  }

  if (subPath === "/auth/session" && method === "GET") {
    const user = await getSessionUser(db, env, request);
    return jsonResponse(user ? { authenticated: true, user: await userDict(db, user) } : { authenticated: false, user: null });
  }

  if (subPath === "/auth/me" && method === "GET") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    return jsonResponse(await userDict(db, auth.user));
  }

  if (subPath === "/auth/profile" && method === "PATCH") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const body = await parseBody(request);
    const { full_name, phone, avatar } = body || {};
    if (phone && !/^0[35789]\d{8}$/.test(phone)) return jsonResponse({ detail: "Số điện thoại không hợp lệ." }, 422);
    if (phone) {
      const dup = await db.prepare("SELECT id FROM users WHERE phone = ? AND id != ?").bind(phone, auth.user.id).first();
      if (dup) return jsonResponse({ detail: "Số điện thoại đã được dùng." }, 409);
    }
    const newName = full_name ? full_name.trim() : auth.user.full_name;
    const newPhone = phone ? phone.trim() : auth.user.phone;
    const newAvatar = typeof avatar !== "undefined" ? avatar : (auth.user.avatar || null);
    await db.prepare("UPDATE users SET full_name = ?, phone = ?, avatar = ?, updated_at = ? WHERE id = ?")
      .bind(newName, newPhone, newAvatar, new Date().toISOString(), auth.user.id).run();
    const updated = await db.prepare("SELECT * FROM users WHERE id = ?").bind(auth.user.id).first();
    await audit(db, auth.user.id, "PROFILE_UPDATED", auth.user.id);
    return jsonResponse(await userDict(db, updated));
  }

  if (subPath === "/auth/change-password" && method === "POST") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const body = await parseBody(request);
    const { old_password, new_password } = body || {};
    if (typeof old_password !== "string" || typeof new_password !== "string" ||
        new_password.length < 12 || new_password.length > 128) {
      return jsonResponse({ detail: "Mật khẩu mới phải có từ 12 đến 128 ký tự." }, 422);
    }
    if (!await verifyPassword(old_password, auth.user.password_hash)) {
      return jsonResponse({ detail: "Mật khẩu cũ không chính xác." }, 401);
    }
    await db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
      .bind(await hashPassword(new_password), new Date().toISOString(), auth.user.id).run();
    await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(auth.user.id).run();
    await audit(db, auth.user.id, "PASSWORD_CHANGED", auth.user.id);
    return jsonResponse({ status: "ok", message: "Đổi mật khẩu thành công." });
  }

  if (subPath === "/auth/logout" && method === "POST") {
    const cookies = parseCookies(request);
    if (cookies.delta_session) {
      await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await tokenHash(cookies.delta_session)).run();
    }
    return jsonResponse({ status: "ok" }, 200, { "Set-Cookie": clearSessionCookies(request) });
  }

  // 3. Favorites
  if (subPath === "/favorites" && method === "GET") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const res = await db.prepare("SELECT tour_id FROM favorites WHERE user_id = ? ORDER BY created_at DESC").bind(auth.user.id).all();
    return jsonResponse((res.results || []).map(r => r.tour_id));
  }

  const favMatch = subPath.match(/^\/favorites\/([^/]+)$/);
  if (favMatch) {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const tour_id = decodeURIComponent(favMatch[1]);
    if (method === "POST") {
      const tour = await db.prepare("SELECT id FROM tours WHERE id = ?").bind(tour_id).first();
      if (!tour) return jsonResponse({ detail: "Tour không tồn tại." }, 404);
      const existing = await db.prepare("SELECT id FROM favorites WHERE user_id = ? AND tour_id = ?").bind(auth.user.id, tour_id).first();
      if (!existing) {
        await db.prepare("INSERT INTO favorites (id, user_id, tour_id, created_at) VALUES (?, ?, ?, ?)")
          .bind(crypto.randomUUID(), auth.user.id, tour_id, new Date().toISOString()).run();
      }
      return jsonResponse({ status: "ok", tour_id });
    }
    if (method === "DELETE") {
      await db.prepare("DELETE FROM favorites WHERE user_id = ? AND tour_id = ?").bind(auth.user.id, tour_id).run();
      return jsonResponse({ status: "ok", tour_id });
    }
  }

  // 4. Public Tours, Categories, Articles, Reviews
  if (subPath === "/tours" && method === "GET") {
    const search = url.searchParams.get("search") || "";
    const q = url.searchParams.get("q") || "";
    const destination = url.searchParams.get("destination") || "";
    const region = url.searchParams.get("region") || "";
    const flash_sale = url.searchParams.get("flash_sale");
    const min_price = url.searchParams.get("min_price");
    const max_price = url.searchParams.get("max_price");
    const include_expired = url.searchParams.get("include_expired");

    let sql = "SELECT * FROM tours WHERE active = 1";
    const params = [];
    if (region && region !== "all" && !destination) { sql += " AND region = ?"; params.push(region); }
    if (flash_sale !== null) { sql += " AND flash_sale = ?"; params.push(flash_sale === "true" || flash_sale === "1" ? 1 : 0); }
    if (min_price && !isNaN(Number(min_price))) { sql += " AND price >= ?"; params.push(Number(min_price)); }
    if (max_price && !isNaN(Number(max_price))) { sql += " AND price <= ?"; params.push(Number(max_price)); }
    sql += " ORDER BY updated_at DESC, id ASC";

    const rowsRes = await db.prepare(sql).bind(...params).all();
    let tours = rowsRes.results || [];
    const term = (destination || search || q).trim();
    if (term) {
      const norm = s => String(s || "").toLowerCase().replace(/[đĐ]/g, "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      const nt = norm(term);
      tours = tours.filter(t => norm([t.title, t.description, t.departure, t.itinerary_json].join(" ")).includes(nt));
    }
    const dtoList = await Promise.all(tours.map(t => publicTour(db, t)));
    const filtered = include_expired === "true" ? dtoList : dtoList.filter(t => !t.isExpired);
    return jsonResponse(filtered);
  }

  const tourSchedMatch = subPath.match(/^\/tours\/([^/]+)\/schedules$/);
  if (tourSchedMatch && method === "GET") {
    const tid = decodeURIComponent(tourSchedMatch[1]);
    const res = await db.prepare("SELECT * FROM schedules WHERE tour_id = ? AND active = 1 AND departure_at > datetime('now') ORDER BY departure_at ASC").bind(tid).all();
    return jsonResponse((res.results || []).map(publicSchedule));
  }

  const tourItinMatch = subPath.match(/^\/tours\/([^/]+)\/itinerary$/);
  if (tourItinMatch && method === "GET") {
    const tid = decodeURIComponent(tourItinMatch[1]);
    const res = await db.prepare("SELECT day_number, sequence, category, title, description, location, start_time FROM itinerary_items WHERE tour_id = ? ORDER BY day_number, sequence").bind(tid).all();
    const items = res.results || [];
    if (items.length > 0) {
      return jsonResponse(items.map(item => ({
        dayNumber: Number(item.day_number),
        sequence: Number(item.sequence),
        category: item.category,
        title: item.title,
        description: item.description,
        location: item.location,
        startTime: item.start_time
      })));
    }
    return jsonResponse([]);
  }

  const tourRevMatch = subPath.match(/^\/tours\/([^/]+)\/reviews$/);
  if (tourRevMatch) {
    const tid = decodeURIComponent(tourRevMatch[1]);
    if (method === "GET") {
      const res = await db.prepare("SELECT * FROM reviews WHERE tour_id = ? ORDER BY id DESC").bind(tid).all();
      return jsonResponse(res.results || []);
    }
    if (method === "POST") {
      const auth = await requireAuth(db, env, request);
      if (auth.error) return auth.error;
      const body = await parseBody(request);
      await db.prepare("INSERT INTO reviews (tour_id, booking_id, user_id, author_name, rating, content, image) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(tid, body.booking_id || null, auth.user.id, auth.user.full_name, Number(body.rating) || 5, body.comment || body.content || "Chuyến đi tuyệt vời!", body.image || "").run();
      return jsonResponse({ success: true }, 201);
    }
  }

  const tourDetailMatch = subPath.match(/^\/tours\/([^/]+)$/);
  if (tourDetailMatch && method === "GET") {
    const tid = decodeURIComponent(tourDetailMatch[1]);
    const tour = await db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").bind(tid).first();
    if (!tour) return jsonResponse({ detail: "Không tìm thấy thông tin tour." }, 404);
    return jsonResponse(await publicTour(db, tour));
  }

  if (subPath === "/categories" && method === "GET") {
    const res = await db.prepare("SELECT * FROM categories ORDER BY id ASC").all();
    return jsonResponse(res.results || []);
  }

  if (subPath === "/articles" && method === "GET") {
    const res = await db.prepare("SELECT * FROM articles WHERE active = 1 ORDER BY id DESC").all();
    return jsonResponse(res.results || []);
  }

  if (subPath === "/reviews") {
    if (method === "GET") {
      const tid = url.searchParams.get("tour_id") || url.searchParams.get("tourId");
      const res = tid
        ? await db.prepare("SELECT * FROM reviews WHERE tour_id = ? ORDER BY id DESC").bind(tid).all()
        : await db.prepare("SELECT * FROM reviews ORDER BY id DESC LIMIT 50").all();
      return jsonResponse(res.results || []);
    }
    if (method === "POST") {
      const auth = await requireAuth(db, env, request);
      if (auth.error) return auth.error;
      const body = await parseBody(request);
      await db.prepare("INSERT INTO reviews (tour_id, booking_id, user_id, author_name, rating, content, image) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(body.tour_id || body.tourId || "", body.booking_id || null, auth.user.id, auth.user.full_name, Number(body.rating) || 5, body.comment || body.content || "Chuyến đi tuyệt vời!", body.image || "").run();
      return jsonResponse({ success: true }, 201);
    }
  }

  // 5. Public Vouchers
  if (subPath === "/vouchers" && method === "GET") {
    const tourId = (url.searchParams.get("tour_id") || url.searchParams.get("tourId") || "").trim();
    const tour = tourId ? await db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").bind(tourId).first() : null;
    const res = await db.prepare("SELECT * FROM vouchers WHERE active = 1 ORDER BY created_at DESC").all();
    const now = Date.now();
    const visible = (res.results || []).filter(v => {
      const sMs = Date.parse(v.start_at);
      const eMs = parseEndTimestamp(v.end_at);
      if (!isNaN(sMs) && now < sMs) return false;
      if (!isNaN(eMs) && now > eMs) return false;
      const lim = Number(v.usage_limit || 0);
      if (lim > 0 && Number(v.used_count || 0) >= lim) return false;
      if (tour) {
        if (v.scope_type === "region") return safeJsonStringArray(v.scope_regions_json).includes(tour.region);
        if (v.scope_type === "tours") return safeJsonStringArray(v.scope_tour_ids_json).map(x => x.toUpperCase()).includes(String(tour.id).toUpperCase());
      }
      return true;
    }).map(v => publicVoucher(v));
    return jsonResponse(visible);
  }

  if (subPath === "/vouchers/validate" && method === "POST") {
    const body = await parseBody(request);
    const code = body.code || body.voucher_code || body.voucherCode || "";
    const tourId = body.tour_id || body.tourId || "";
    const scheduleId = body.schedule_id || body.scheduleId || "";
    const adults = Math.max(1, parseInt(body.adults || 1, 10) || 1);
    const children = Math.max(0, parseInt(body.children || 0, 10) || 0);
    const infants = Math.max(0, parseInt(body.infants || 0, 10) || 0);
    const customerEmail = String(body.customer_email || body.customerEmail || "").trim();
    const customerPhone = String(body.customer_phone || body.customerPhone || "").trim();

    let tour = tourId ? await db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").bind(tourId).first() : null;
    if (!tour && scheduleId) {
      const sched = await db.prepare("SELECT * FROM schedules WHERE id = ? AND active = 1").bind(scheduleId).first();
      if (sched) tour = await db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").bind(sched.tour_id).first();
    }
    if (!tour) return jsonResponse({ valid: false, errorCode: "TOUR_NOT_FOUND", detail: "Không tìm thấy tour để kiểm tra mã ưu đãi." }, 404);

    const subtotal = calculateTotals(tour.price, adults, children, infants);
    const sessionUser = await getSessionUser(db, env, request);
    const result = await validateVoucherForOrder(db, {
      code, tour, subtotal, sessionUser, resolvedUserId: sessionUser?.id || null, customerEmail, customerPhone
    });
    if (!result.ok) {
      return jsonResponse({ valid: false, errorCode: result.errorCode, detail: result.detail, subtotalPrice: subtotal, discountAmount: 0, totalPrice: subtotal }, result.status || 422);
    }
    return jsonResponse({
      valid: true,
      voucher: result.voucher,
      subtotalPrice: result.subtotalPrice,
      discountAmount: result.discountAmount,
      totalPrice: result.finalTotal,
      message: `Áp dụng thành công mã ${result.voucher.code}: Giảm ${formatVndServer(result.discountAmount)}`
    });
  }

  // 6. Bookings Flow
  if (subPath === "/bookings/quote" && method === "POST") {
    const body = await parseBody(request);
    const schedule_id = body.schedule_id || body.scheduleId;
    const adults = Number(body.adults || 0);
    const children = Number(body.children || 0);
    const infants = Number(body.infants || 0);
    const voucherCode = String(body.voucher_code || body.voucherCode || "").trim();

    if (!schedule_id || !Number.isInteger(adults) || adults < 1 || children < 0 || infants < 0) {
      return jsonResponse({ detail: "Thông tin tính giá không hợp lệ." }, 422);
    }
    let sched = await db.prepare("SELECT * FROM schedules WHERE id = ? AND active = 1").bind(schedule_id).first();
    if (!sched && (body.tour_id || body.tourId)) {
      sched = await db.prepare("SELECT * FROM schedules WHERE tour_id = ? AND active = 1 ORDER BY departure_at ASC").bind(body.tour_id || body.tourId).first();
    }
    if (!sched) return jsonResponse({ detail: "Lịch khởi hành không tồn tại." }, 404);
    const tour = await db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").bind(sched.tour_id).first();
    if (!tour) return jsonResponse({ detail: "Tour không tồn tại." }, 404);

    const totalSeats = adults + children + infants;
    const avail = Math.max(0, sched.total_seats - (sched.reserved_seats || 0));
    if (totalSeats > avail || avail <= 0) {
      return jsonResponse({ detail: `Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${avail} chỗ trống.`, availableSeats: avail }, 409);
    }
    const rawSubtotal = calculateTotals(tour.price, adults, children, infants);
    let discountAmount = 0;
    let voucherDto = null;
    if (voucherCode) {
      const sessionUser = await getSessionUser(db, env, request);
      const vRes = await validateVoucherForOrder(db, {
        code: voucherCode, tour, subtotal: rawSubtotal, sessionUser, resolvedUserId: sessionUser?.id || null,
        customerEmail: String(body.customer_email || body.customerEmail || "").trim(),
        customerPhone: String(body.customer_phone || body.customerPhone || "").trim()
      });
      if (!vRes.ok) return jsonResponse({ detail: vRes.detail, errorCode: vRes.errorCode }, vRes.status || 422);
      discountAmount = vRes.discountAmount;
      voucherDto = vRes.voucher;
    }
    const subtotal = Math.max(0, rawSubtotal - discountAmount);
    const vatAmount = Math.round(subtotal * 0.10);
    return jsonResponse({
      scheduleId: sched.id, tourId: tour.id, seats: totalSeats, availableSeats: avail, unitPrice: tour.price,
      subtotalPrice: rawSubtotal, subtotal, discountAmount, vatRate: 10, vatAmount, totalPrice: subtotal + vatAmount,
      voucher: voucherDto, currency: "VND", pricingRules: { childPercent: 75, infantPercent: 10, vatPercent: 10 },
      addonsSupported: false, vouchersSupported: true
    });
  }

  if (subPath === "/bookings" && method === "GET") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const res = await db.prepare("SELECT * FROM bookings WHERE user_id = ? ORDER BY created_at DESC").bind(auth.user.id).all();
    return jsonResponse(await Promise.all((res.results || []).map(b => bookingDict(db, b))));
  }

  if (subPath === "/bookings" && method === "POST") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const b = await parseBody(request);
    const schedule_id = b.schedule_id || b.scheduleId;
    const adults = Number(b.adults ?? 1);
    const children = Number(b.children ?? 0);
    const infants = Number(b.infants ?? 0);
    const customer_name = String(b.customer_name || b.customerName || auth.user.full_name || "Khách Hàng").trim();
    const customer_phone = String(b.customer_phone || b.customerPhone || auth.user.phone || "0900000000").trim();
    const customer_email = String(b.customer_email || b.customerEmail || auth.user.email || "").trim();
    const note = String(b.note || b.specialRequests || "").trim();
    const voucherCode = String(b.voucher_code || b.voucherCode || "").trim().toUpperCase();

    if (!Number.isInteger(adults) || adults < 1 || !Number.isInteger(children) || children < 0 || !Number.isInteger(infants) || infants < 0) {
      return jsonResponse({ detail: "Số lượng hành khách không hợp lệ." }, 422);
    }
    const idemKey = request.headers.get("idempotency-key") || crypto.randomUUID();
    if (idemKey.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(idemKey)) {
      return jsonResponse({ detail: "Idempotency-Key không hợp lệ." }, 422);
    }
    const payloadFingerprint = await tokenHash(JSON.stringify({
      schedule_id: schedule_id || "",
      adults,
      children,
      infants,
      customer_name,
      customer_phone,
      customer_email,
      note,
      voucherCode
    }));
    const existing = await db.prepare("SELECT * FROM bookings WHERE user_id = ? AND idempotency_key = ?").bind(auth.user.id, idemKey).first();
    if (existing) {
      if (existing.payload_fingerprint !== payloadFingerprint) {
        return jsonResponse({ detail: "Idempotency-Key đã được dùng cho nội dung đơn khác." }, 409);
      }
      return jsonResponse(await bookingDict(db, existing), 200);
    }

    let sched = schedule_id ? await db.prepare("SELECT * FROM schedules WHERE id = ? AND active = 1").bind(schedule_id).first() : null;
    if (!sched && (b.tour_id || b.tourId)) {
      sched = await db.prepare("SELECT * FROM schedules WHERE tour_id = ? AND active = 1 ORDER BY departure_at ASC").bind(b.tour_id || b.tourId).first();
    }
    if (!sched) return jsonResponse({ detail: "Lịch khởi hành không tồn tại hoặc chưa mở bán." }, 404);
    const tour = await db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").bind(sched.tour_id).first();
    if (!tour) return jsonResponse({ detail: "Tour không tồn tại." }, 404);

    const totalSeats = adults + children + infants;
    if (!Number.isSafeInteger(totalSeats) || totalSeats > 100) {
      return jsonResponse({ detail: "Tổng số hành khách không hợp lệ." }, 422);
    }
    const avail = Math.max(0, sched.total_seats - (sched.reserved_seats || 0));
    if (totalSeats > avail || avail <= 0) {
      return jsonResponse({ detail: `Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${avail} chỗ trống.` }, 409);
    }

    const subtotalPrice = calculateTotals(tour.price, adults, children, infants);
    let discountAmount = 0;
    let appliedVoucher = null;
    if (voucherCode) {
      const vRes = await validateVoucherForOrder(db, {
        code: voucherCode, tour, subtotal: subtotalPrice, sessionUser: auth.user, resolvedUserId: auth.user.id,
        customerEmail: customer_email, customerPhone: customer_phone
      });
      if (!vRes.ok) return jsonResponse({ detail: vRes.detail, errorCode: vRes.errorCode }, vRes.status || 422);
      discountAmount = vRes.discountAmount;
      appliedVoucher = vRes.voucherRow;
    }

    const subtotalAfterDiscount = Math.max(0, subtotalPrice - discountAmount);
    const totalPrice = subtotalAfterDiscount + Math.round(subtotalAfterDiscount * 0.10);
    const bookingId = crypto.randomUUID();
    const randomSuffix = 10 + (crypto.getRandomValues(new Uint8Array(1))[0] % 90);
    const ref = "BK" + Date.now().toString().slice(-8) + randomSuffix;
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const bookingInsert = db.prepare(`
      INSERT INTO bookings (
        id, reference, user_id, schedule_id, idempotency_key, payload_fingerprint, tour_title,
        customer_name, customer_phone, customer_email, note,
        adults, children, infants, seats_held, unit_price,
        subtotal_price, discount_amount, voucher_code, voucher_name, total_price,
        status, expires_at, created_at, updated_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        'PENDING_PAYMENT', ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM schedules
        WHERE id = ? AND active = 1 AND departure_at > ?
          AND reserved_seats + ? <= total_seats
      )
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM vouchers
        WHERE id = ? AND active = 1
          AND (usage_limit = 0 OR used_count < usage_limit)
      ))
    `).bind(
      bookingId, ref, auth.user.id, sched.id, idemKey, payloadFingerprint, tour.title,
      customer_name, customer_phone, customer_email, note,
      adults, children, infants, totalSeats, tour.price,
      subtotalPrice, discountAmount, appliedVoucher ? appliedVoucher.code : null,
      appliedVoucher ? appliedVoucher.name : null, totalPrice,
      expiresAt, now, now, sched.id, now, totalSeats,
      appliedVoucher ? appliedVoucher.id : null, appliedVoucher ? appliedVoucher.id : null
    );
    const batch = [
      bookingInsert,
      db.prepare(`
        UPDATE schedules SET reserved_seats = reserved_seats + ?
        WHERE id = ? AND EXISTS (SELECT 1 FROM bookings WHERE id = ?)
      `).bind(totalSeats, sched.id, bookingId)
    ];
    if (appliedVoucher) {
      batch.push(
        db.prepare(`
          UPDATE vouchers SET used_count = used_count + 1, updated_at = ?
          WHERE id = ? AND EXISTS (SELECT 1 FROM bookings WHERE id = ?)
        `).bind(now, appliedVoucher.id, bookingId),
        db.prepare(`
          INSERT INTO voucher_redemptions (
            id, voucher_id, voucher_code, booking_id, user_id, customer_email,
            customer_phone, discount_amount, status, created_at
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?
          WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ?)
        `).bind(
          crypto.randomUUID(), appliedVoucher.id, appliedVoucher.code, bookingId, auth.user.id,
          customer_email, customer_phone, discountAmount, now, bookingId
        )
      );
    }
    const batchResults = await db.batch(batch);
    if (Number(batchResults[0]?.meta?.changes || 0) !== 1) {
      const currentBooking = await db.prepare("SELECT * FROM bookings WHERE user_id = ? AND idempotency_key = ?")
        .bind(auth.user.id, idemKey).first();
      if (currentBooking) {
        if (currentBooking.payload_fingerprint !== payloadFingerprint) {
          return jsonResponse({ detail: "Idempotency-Key đã được dùng cho nội dung đơn khác." }, 409);
        }
        return jsonResponse(await bookingDict(db, currentBooking), 200);
      }
      const currentSchedule = await db.prepare("SELECT total_seats, reserved_seats FROM schedules WHERE id = ?")
        .bind(sched.id).first();
      const availableSeats = Math.max(0, Number(currentSchedule?.total_seats || 0) - Number(currentSchedule?.reserved_seats || 0));
      return jsonResponse({ detail: `Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${availableSeats} chỗ trống.`, availableSeats }, 409);
    }

    const saved = await db.prepare("SELECT * FROM bookings WHERE id = ?").bind(bookingId).first();
    await audit(db, auth.user.id, "BOOKING_CREATED", bookingId, { reference: ref, total: totalPrice });
    return jsonResponse({ ...(await bookingDict(db, saved)), customerEmail: saved.customer_email }, 201);
  }

  const bookingPayMatch = subPath.match(/^\/bookings\/([^/]+)\/pay$/);
  if (bookingPayMatch && method === "POST") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const body = await parseBody(request);
    const ref = String(body.reference || body.payment_evidence || body.paymentEvidence || "").trim();
    const param = decodeURIComponent(bookingPayMatch[1]);
    const b = await db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").bind(param, param).first();
    if (!b) return jsonResponse({ detail: "Đơn đặt không tồn tại." }, 404);
    if (auth.user.role !== "ADMIN" && b.user_id !== auth.user.id) {
      return jsonResponse({ detail: "Bạn không có quyền cập nhật đơn đặt tour này." }, 403);
    }
    if (ref.length < 8 || ref.length > 180) {
      return jsonResponse({ detail: "Mã đối soát phải có từ 8 đến 180 ký tự." }, 422);
    }
    if (b.status !== "PENDING_PAYMENT" || Date.parse(b.expires_at) <= Date.now()) {
      return jsonResponse({ detail: "Đơn không còn trong thời hạn chờ thanh toán." }, 409);
    }
    const now = new Date().toISOString();
    await db.prepare(`
      UPDATE bookings SET payment_evidence = ?, updated_at = ?
      WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at > ?
    `).bind(ref, now, b.id, now).run();
    const updated = await db.prepare("SELECT * FROM bookings WHERE id = ?").bind(b.id).first();
    return jsonResponse(await bookingDict(db, updated), 202);
  }

  const bookingCancelMatch = subPath.match(/^\/bookings\/([^/]+)\/cancel$/);
  if (bookingCancelMatch && method === "POST") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const body = await parseBody(request);
    const param = decodeURIComponent(bookingCancelMatch[1]);
    const b = await db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").bind(param, param).first();
    if (!b) return jsonResponse({ detail: "Đơn không tồn tại." }, 404);
    if (auth.user.role !== "ADMIN" && b.user_id && b.user_id !== auth.user.id) {
      return jsonResponse({ detail: "Bạn không có quyền hủy đơn đặt tour này." }, 403);
    }
    if (!["PENDING_PAYMENT", "PAID", "CONFIRMED"].includes(b.status)) {
      return jsonResponse({ detail: "Đơn này không thể hủy ở trạng thái hiện tại." }, 409);
    }
    const isPaid = b.status === "PAID" || b.status === "CONFIRMED";
    const newStatus = isPaid ? "REFUND_PENDING" : "CANCELLED";
    const now = new Date().toISOString();
    const refundBank = body.refundBank && typeof body.refundBank === "object" ? body.refundBank : body;
    const refundReference = isPaid
      ? "RF" + Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase()
      : null;
    const updatedResult = await db.prepare(`
      UPDATE bookings SET
        status = ?, cancellation_reason = ?, refund_bank_bin = ?, refund_bank_name = ?,
        refund_account_number = ?, refund_account_name = ?, refund_reference = ?, updated_at = ?
      WHERE id = ? AND status = ? AND seats_released = 0
    `).bind(
      newStatus,
      String(body.reason || "Khách hủy đơn").trim().slice(0, 300),
      refundBank.bank_bin || refundBank.bankBin || null,
      refundBank.bank_name || refundBank.bankName || null,
      refundBank.bank_account_number || refundBank.bankAccountNumber || refundBank.accountNumber || null,
      refundBank.bank_account_name || refundBank.bankAccountName || refundBank.accountName || null,
      refundReference, now, b.id, b.status
    ).run();
    if (Number(updatedResult?.meta?.changes || 0) !== 1) {
      return jsonResponse({ detail: "Đơn đã được cập nhật bởi yêu cầu khác." }, 409);
    }
    const updated = await db.prepare("SELECT * FROM bookings WHERE id = ?").bind(b.id).first();
    await releaseBookingInventory(db, updated);
    const released = await db.prepare("SELECT * FROM bookings WHERE id = ?").bind(b.id).first();
    await audit(db, auth.user.id, isPaid ? "REFUND_REQUESTED" : "BOOKING_CANCELLED", b.id, { reference: b.reference });
    return jsonResponse({ success: true, ...(await bookingDict(db, released)), status: newStatus, refundPending: isPaid });
  }

  const bookingDetailMatch = subPath.match(/^\/bookings\/([^/]+)$/);
  if (bookingDetailMatch && method === "GET") {
    const auth = await requireAuth(db, env, request);
    if (auth.error) return auth.error;
    const param = decodeURIComponent(bookingDetailMatch[1]);
    const b = await db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").bind(param, param).first();
    if (!b) return jsonResponse({ detail: "Không tìm thấy đơn đặt tour." }, 404);
    if (auth.user.role !== "ADMIN" && b.user_id !== auth.user.id) {
      return jsonResponse({ detail: "Bạn không có quyền xem đơn đặt tour này." }, 403);
    }
    return jsonResponse(await bookingDict(db, b));
  }

  // 7. SePay Webhook
  if (subPath === "/webhooks/sepay" || subPath === "/sepay") {
    if (method === "GET") {
      return jsonResponse({ status: "ready", service: "SePay webhook" });
    }
    if (method === "POST") {
      const authResult = await validateSepayWebhook(request, env);
      if (!authResult.ok) return jsonResponse({ success: false, detail: authResult.detail }, authResult.status);
      const expectedAccount = String(env.SEPAY_ACCOUNT_NUMBER || "").trim();
      if (!expectedAccount) {
        return jsonResponse({ success: false, detail: "SePay webhook chưa được cấu hình tài khoản nhận tiền." }, 503);
      }

      const b = await parseBody(request);
      const transferType = String(b.transferType || "in").toLowerCase();
      const content = String(b.content || b.description || b.code || "").trim();
      const transactionId = String(b.id || b.transaction_id || b.referenceCode || "").trim();
      const gateway = String(b.gateway || "bank").trim().slice(0, 80);
      const amount = Number(b.transferAmount ?? b.amount);
      if (String(b.accountNumber || "").trim() !== expectedAccount) {
        return jsonResponse({ success: false, message: "Giao dịch không khớp tài khoản nhận tiền đã cấu hình." }, 200);
      }
      if (!transactionId || transactionId.length > 120 || !Number.isSafeInteger(amount) || amount <= 0) {
        return jsonResponse({ success: false, detail: "Webhook thiếu mã giao dịch hoặc số tiền hợp lệ." }, 422);
      }

      const knownTransaction = await db.prepare("SELECT * FROM payment_transactions WHERE transaction_id = ?")
        .bind(transactionId).first();
      if (knownTransaction) {
        if (knownTransaction.transfer_type === transferType && knownTransaction.amount === amount) {
          return jsonResponse({ success: true, message: "Giao dịch SePay này đã được xử lý.", bookingId: knownTransaction.booking_id });
        }
        return jsonResponse({ success: false, detail: "Mã giao dịch đã được ghi nhận với dữ liệu khác." }, 409);
      }

      const now = new Date().toISOString();
      if (transferType === "out") {
        const refundMatch = content.match(/\bREFUND\s+(RF[A-F0-9]{16})\b/i);
        if (!refundMatch) {
          return jsonResponse({ success: false, message: "Nội dung chuyển tiền ra không có mã hoàn hợp lệ." }, 200);
        }
        const booking = await db.prepare("SELECT * FROM bookings WHERE UPPER(refund_reference) = ?")
          .bind(refundMatch[1].toUpperCase()).first();
        if (!booking || booking.status !== "REFUND_PENDING") {
          return jsonResponse({ success: false, message: "Không tìm thấy yêu cầu hoàn tiền đang chờ xử lý." }, 200);
        }
        if (amount !== Number(booking.total_price)) {
          return jsonResponse({ success: false, message: "Số tiền hoàn không khớp đơn đang chờ xử lý." }, 200);
        }
        const results = await db.batch([
          db.prepare(`
            UPDATE bookings
            SET status = 'REFUNDED', refund_transaction_id = ?, refund_completed_at = ?, updated_at = ?
            WHERE id = ? AND status = 'REFUND_PENDING' AND refund_reference = ?
          `).bind(transactionId, now, now, booking.id, refundMatch[1].toUpperCase()),
          db.prepare(`
            INSERT INTO payment_transactions (transaction_id, booking_id, transfer_type, amount, gateway, content, created_at)
            SELECT ?, ?, 'out', ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ? AND status = 'REFUNDED' AND refund_transaction_id = ?)
          `).bind(transactionId, booking.id, amount, gateway, content, now, booking.id, transactionId)
        ]);
        if (Number(results[0]?.meta?.changes || 0) !== 1) {
          return jsonResponse({ success: false, message: "Đơn đã thay đổi trạng thái; không thể xác nhận hoàn tiền." }, 200);
        }
        await audit(db, "SEPAY_WEBHOOK", "BOOKING_REFUND_COMPLETED", booking.id, { transactionId, amount });
        return jsonResponse({ success: true, bookingId: booking.id, reference: booking.reference, refundTransactionId: transactionId });
      }
      if (transferType !== "in") {
        return jsonResponse({ success: false, detail: "Loại giao dịch SePay không hợp lệ." }, 422);
      }

      const refMatch = content.match(/\b(BK\d{6,14})\b/i);
      const targetRef = refMatch ? refMatch[1].toUpperCase() : null;
      if (!targetRef) return jsonResponse({ success: false, message: "Không tìm thấy mã đơn trong nội dung chuyển khoản." }, 200);
      const booking = await db.prepare("SELECT * FROM bookings WHERE UPPER(reference) = ?").bind(targetRef).first();
      if (!booking) return jsonResponse({ success: false, message: "Không tìm thấy đơn tương ứng." }, 200);
      if (amount !== Number(booking.total_price)) {
        return jsonResponse({ success: false, message: "Số tiền thanh toán không khớp tổng tiền đơn." }, 200);
      }
      if (booking.status !== "PENDING_PAYMENT" || Date.parse(booking.expires_at) <= Date.now()) {
        await audit(db, "SEPAY_WEBHOOK", "PAYMENT_RECEIVED_FOR_UNAVAILABLE_BOOKING", booking.id, {
          transactionId,
          amount,
          status: booking.status
        });
        return jsonResponse({ success: false, message: "Đơn đã hết hạn hoặc không còn chờ thanh toán; cần đối soát thủ công." }, 200);
      }

      const evidence = `SEPAY-${gateway}-${transactionId}`.slice(0, 180);
      const results = await db.batch([
        db.prepare(`
          UPDATE bookings
          SET status = 'PAID', payment_evidence = ?, payment_confirmed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at > ?
        `).bind(evidence, now, now, booking.id, now),
        db.prepare(`
          INSERT INTO payment_transactions (transaction_id, booking_id, transfer_type, amount, gateway, content, created_at)
          SELECT ?, ?, 'in', ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM bookings
            WHERE id = ? AND status = 'PAID' AND payment_evidence = ?
          )
        `).bind(transactionId, booking.id, amount, gateway, content, now, booking.id, evidence)
      ]);
      if (Number(results[0]?.meta?.changes || 0) !== 1) {
        const updated = await db.prepare("SELECT status, payment_evidence FROM bookings WHERE id = ?").bind(booking.id).first();
        if (updated?.status === "PAID" && updated.payment_evidence === evidence) {
          return jsonResponse({ success: true, message: "Giao dịch đã được xử lý.", bookingId: booking.id, reference: booking.reference });
        }
        return jsonResponse({ success: false, message: "Đơn đã thay đổi trạng thái; không thể tự động ghi nhận khoản thanh toán." }, 200);
      }
      await audit(db, "SEPAY_WEBHOOK", "PAYMENT_AUTO_CONFIRMED", booking.id, { transactionId, gateway, amount });
      return jsonResponse({ success: true, bookingId: booking.id, reference: booking.reference, paidAmount: amount });
    }
  }

  // 8. AI Assistant
  if (subPath === "/assistant/chat" && method === "POST") {
    const body = await parseBody(request);
    return await handleAssistantChat(db, env, request, body);
  }

  return null;
}
