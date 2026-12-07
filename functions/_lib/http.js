import { tokenHash, randomToken } from "./crypto.js";

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (Array.isArray(v)) {
      v.forEach(item => headers.append(k, item));
    } else {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export async function parseBody(request) {
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    return await request.json();
  }
  if (ct.includes("application/x-www-form-urlencoded")) {
    const fd = await request.formData();
    return Object.fromEntries(fd.entries());
  }
  const text = await request.text();
  return text ? JSON.parse(text) : {};
}

export function parseCookies(request) {
  const raw = request.headers.get("cookie") || "";
  const out = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export async function getSessionUser(db, env, request) {
  const cookies = parseCookies(request);
  let sessionToken = cookies.delta_session;
  const authHeader = request.headers.get("authorization");
  if (!sessionToken && authHeader) {
    sessionToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  }
  if (!sessionToken) {
    const xTok = request.headers.get("x-session-token");
    if (xTok) sessionToken = xTok.trim();
  }
  if (!sessionToken) return null;

  const sessionDigest = await tokenHash(sessionToken);
  return await db.prepare(`
    SELECT s.token_hash, s.csrf_hash, s.expires_at, u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND julianday(s.expires_at) > julianday('now') AND u.active = 1
  `).bind(sessionDigest).first();
}

export async function createSession(db, env, user, request) {
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  const rawSession = randomToken();
  const rawCsrf = randomToken();
  await db.prepare(`
    INSERT INTO sessions (token_hash, user_id, csrf_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).bind(await tokenHash(rawSession), user.id, await tokenHash(rawCsrf), expires.toISOString(), new Date().toISOString()).run();

  const isHttps = (request.url || "").startsWith("https://");
  const secFlag = isHttps ? "; Secure" : "";
  const expStr = expires.toUTCString();
  const setCookies = [
    `delta_session=${encodeURIComponent(rawSession)}; Path=/; Expires=${expStr}; HttpOnly; SameSite=Lax${secFlag}`,
    `delta_csrf=${encodeURIComponent(rawCsrf)}; Path=/; Expires=${expStr}; SameSite=Lax${secFlag}`
  ];
  return { rawSession, rawCsrf, expires, setCookies };
}

export function clearSessionCookies(request) {
  const isHttps = (request.url || "").startsWith("https://");
  const secFlag = isHttps ? "; Secure" : "";
  return [
    `delta_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secFlag}`,
    `delta_csrf=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secFlag}`
  ];
}

export async function requireAuth(db, env, request) {
  const sessionUser = await getSessionUser(db, env, request);
  if (!sessionUser) {
    const reqUrl = (request.url || "").toLowerCase();
    const isAdmin = reqUrl.includes("/admin");
    const isBooking = reqUrl.includes("/bookings") || reqUrl.includes("/pay");
    let detail = "Vui lòng đăng nhập tài khoản để tiếp tục.";
    if (isAdmin) detail = "Phiên làm việc quản trị đã hết hạn hoặc chưa đăng nhập. Vui lòng đăng nhập lại tài khoản Admin.";
    else if (isBooking) detail = "Bạn cần đăng nhập để đặt tour. Khách chưa đăng nhập chỉ có quyền xem thông tin tour.";
    return { error: jsonResponse({ detail, unauthenticated: true, isAdminAuthFailed: isAdmin }, 401) };
  }

  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const isBearer = Boolean(request.headers.get("authorization")?.startsWith("Bearer "));
    if (!isBearer) {
      const cookies = parseCookies(request);
      const headerCsrf = request.headers.get("x-csrf-token");
      const cookieCsrf = cookies.delta_csrf;
      if (!headerCsrf || !cookieCsrf || headerCsrf !== cookieCsrf ||
          await tokenHash(headerCsrf) !== sessionUser.csrf_hash) {
        return { error: jsonResponse({ detail: "CSRF token không hợp lệ." }, 403) };
      }
    }
  }
  return { user: sessionUser };
}

export async function requireAdmin(db, env, request) {
  const auth = await requireAuth(db, env, request);
  if (auth.error) return auth;
  if (auth.user.role !== "ADMIN") {
    return { error: jsonResponse({ detail: "Chỉ quản trị viên được phép." }, 403) };
  }
  return auth;
}
