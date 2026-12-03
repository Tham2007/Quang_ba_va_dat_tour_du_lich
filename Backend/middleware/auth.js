const { db } = require("../database/sqlite");
const { tokenHash, randomToken, signSessionToken, verifySessionToken } = require("../utils/crypto");

function getSessionUser(req) {
  let sessionToken = req.cookies?.delta_session;
  if (!sessionToken && req.headers?.authorization) {
    sessionToken = req.headers.authorization.replace(/^Bearer\s+/i, "").trim();
  }
  if (!sessionToken && req.headers?.["x-session-token"]) {
    sessionToken = String(req.headers["x-session-token"]).trim();
  }
  if (!sessionToken) return null;

  try {
    const th = tokenHash(sessionToken);
    const row = db.prepare(`
      SELECT s.token_hash, s.csrf_hash, s.expires_at, u.*
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.active = 1
    `).get(th);
    if (row) return row;
  } catch (err) {
    console.warn("[AUTH] Lỗi tra cứu session DB:", err.message);
  }

  const payload = verifySessionToken(sessionToken);
  if (payload && payload.uid) {
    try {
      const user = db.prepare("SELECT * FROM users WHERE id = ? AND active = 1").get(payload.uid);
      if (user) {
        try {
          const rawCsrf = randomToken();
          const expDate = new Date(payload.exp || (Date.now() + 7 * 86400000));
          db.prepare(`
            INSERT OR REPLACE INTO sessions (token_hash, user_id, csrf_hash, expires_at, created_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(tokenHash(sessionToken), user.id, tokenHash(rawCsrf), expDate.toISOString(), new Date().toISOString());
        } catch (_) { }
        return user;
      }
    } catch (err) {
      console.warn("[AUTH] Lỗi nạp user từ signed token:", err.message);
    }
  }

  return null;
}

function requireAuth(req, res, next) {
  const sessionUser = getSessionUser(req);
  if (!sessionUser) {
    const reqUrl = (req.originalUrl || req.url || req.path || "").toLowerCase();
    const isAdmin = reqUrl.includes("/admin");
    const isBooking = reqUrl.includes("/bookings") || reqUrl.includes("/pay");

    let detail = "Vui lòng đăng nhập tài khoản để tiếp tục.";
    if (isAdmin) {
      detail = "Phiên làm việc quản trị đã hết hạn hoặc chưa đăng nhập. Vui lòng đăng nhập lại tài khoản Admin.";
    } else if (isBooking) {
      detail = "Bạn cần đăng nhập để đặt tour. Khách chưa đăng nhập chỉ có quyền xem thông tin tour.";
    }

    return res.status(401).json({ detail, unauthenticated: true, isAdminAuthFailed: isAdmin });
  }

  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const isBearer = Boolean(req.headers?.authorization?.startsWith("Bearer "));
    if (!isBearer) {
      const headerCsrf = req.headers["x-csrf-token"];
      const cookieCsrf = req.cookies?.delta_csrf;
      if (headerCsrf && cookieCsrf && (headerCsrf !== cookieCsrf || tokenHash(headerCsrf) !== sessionUser.csrf_hash)) {
        return res.status(403).json({ detail: "CSRF token không hợp lệ." });
      }
    }
  }
  req.user = sessionUser;
  next();
}

function requireAuthOrGuest(req, res, next) {
  return requireAuth(req, res, next);
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== "ADMIN" && req.user.role !== "OPERATIONS") {
      return res.status(403).json({ detail: "Chỉ quản trị viên hoặc điều hành viên được phép." });
    }
    next();
  });
}

function createSession(res, user) {
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  const rawCsrf = randomToken();
  const signedToken = signSessionToken({
    uid: user.id,
    role: user.role,
    email: user.email,
    exp: expires.getTime()
  });

  try {
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, csrf_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(tokenHash(signedToken), user.id, tokenHash(rawCsrf), expires.toISOString(), new Date().toISOString());
  } catch (err) {
    console.warn("[AUTH] Lỗi lưu session SQLite:", err.message);
  }

  res.cookie("delta_session", signedToken, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires
  });
  res.cookie("delta_csrf", rawCsrf, {
    httpOnly: false,
    sameSite: "lax",
    path: "/",
    expires
  });

  return { rawSession: signedToken, rawCsrf, expires };
}

module.exports = {
  getSessionUser,
  requireAuth,
  requireAuthOrGuest,
  requireAdmin,
  createSession
};
