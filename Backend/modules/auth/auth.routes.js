const express = require("express");
const crypto = require("node:crypto");
const { db } = require("../../database/sqlite");
const { sqlServerService, getSqlServerPool } = require("../../database/sqlserver");
const { hashPassword, verifyPassword, tokenHash } = require("../../utils/crypto");
const { userDict, audit } = require("../../utils/formatters");
const { getSessionUser, requireAuth, createSession } = require("../../middleware/auth");

async function findOrSyncUserFromSqlServer(ident) {
  const cleanIdent = String(ident || "").trim().toLowerCase();
  if (!cleanIdent) return null;
  let user = db.prepare(`
    SELECT * FROM users
    WHERE LOWER(email) = ? OR phone = ? OR LOWER(email) LIKE ?
  `).get(cleanIdent, ident, cleanIdent.includes("@") ? cleanIdent : cleanIdent + "@%");
  if (user) return user;

  if (sqlServerService && typeof sqlServerService.findUserByIdentifier === "function") {
    const ssUser = await sqlServerService.findUserByIdentifier(ident);
    if (ssUser && ssUser.Email) {
      const now = new Date().toISOString();
      const role = /admin|quan\s*tri/i.test(String(ssUser.VaiTro || "")) ? "ADMIN" : "CUSTOMER";
      const email = String(ssUser.Email).trim().toLowerCase();
      const phone = String(ssUser.SoDienThoai || "").trim() || ("09" + String(ssUser.MaNguoiDung || Date.now()).padStart(8, "0").slice(-8));
      db.prepare(`
        INSERT OR IGNORE INTO users (id, full_name, email, phone, password_hash, role, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        "SS-USR-" + ssUser.MaNguoiDung,
        String(ssUser.HoTen || "Khách Hàng").trim(),
        email,
        phone,
        String(ssUser.MatKhau || ""),
        role,
        ssUser.TrangThai === false || ssUser.TrangThai === 0 ? 0 : 1,
        ssUser.NgayTao ? new Date(ssUser.NgayTao).toISOString() : now,
        now
      );
      user = db.prepare("SELECT * FROM users WHERE LOWER(email) = ? OR phone = ?").get(email, phone);
    }
  }
  return user;
}

function createAuthRouter() {
  const router = express.Router();

  router.post("/api/v1/auth/register", (req, res) => {
    const { full_name, email, phone, password } = req.body || {};
    if (!full_name || full_name.trim().length < 2) {
      return res.status(422).json({ detail: "Họ tên phải có ít nhất 2 ký tự." });
    }
    if (!email || !email.includes("@")) {
      return res.status(422).json({ detail: "Email không hợp lệ." });
    }
    if (!phone || !/^0[35789]\d{8}$/.test(phone)) {
      return res.status(422).json({ detail: "Số điện thoại Việt Nam không hợp lệ." });
    }
    if (!password || password.length < 6) {
      return res.status(422).json({ detail: "Mật khẩu tối thiểu 6 ký tự." });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    const existing = db.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR phone = ?").get(cleanEmail, cleanPhone);
    if (existing) {
      if (existing.role === "CUSTOMER") {
        const newHash = hashPassword(password);
        db.prepare(`
          UPDATE users SET full_name = ?, password_hash = ?, active = 1, updated_at = ? WHERE id = ?
        `).run(full_name.trim(), newHash, new Date().toISOString(), existing.id);
        const updatedUser = db.prepare("SELECT * FROM users WHERE id = ?").get(existing.id);
        createSession(res, updatedUser);
        audit(updatedUser.id, "USER_CLAIMED_OR_REGISTERED", updatedUser.id, { email: updatedUser.email });
        return res.status(200).json(userDict(updatedUser));
      }
      return res.status(409).json({ detail: "Email hoặc số điện thoại đã tồn tại trên hệ thống." });
    }

    const id = crypto.randomUUID();
    const pwdHash = hashPassword(password);
    db.prepare(`
      INSERT INTO users (id, full_name, email, phone, password_hash, role, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'CUSTOMER', 1, ?, ?)
    `).run(id, full_name.trim(), cleanEmail, cleanPhone, pwdHash, new Date().toISOString(), new Date().toISOString());

    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    createSession(res, user);
    audit(id, "USER_REGISTERED", id, { email: user.email });

    getSqlServerPool().then(pool => {
      if (pool && sqlServerService && typeof sqlServerService.syncUser === "function") {
        sqlServerService.syncUser({
          name: full_name.trim(),
          email: cleanEmail,
          phone: cleanPhone,
          passwordHash: pwdHash,
          address: "Việt Nam"
        }).catch(e => console.warn("[SQL SERVER] syncUser failed:", e.message));
      }
    }).catch(() => { });

    res.status(201).json(userDict(user));
  });

  router.post("/api/v1/auth/login", async (req, res) => {
    const { email, username, password } = req.body || {};
    const ident = String(email || username || "").trim();
    if (!ident || !password) {
      return res.status(422).json({ detail: "Vui lòng nhập tài khoản và mật khẩu." });
    }

    const user = await findOrSyncUserFromSqlServer(ident);
    if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ detail: "Thông tin đăng nhập không chính xác." });
    }

    const sess = createSession(res, user);
    audit(user.id, "USER_LOGIN", user.id);
    res.json({
      ...userDict(user),
      token: sess.rawSession,
      csrfToken: sess.rawCsrf,
      expiresAt: sess.expires.toISOString()
    });
  });

  router.post("/api/v1/auth/reset-password", async (req, res) => {
    const { account, newPassword, password } = req.body || {};
    const ident = String(account || "").trim();
    const pass = String(newPassword || password || "").trim();
    if (!ident || !pass) {
      return res.status(422).json({ detail: "Vui lòng nhập email/SĐT và mật khẩu mới." });
    }
    if (pass.length < 6) {
      return res.status(422).json({ detail: "Mật khẩu mới tối thiểu 6 ký tự." });
    }
    const user = await findOrSyncUserFromSqlServer(ident);
    if (!user) {
      return res.status(404).json({ detail: "Không tìm thấy tài khoản với email hoặc số điện thoại này." });
    }

    const newHash = hashPassword(pass);
    db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(newHash, new Date().toISOString(), user.id);
    getSqlServerPool().then(pool => {
      if (pool && sqlServerService && typeof sqlServerService.syncUser === "function") {
        sqlServerService.syncUser({
          name: user.full_name,
          email: user.email,
          phone: user.phone,
          passwordHash: newHash
        }).catch(e => console.warn("[SQL SERVER] syncUser reset-password failed:", e.message));
      }
    }).catch(() => { });

    audit(user.id, "PASSWORD_RESET", user.id, { email: user.email });
    const sess = createSession(res, user);
    res.json({
      success: true,
      message: "Đặt lại mật khẩu thành công!",
      user: userDict(user),
      token: sess.rawSession,
      csrfToken: sess.rawCsrf,
      expiresAt: sess.expires.toISOString()
    });
  });

  router.get("/api/v1/auth/me", requireAuth, (req, res) => {
    res.json(userDict(req.user));
  });

  router.get("/api/v1/auth/session", (req, res) => {
    const user = getSessionUser(req);
    if (user) {
      res.json({ authenticated: true, user: userDict(user) });
    } else {
      res.json({ authenticated: false, user: null });
    }
  });

  router.patch("/api/v1/auth/profile", requireAuth, (req, res) => {
    const { full_name, phone, avatar } = req.body || {};
    if (phone && !/^0[35789]\d{8}$/.test(phone)) {
      return res.status(422).json({ detail: "Số điện thoại không hợp lệ." });
    }
    if (phone) {
      const dup = db.prepare("SELECT id FROM users WHERE phone = ? AND id != ?").get(phone, req.user.id);
      if (dup) return res.status(409).json({ detail: "Số điện thoại đã được dùng." });
    }

    const newName = full_name ? full_name.trim() : req.user.full_name;
    const newPhone = phone ? phone.trim() : req.user.phone;
    const newAvatar = typeof avatar !== "undefined" ? avatar : (req.user.avatar || null);

    db.prepare(`
      UPDATE users SET full_name = ?, phone = ?, avatar = ?, updated_at = ? WHERE id = ?
    `).run(newName, newPhone, newAvatar, new Date().toISOString(), req.user.id);

    const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
    audit(req.user.id, "PROFILE_UPDATED", req.user.id);

    getSqlServerPool().then(pool => {
      if (pool && sqlServerService && typeof sqlServerService.syncUser === "function") {
        sqlServerService.syncUser({
          name: newName,
          email: updated.email,
          phone: newPhone
        }).catch(e => console.warn("[SQL SERVER] syncUser update failed:", e.message));
      }
    }).catch(() => { });

    res.json(userDict(updated));
  });

  router.post("/api/v1/auth/change-password", requireAuth, (req, res) => {
    const { old_password, new_password } = req.body || {};
    if (!old_password || !new_password || new_password.length < 6) {
      return res.status(422).json({ detail: "Mật khẩu mới tối thiểu 6 ký tự." });
    }
    if (!verifyPassword(old_password, req.user.password_hash)) {
      return res.status(401).json({ detail: "Mật khẩu cũ không chính xác." });
    }

    const newHash = hashPassword(new_password);
    db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
      .run(newHash, new Date().toISOString(), req.user.id);

    getSqlServerPool().then(pool => {
      if (pool && sqlServerService && typeof sqlServerService.syncUser === "function") {
        sqlServerService.syncUser({
          name: req.user.full_name,
          email: req.user.email,
          phone: req.user.phone,
          passwordHash: newHash
        }).catch(e => console.warn("[SQL SERVER] syncUser change-password failed:", e.message));
      }
    }).catch(() => { });

    audit(req.user.id, "PASSWORD_CHANGED", req.user.id);
    res.json({ status: "ok", message: "Đổi mật khẩu thành công." });
  });

  router.post("/api/v1/auth/logout", (req, res) => {
    const sessionToken = req.cookies.delta_session;
    if (sessionToken) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash(sessionToken));
    }
    res.clearCookie("delta_session", { path: "/" });
    res.clearCookie("delta_csrf", { path: "/" });
    res.json({ status: "ok" });
  });

  // Favorites
  router.get("/api/v1/favorites", requireAuth, (req, res) => {
    const rows = db.prepare("SELECT tour_id FROM favorites WHERE user_id = ? ORDER BY created_at DESC").all(req.user.id);
    res.json(rows.map(r => r.tour_id));
  });

  router.post("/api/v1/favorites/:tour_id", requireAuth, (req, res) => {
    const { tour_id } = req.params;
    const tour = db.prepare("SELECT id FROM tours WHERE id = ?").get(tour_id);
    if (!tour) return res.status(404).json({ detail: "Tour không tồn tại." });

    const existing = db.prepare("SELECT id FROM favorites WHERE user_id = ? AND tour_id = ?").get(req.user.id, tour_id);
    if (!existing) {
      db.prepare("INSERT INTO favorites (id, user_id, tour_id, created_at) VALUES (?, ?, ?, ?)")
        .run(crypto.randomUUID(), req.user.id, tour_id, new Date().toISOString());
    }
    res.json({ status: "ok", tour_id });
  });

  router.delete("/api/v1/favorites/:tour_id", requireAuth, (req, res) => {
    const { tour_id } = req.params;
    db.prepare("DELETE FROM favorites WHERE user_id = ? AND tour_id = ?").run(req.user.id, tour_id);
    res.json({ status: "ok", tour_id });
  });

  return router;
}

module.exports = { createAuthRouter, findOrSyncUserFromSqlServer };
