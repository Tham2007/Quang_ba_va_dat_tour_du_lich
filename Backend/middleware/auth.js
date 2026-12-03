const { tokenHash, randomToken, signSessionToken, verifySessionToken } = require("../utils/crypto");
const { DELTA_AUTH_SECRET_IS_CONFIGURED } = require("../config/env");
const repository = require("../database/sqlserver_repository");

let sessionTableUnavailable = false;

function isMissingSessionTable(error) {
  const number = Number(error?.number || error?.originalError?.info?.number);
  const message = String(error?.message || error?.originalError?.message || "");
  return number === 208 && /\bAPI_PHIENDANGNHAP\b/i.test(message);
}

function markSessionTableUnavailable(error) {
  if (!sessionTableUnavailable) {
    console.warn(
      "[AUTH] dbo.API_PHIENDANGNHAP is unavailable; using signed 7-day sessions until restart.",
      error.message
    );
  }
  sessionTableUnavailable = true;
}

function requireConfiguredAuthSecret() {
  if (!DELTA_AUTH_SECRET_IS_CONFIGURED) {
    throw new Error(
      "Stateless sessions require DELTA_SESSION_SECRET or SESSION_SECRET with at least 32 characters."
    );
  }
}

async function getStatelessSessionUser(sessionToken) {
  requireConfiguredAuthSecret();
  const payload = verifySessionToken(sessionToken);
  if (
    !payload ||
    payload.uid == null ||
    typeof payload.exp !== "number" ||
    !/^[a-f0-9]{64}$/i.test(String(payload.csrfHash || ""))
  ) {
    return null;
  }

  const user = await repository.getUserById(payload.uid);
  if (!user?.active) return null;
  return {
    ...user,
    token_hash: tokenHash(sessionToken),
    csrf_hash: payload.csrfHash,
    expires_at: new Date(payload.exp)
  };
}

async function getSessionUser(req) {
  let sessionToken = req.cookies?.delta_session;
  if (!sessionToken && req.headers?.authorization) {
    sessionToken = req.headers.authorization.replace(/^Bearer\s+/i, "").trim();
  }
  if (!sessionToken && req.headers?.["x-session-token"]) {
    sessionToken = String(req.headers["x-session-token"]).trim();
  }
  if (!sessionToken) return null;

  if (sessionTableUnavailable) return getStatelessSessionUser(sessionToken);
  try {
    return await repository.getSessionUser(tokenHash(sessionToken));
  } catch (error) {
    if (!isMissingSessionTable(error)) throw error;
    markSessionTableUnavailable(error);
    return getStatelessSessionUser(sessionToken);
  }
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
  const csrfHash = tokenHash(rawCsrf);
  const signedToken = signSessionToken({
    uid: user.id,
    role: user.role,
    email: user.email,
    csrfHash,
    exp: expires.getTime()
  });

  if (sessionTableUnavailable) {
    requireConfiguredAuthSecret();
  } else {
    try {
      await repository.saveSession({
        tokenHash: tokenHash(signedToken),
        userId: user.id,
        csrfHash,
        expiresAt: expires
      });
    } catch (error) {
      if (!isMissingSessionTable(error)) throw error;
      markSessionTableUnavailable(error);
      requireConfiguredAuthSecret();
    }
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

async function deleteSession(sessionToken) {
  if (!sessionToken || sessionTableUnavailable) return;
  try {
    await repository.deleteSession(tokenHash(sessionToken));
  } catch (error) {
    if (!isMissingSessionTable(error)) throw error;
    markSessionTableUnavailable(error);
  }
}

module.exports = {
  getSessionUser,
  requireAuth,
  requireAuthOrGuest,
  requireAdmin,
  createSession,
  deleteSession
};
