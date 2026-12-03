const { tokenHash, randomToken, signSessionToken } = require("../utils/crypto");
const repository = require("../database/sqlserver_repository");

async function getSessionUser(req) {
  let sessionToken = req.cookies?.delta_session;
  if (!sessionToken && req.headers?.authorization) {
    sessionToken = req.headers.authorization.replace(/^Bearer\s+/i, "").trim();
  }
  if (!sessionToken && req.headers?.["x-session-token"]) {
    sessionToken = String(req.headers["x-session-token"]).trim();
  }
  if (!sessionToken) return null;

  const session = await repository.getSessionUser(tokenHash(sessionToken));
  if (session) return session;
  return null;
}

async function requireAuth(req, res, next) {
  const sessionUser = await getSessionUser(req);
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

async function requireAuthOrGuest(req, res, next) {
  return requireAuth(req, res, next);
}

async function requireAdmin(req, res, next) {
  await requireAuth(req, res, () => {
    if (req.user.role !== "ADMIN" && req.user.role !== "OPERATIONS") {
      return res.status(403).json({ detail: "Chỉ quản trị viên hoặc điều hành viên được phép." });
    }
    next();
  });
}

async function createSession(res, user) {
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  const rawCsrf = randomToken();
  const signedToken = signSessionToken({
    uid: user.id,
    role: user.role,
    email: user.email,
    exp: expires.getTime()
  });

  await repository.saveSession({
    tokenHash: tokenHash(signedToken),
    userId: user.id,
    csrfHash: tokenHash(rawCsrf),
    expiresAt: expires
  });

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
