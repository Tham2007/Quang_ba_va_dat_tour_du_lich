const express = require("express");
const repository = require("../../database/sqlserver_repository");
const { hashPassword, verifyPassword } = require("../../utils/crypto");
const { userDict, audit } = require("../../utils/formatters");
const { getSessionUser, requireAuth, createSession, deleteSession } = require("../../middleware/auth");

async function findOrSyncUserFromSqlServer(identifier) {
  return repository.findUserByIdentifier(identifier);
}

function createAuthRouter() {
  const router = express.Router();

  router.post("/api/v1/auth/register", async (req, res) => {
    const { full_name, email, phone, password } = req.body || {};
    const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (typeof full_name !== "string" || full_name.trim().length < 2) {
      return res.status(422).json({ detail: "Họ tên phải có ít nhất 2 ký tự." });
    }
    if (
      cleanEmail.length < 5 ||
      cleanEmail.length > 100 ||
      !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(cleanEmail)
    ) {
      return res.status(422).json({ detail: "Email không hợp lệ." });
    }
    if (typeof phone !== "string" || !/^0[35789]\d{8}$/.test(phone)) {
      return res.status(422).json({ detail: "Số điện thoại Việt Nam không hợp lệ." });
    }
    if (typeof password !== "string" || password.length < 12 || password.length > 128) {
      return res.status(422).json({ detail: "Mật khẩu phải có từ 12 đến 128 ký tự." });
    }

    const cleanPhone = phone.trim();
    const existing = await repository.findUserByIdentifier(cleanEmail)
      || await repository.getUserByPhone(cleanPhone);
    if (existing) {
      if (existing.role !== "CUSTOMER") {
        return res.status(409).json({ detail: "Email hoặc số điện thoại đã tồn tại trên hệ thống." });
      }
      const updatedUser = await repository.updateUser(existing.id, {
        fullName: full_name.trim(),
        phone: cleanPhone,
        passwordHash: hashPassword(password),
        active: true
      });
      await createSession(res, updatedUser);
      await audit(updatedUser.id, "USER_CLAIMED_OR_REGISTERED", updatedUser.id, { email: updatedUser.email });
      return res.status(200).json(userDict(updatedUser));
    }

    try {
      const user = await repository.createUser({
        fullName: full_name.trim(),
        email: cleanEmail,
        phone: cleanPhone,
        passwordHash: hashPassword(password)
      });
      await createSession(res, user);
      await audit(user.id, "USER_REGISTERED", user.id, { email: user.email });
      return res.status(201).json(userDict(user));
    } catch (error) {
      if (error.number === 2601 || error.number === 2627) {
        return res.status(409).json({ detail: "Email hoặc số điện thoại đã tồn tại trên hệ thống." });
      }
      throw error;
    }
  });

  router.post("/api/v1/auth/login", async (req, res) => {
    const { email, username, password } = req.body || {};
    const identifier = String(email || username || "").trim();
    if (!identifier || !password) {
      return res.status(422).json({ detail: "Vui lòng nhập tài khoản và mật khẩu." });
    }
    const user = await findOrSyncUserFromSqlServer(identifier);
    if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ detail: "Thông tin đăng nhập không chính xác." });
    }

    const session = await createSession(res, user);
    await audit(user.id, "USER_LOGIN", user.id);
    res.json({
      ...userDict(user),
      token: session.rawSession,
      csrfToken: session.rawCsrf,
      expiresAt: session.expires.toISOString()
    });
  });

  router.post("/api/v1/auth/reset-password", async (req, res) => {
    const { account, newPassword, password } = req.body || {};
    const identifier = String(account || "").trim();
    const nextPassword = String(newPassword || password || "").trim();
    if (!identifier || !nextPassword) {
      return res.status(422).json({ detail: "Vui lòng nhập email/SĐT và mật khẩu mới." });
    }
    if (nextPassword.length < 6) {
      return res.status(422).json({ detail: "Mật khẩu mới tối thiểu 6 ký tự." });
    }
    const user = await findOrSyncUserFromSqlServer(identifier);
    if (!user) return res.status(404).json({ detail: "Không tìm thấy tài khoản với email hoặc số điện thoại này." });

    const updated = await repository.updateUser(user.id, { passwordHash: hashPassword(nextPassword) });
    await audit(user.id, "PASSWORD_RESET", user.id, { email: user.email });
    const session = await createSession(res, updated);
    res.json({
      success: true,
      message: "Đặt lại mật khẩu thành công!",
      user: userDict(updated),
      token: session.rawSession,
      csrfToken: session.rawCsrf,
      expiresAt: session.expires.toISOString()
    });
  });

  router.get("/api/v1/auth/me", requireAuth, (req, res) => {
    res.json(userDict(req.user));
  });

  router.get("/api/v1/auth/session", async (req, res) => {
    const user = await getSessionUser(req);
    res.json(user
      ? { authenticated: true, user: userDict(user) }
      : { authenticated: false, user: null });
  });

  router.patch("/api/v1/auth/profile", requireAuth, async (req, res) => {
    const { full_name, phone } = req.body || {};
    if (phone && !/^0[35789]\d{8}$/.test(phone)) {
      return res.status(422).json({ detail: "Số điện thoại không hợp lệ." });
    }
    if (phone) {
      const duplicate = await repository.getUserByPhone(phone);
      if (duplicate && duplicate.id !== req.user.id) {
        return res.status(409).json({ detail: "Số điện thoại đã được dùng." });
      }
    }
    const updated = await repository.updateUser(req.user.id, {
      fullName: full_name ? full_name.trim() : undefined,
      phone: phone ? phone.trim() : undefined
    });
    await audit(req.user.id, "PROFILE_UPDATED", req.user.id);
    res.json(userDict(updated));
  });

  router.post("/api/v1/auth/change-password", requireAuth, async (req, res) => {
    const { old_password, new_password } = req.body || {};
    if (!old_password || !new_password || new_password.length < 6) {
      return res.status(422).json({ detail: "Mật khẩu mới tối thiểu 6 ký tự." });
    }
    if (!verifyPassword(old_password, req.user.password_hash)) {
      return res.status(401).json({ detail: "Mật khẩu cũ không chính xác." });
    }
    await repository.updateUser(req.user.id, { passwordHash: hashPassword(new_password) });
    await audit(req.user.id, "PASSWORD_CHANGED", req.user.id);
    res.json({ status: "ok", message: "Đổi mật khẩu thành công." });
  });

  router.post("/api/v1/auth/logout", async (req, res) => {
    const sessionToken = req.cookies?.delta_session;
    if (sessionToken) await deleteSession(sessionToken);
    res.clearCookie("delta_session", { path: "/" });
    res.clearCookie("delta_csrf", { path: "/" });
    res.json({ status: "ok" });
  });

  router.get("/api/v1/favorites", requireAuth, async (req, res) => {
    res.json(await repository.listFavorites(req.user.id));
  });

  router.post("/api/v1/favorites/:tour_id", requireAuth, async (req, res) => {
    const { tour_id } = req.params;
    const saved = await repository.setFavorite(req.user.id, tour_id, true);
    if (!saved) return res.status(404).json({ detail: "Tour không tồn tại." });
    res.json({ status: "ok", tour_id });
  });

  router.delete("/api/v1/favorites/:tour_id", requireAuth, async (req, res) => {
    await repository.setFavorite(req.user.id, req.params.tour_id, false);
    res.json({ status: "ok", tour_id: req.params.tour_id });
  });

  return router;
}

module.exports = { createAuthRouter, findOrSyncUserFromSqlServer };
