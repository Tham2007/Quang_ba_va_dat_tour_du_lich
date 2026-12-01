const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("node:crypto");
const { BACKEND_DIR, FRONTEND_DIR, SQL_SERVER_CONFIG } = require("../../config/env");
const { db } = require("../../database/sqlite");
const {
  sqlServerService,
  getRawPool,
  setSqlServerTestConnection,
  sqlServerUnavailableDetail,
  ensureSqlServerVoucherSchema,
  getSqlServerPool,
  syncSqlServerCatalogToLocalDb
} = require("../../database/sqlserver");
const { iso } = require("../../utils/crypto");
const {
  deleteOldTourUploads,
  saveBase64Image,
  tourImages,
  publicSchedule,
  tourDepartureStatus,
  safeJsonStringArray,
  buildDayItineraryFromItems,
  publicTour,
  adminTourDetails,
  bookingDict,
  audit
} = require("../../utils/formatters");
const { sendBookingEmailNotification } = require("../../utils/mailer");
const { requireAdmin } = require("../../middleware/auth");
const { releaseBookingVoucherRedemption, ssReleaseVoucherByExternalBooking } = require("../voucher/voucher.service");

function persistItinerarySnapshot(tourId, itineraryData) {
  if (tourId.startsWith("DL-NODE") || tourId.startsWith("DL-SYNC")) return;
  try {
    const itinPath = path.join(BACKEND_DIR, "database", "tours_itinerary.json");
    let currentMap = {};
    if (fs.existsSync(itinPath)) {
      currentMap = JSON.parse(fs.readFileSync(itinPath, "utf8"));
    }
    currentMap[tourId] = itineraryData;
    fs.writeFileSync(itinPath, JSON.stringify(currentMap, null, 2), "utf8");
  } catch (err) {
    console.warn("[ITINERARY] Không thể lưu tours_itinerary.json:", err.message);
  }
}

function createAdminRouter() {
  const router = express.Router();

  router.get("/api/v1/admin/sqlserver/status", requireAdmin, async (req, res) => {
    const rawPool = getRawPool();
    const isConn = Boolean(rawPool && rawPool.connected !== false);
    res.json({
      connected: isConn,
      server: SQL_SERVER_CONFIG.server,
      database: SQL_SERVER_CONFIG.database,
      user: SQL_SERVER_CONFIG.user,
      hasPassword: Boolean(SQL_SERVER_CONFIG.password),
      lastError: sqlServerService?.getLastError?.() || null,
      vouchersReady: isConn
    });
  });

  router.post("/api/v1/admin/sqlserver/reconnect", requireAdmin, async (req, res) => {
    try {
      const p = await sqlServerService.getPool(true);
      if (p) {
        setSqlServerTestConnection(p, false);
        await ensureSqlServerVoucherSchema(p);
        const syncRes = await sqlServerService.syncAllFromSqlServer(db);
        return res.json({
          success: true,
          message: `Đã kết nối thành công tới Microsoft SQL Server (${SQL_SERVER_CONFIG.server} / ${SQL_SERVER_CONFIG.database}) và đồng bộ ${syncRes?.count ?? 0} tour.`,
          server: SQL_SERVER_CONFIG.server,
          database: SQL_SERVER_CONFIG.database,
          tourCount: syncRes?.count ?? 0
        });
      }
      const err = sqlServerService?.getLastError?.() || "Không thể kết nối";
      return res.status(503).json({
        success: false,
        error: `Kết nối máy chủ SQL Server thất bại: ${err}`,
        detail: err,
        hasPassword: Boolean(SQL_SERVER_CONFIG.password)
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: `Lỗi kết nối máy chủ SQL Server: ${err.message}`
      });
    }
  });

  router.get(["/api/v1/admin/metrics", "/api/v1/admin/dashboard"], requireAdmin, (req, res) => {
    const usersCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
    const toursCount = db.prepare("SELECT COUNT(*) AS c FROM tours").get().c;
    const bookingsRows = db.prepare("SELECT status, COUNT(*) AS count FROM bookings GROUP BY status").all();
    const bookings = {};
    bookingsRows.forEach(r => { bookings[r.status] = r.count; });

    const allTours = db.prepare("SELECT id FROM tours").all();
    let expiredToursCount = 0;
    let soldOutToursCount = 0;
    for (const tour of allTours) {
      const st = tourDepartureStatus(tour.id);
      if (st.isExpired) expiredToursCount++;
      if (st.isSoldOut) soldOutToursCount++;
    }

    res.json({
      users: usersCount,
      tours: toursCount,
      bookings,
      expiredToursCount,
      soldOutToursCount,
      refundPendingCount: Number(bookings["REFUND_PENDING"] || 0)
    });
  });

  router.get("/api/v1/admin/audit", requireAdmin, (req, res) => {
    const logs = db.prepare("SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 100").all();
    res.json(logs.map(l => ({
      id: l.id,
      event: l.event_type,
      actorId: l.actor_id,
      subjectId: l.subject_id,
      details: JSON.parse(l.details || "{}"),
      at: iso(l.created_at)
    })));
  });

  router.get("/api/v1/admin/tours", requireAdmin, (req, res) => {
    const tours = db.prepare("SELECT * FROM tours ORDER BY active DESC, CAST(id AS INTEGER) ASC, id ASC").all();
    res.json(tours.map(t => ({ ...publicTour(t), active: Boolean(t.active) })));
  });

  router.post("/api/v1/admin/sync-sqlserver", requireAdmin, async (req, res) => {
    if (!process.env.THAM_SQLSERVER_CATALOG_API_URL) {
      return res.status(400).json({ detail: "Chưa cấu hình THAM_SQLSERVER_CATALOG_API_URL." });
    }
    const result = await syncSqlServerCatalogToLocalDb();
    res.json({ status: "ok", ...result });
  });

  router.get("/api/v1/admin/tours/:tour_id/details", requireAdmin, (req, res) => {
    const tour = db.prepare("SELECT * FROM tours WHERE id = ?").get(req.params.tour_id);
    if (!tour) return res.status(404).json({ detail: "Không tìm thấy tour." });
    res.json(adminTourDetails(tour));
  });

  router.put("/api/v1/admin/tours/:tour_id/details", requireAdmin, async (req, res) => {
    const { tour_id } = req.params;
    const tour = db.prepare("SELECT * FROM tours WHERE id = ?").get(tour_id);
    if (!tour) return res.status(404).json({ detail: "Không tìm thấy tour." });

    const { price, original_price, originalPrice, cost_items: costItems, itinerary } = req.body || {};
    const costCategories = new Set(["transport", "accommodation", "meal", "sightseeing", "activity", "guide", "insurance", "other"]);
    const itineraryCategories = new Set(["transport", "meal", "accommodation", "activity", "team_building", "note"]);

    if (!Number.isInteger(price) || price < 1 || price > 2_000_000_000) {
      return res.status(422).json({ detail: "Giá bán không hợp lệ." });
    }
    if (!Array.isArray(costItems) || costItems.length > 100) {
      return res.status(422).json({ detail: "Danh sách khoản chi không hợp lệ." });
    }
    if (!Array.isArray(itinerary) || itinerary.length > 500) {
      return res.status(422).json({ detail: "Danh sách lịch trình không hợp lệ." });
    }
    for (const item of costItems) {
      if (!item || !costCategories.has(item.category) ||
        typeof item.name !== "string" || item.name.trim().length < 2 || item.name.length > 150 ||
        typeof (item.notes || "") !== "string" || (item.notes || "").length > 2000 ||
        !Number.isInteger(item.amount_per_person) ||
        item.amount_per_person < 0 || item.amount_per_person > 2_000_000_000) {
        return res.status(422).json({ detail: "Thông tin khoản chi không hợp lệ." });
      }
    }
    const seenSlots = new Set();
    for (const item of itinerary) {
      const slot = item && `${item.day_number}:${item.sequence}`;
      if (!item || !Number.isInteger(item.day_number) || item.day_number < 1 || item.day_number > 365 ||
        !Number.isInteger(item.sequence) || item.sequence < 1 || item.sequence > 100 ||
        !itineraryCategories.has(item.category) ||
        typeof item.title !== "string" || item.title.trim().length < 2 || item.title.length > 180 ||
        typeof (item.description || "") !== "string" || (item.description || "").length > 4000 ||
        typeof (item.location || "") !== "string" || (item.location || "").length > 180 ||
        (item.start_time != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.start_time)) ||
        seenSlots.has(slot)) {
        return res.status(422).json({ detail: "Thông tin lịch trình không hợp lệ." });
      }
      seenSlots.add(slot);
    }
    const baseCost = costItems.reduce((sum, item) => sum + item.amount_per_person, 0);
    if (baseCost > 0 && price <= baseCost) {
      return res.status(422).json({ detail: "Giá bán phải cao hơn tổng giá gốc." });
    }

    const pool = await getSqlServerPool();
    if (pool && sqlServerService) {
      try {
        await sqlServerService.replaceTourDetails(tour_id, req.body, req.user?.id);
      } catch (ssErr) {
        console.error("[SQL SERVER ERROR] replaceTourDetails failed:", ssErr.message);
        return res.status(500).json({ detail: "Lỗi lưu vĩnh viễn vào Microsoft SQL Server: " + ssErr.message });
      }
    } else if (SQL_SERVER_CONFIG.password) {
      return res.status(503).json({ detail: sqlServerUnavailableDetail("lưu lịch trình và giá") });
    }

    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM tour_cost_items WHERE tour_id = ?").run(tour_id);
      db.prepare("DELETE FROM itinerary_items WHERE tour_id = ?").run(tour_id);

      const insertCost = db.prepare(`
        INSERT INTO tour_cost_items (id, tour_id, category, name, notes, amount_per_person)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const item of costItems) {
        insertCost.run(crypto.randomUUID(), tour_id, item.category, item.name.trim(), item.notes || "", item.amount_per_person);
      }

      const insertItinerary = db.prepare(`
        INSERT INTO itinerary_items (
          id, tour_id, day_number, sequence, category, title, description, location, start_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of itinerary) {
        insertItinerary.run(
          crypto.randomUUID(), tour_id, item.day_number, item.sequence, item.category,
          item.title.trim(), item.description || "", item.location || "", item.start_time || null
        );
      }

      const syncedItinerary = buildDayItineraryFromItems(tour_id);
      const rawOrigPrice = Number(original_price ?? originalPrice);
      if (Number.isFinite(rawOrigPrice) && rawOrigPrice > 0) {
        db.prepare("UPDATE tours SET price = ?, original_price = ?, itinerary_json = ?, updated_at = ? WHERE id = ?")
          .run(price, rawOrigPrice, JSON.stringify(syncedItinerary), new Date().toISOString(), tour_id);
      } else {
        db.prepare("UPDATE tours SET price = ?, itinerary_json = ?, updated_at = ? WHERE id = ?")
          .run(price, JSON.stringify(syncedItinerary), new Date().toISOString(), tour_id);
      }

      db.exec("COMMIT");
      persistItinerarySnapshot(tour_id, syncedItinerary);
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(409).json({ detail: "Không thể lưu chi tiết tour: " + err.message });
    }

    audit(req.user.id, "TOUR_DETAILS_REPLACED", tour_id, {
      price,
      costItemCount: costItems.length,
      itineraryItemCount: itinerary.length
    });
    const updatedTour = db.prepare("SELECT * FROM tours WHERE id = ?").get(tour_id);
    res.json(adminTourDetails(updatedTour));
  });

  router.post("/api/v1/admin/tours", requireAdmin, async (req, res) => {
    const data = req.body || {};
    if (!data.id || !/^DL-[A-Z0-9]{2,20}$/.test(data.id)) {
      return res.status(422).json({ detail: "Mã tour phải có định dạng DL-XXXX." });
    }
    const existing = db.prepare("SELECT id FROM tours WHERE id = ?").get(data.id);
    if (existing) return res.status(409).json({ detail: "Mã tour đã tồn tại." });

    let ssCreateResult = null;
    const pool = await getSqlServerPool();
    if (pool && sqlServerService) {
      try {
        ssCreateResult = await sqlServerService.createTour(data, req.user?.id);
      } catch (ssErr) {
        console.error("[SQL SERVER ERROR] createTour failed:", ssErr.message);
        return res.status(500).json({ detail: "Lỗi lưu vĩnh viễn vào Microsoft SQL Server: " + ssErr.message });
      }
    } else if (SQL_SERVER_CONFIG.password) {
      return res.status(503).json({ detail: sqlServerUnavailableDetail("tạo tour") });
    }

    let imageValue = data.image || "";
    if (typeof imageValue === "string" && imageValue.startsWith("data:image/")) {
      imageValue = saveBase64Image(imageValue, data.id);
    }
    if (Array.isArray(data.images) && data.images.length > 0) {
      const processedImages = data.images.map(img =>
        typeof img === "string" && img.startsWith("data:image/") ? saveBase64Image(img, data.id) : img
      );
      if (processedImages.length > 12 || processedImages.some(img => typeof img !== "string" || img.length > 1200)) {
        return res.status(422).json({ detail: "Danh sách ảnh tour không hợp lệ." });
      }
      imageValue = JSON.stringify(processedImages);
    }
    const activeFlag = data.active === undefined ? 1 : (data.active ? 1 : 0);
    const inclusionsJson = JSON.stringify(safeJsonStringArray(data.inclusions));
    const exclusionsJson = JSON.stringify(safeJsonStringArray(data.exclusions));
    const termsJson = JSON.stringify(safeJsonStringArray(data.terms));
    const itineraryJson = Array.isArray(data.itinerary)
      ? JSON.stringify(data.itinerary)
      : (typeof data.itinerary_json === "string" ? data.itinerary_json : "[]");

    db.prepare(`
      INSERT INTO tours (
        id, slug, title, region, duration, price, original_price,
        image, departure, transport, flash_sale, description, itinerary_json,
        badge, inclusions_json, exclusions_json, terms_json, active, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.id, data.slug || data.id.toLowerCase(), data.title, data.region, data.duration,
      data.price, data.original_price || data.price, imageValue, data.departure,
      data.transport, data.flash_sale ? 1 : 0, data.description || "", itineraryJson,
      data.badge || "", inclusionsJson, exclusionsJson, termsJson, activeFlag, new Date().toISOString()
    );

    const incomingSeats = Number(data.available_seats ?? data.availableSeats ?? 25);
    const seatsNum = !isNaN(incomingSeats) && incomingSeats > 0 ? incomingSeats : 25;
    const schedCount = db.prepare("SELECT COUNT(*) AS count FROM schedules WHERE tour_id = ?").get(data.id).count;
    if (schedCount === 0) {
      const d = new Date();
      d.setDate(d.getDate() + 7);
      d.setUTCHours(2, 0, 0, 0);
      const schedId = ssCreateResult?.maChuyen ? ("SCHED-" + ssCreateResult.maChuyen) : crypto.randomUUID();
      db.prepare(`
        INSERT INTO schedules (id, tour_id, departure_at, total_seats, reserved_seats, active)
        VALUES (?, ?, ?, ?, 0, 1)
      `).run(schedId, data.id, d.toISOString(), seatsNum);
    }

    if (Array.isArray(data.itinerary) && data.itinerary.length > 0) {
      try {
        db.prepare("DELETE FROM itinerary_items WHERE tour_id = ?").run(data.id);
        const insertItin = db.prepare(`
          INSERT INTO itinerary_items (id, tour_id, day_number, sequence, category, title, description, location, start_time)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        data.itinerary.forEach((d, idx) => {
          const dNum = Number(d.day_number || d.day || (idx + 1));
          const dayTitle = d.title || `Ngày ${dNum}`;
          if (d.morning) insertItin.run(crypto.randomUUID(), data.id, dNum, 1, d.morningCategory || "transport", dayTitle + " - Buổi sáng", d.morning, "", "08:00");
          if (d.afternoon) insertItin.run(crypto.randomUUID(), data.id, dNum, 2, d.afternoonCategory || "activity", dayTitle + " - Buổi chiều", d.afternoon, "", "14:00");
          if (d.evening) insertItin.run(crypto.randomUUID(), data.id, dNum, 3, d.eveningCategory || "meal", dayTitle + " - Buổi tối", d.evening, "", "19:00");
          if (!d.morning && !d.afternoon && !d.evening && d.description) {
            insertItin.run(crypto.randomUUID(), data.id, dNum, 1, "activity", dayTitle, d.description, "", null);
          }
        });
      } catch (_) { }
    }

    const t = db.prepare("SELECT * FROM tours WHERE id = ?").get(data.id);
    audit(req.user.id, "TOUR_CREATED", data.id);
    res.status(201).json(publicTour(t));
  });

  router.post("/api/v1/admin/upload-image", requireAdmin, (req, res) => {
    const { image, tourId } = req.body || {};
    if (!image || typeof image !== "string" || !image.startsWith("data:image/")) {
      return res.status(400).json({ detail: "Dữ liệu ảnh base64 không hợp lệ." });
    }
    const savedPath = saveBase64Image(image, tourId || "tour");

    if (tourId && tourId !== "tour") {
      try {
        const tourExist = db.prepare("SELECT id, image FROM tours WHERE id = ?").get(tourId);
        if (tourExist) {
          let currentImages = [];
          try { currentImages = tourImages(tourExist.image); } catch (_) { }
          const filtered = currentImages.filter(img => !img.startsWith("assets/images/uploads/"));
          const newImages = [savedPath, ...filtered];
          db.prepare("UPDATE tours SET image = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(JSON.stringify(newImages), tourId);
          console.log(`[DATABASE] Đã cập nhật ảnh mới cho tour ${tourId} trong database:`, savedPath);
        }
      } catch (e) {
        console.warn("[DATABASE] Lỗi cập nhật ảnh tour:", e.message);
      }
    }

    res.json({ success: true, url: savedPath });
  });

  router.patch("/api/v1/admin/tours/:tour_id", requireAdmin, async (req, res) => {
    const { tour_id } = req.params;
    const t = db.prepare("SELECT * FROM tours WHERE id = ?").get(tour_id);
    if (!t) return res.status(404).json({ detail: "Không tìm thấy tour." });

    const pool = await getSqlServerPool();
    if (pool && sqlServerService) {
      try {
        await sqlServerService.updateTour(tour_id, req.body || {}, req.user?.id);
      } catch (ssErr) {
        console.error("[SQL SERVER ERROR] updateTour failed:", ssErr.message);
        return res.status(500).json({ detail: "Lỗi lưu vĩnh viễn vào Microsoft SQL Server: " + ssErr.message });
      }
    } else if (SQL_SERVER_CONFIG.password) {
      return res.status(503).json({ detail: sqlServerUnavailableDetail("cập nhật tour") });
    }

    const patchBody = { ...(req.body || {}) };
    if (typeof patchBody.image === "string" && patchBody.image.startsWith("data:image/")) {
      patchBody.image = saveBase64Image(patchBody.image, tour_id);
    }
    if (Array.isArray(patchBody.images)) {
      patchBody.images = patchBody.images.map(img =>
        typeof img === "string" && img.startsWith("data:image/") ? saveBase64Image(img, tour_id) : img
      );
      if (patchBody.image && !patchBody.images.includes(patchBody.image)) {
        patchBody.images.unshift(patchBody.image);
      }
    } else if (patchBody.image) {
      patchBody.images = [patchBody.image];
    }
    if (Array.isArray(patchBody.images) && patchBody.images.length > 0) {
      delete patchBody.image;
      try {
        const oldImgs = tourImages(t.image);
        for (const oldImg of oldImgs) {
          if (typeof oldImg === "string" && oldImg.startsWith("assets/images/uploads/") && !patchBody.images.includes(oldImg)) {
            const oldFilePath = path.join(FRONTEND_DIR, oldImg.replace(/\//g, path.sep));
            if (fs.existsSync(oldFilePath)) {
              try { fs.unlinkSync(oldFilePath); } catch (_) { }
            }
          }
        }
      } catch (_) { }
    }

    const incomingSeats = req.body?.available_seats ?? req.body?.availableSeats;
    if (incomingSeats !== undefined && incomingSeats !== null) {
      const seatsNum = Number(incomingSeats);
      if (!isNaN(seatsNum) && seatsNum >= 0) {
        const activeScheds = db.prepare("SELECT id, reserved_seats FROM schedules WHERE tour_id = ? AND active = 1").all(tour_id);
        if (activeScheds.length > 0) {
          for (const sc of activeScheds) {
            db.prepare("UPDATE schedules SET total_seats = ? WHERE id = ?").run(seatsNum + Number(sc.reserved_seats || 0), sc.id);
          }
        } else {
          const d = new Date();
          d.setDate(d.getDate() + 7);
          db.prepare(`
            INSERT INTO schedules (id, tour_id, departure_at, total_seats, reserved_seats, active)
            VALUES (?, ?, ?, ?, 0, 1)
          `).run(crypto.randomUUID(), tour_id, d.toISOString(), seatsNum);
        }
      }
    }

    const columns = {
      title: "title", slug: "slug", region: "region", duration: "duration",
      departure: "departure", transport: "transport", description: "description",
      price: "price", original_price: "original_price", flash_sale: "flash_sale",
      active: "active", image: "image", images: "image", badge: "badge",
      inclusions: "inclusions_json", exclusions: "exclusions_json", terms: "terms_json",
      itinerary_json: "itinerary_json", itinerary: "itinerary_json",
      available_seats: null, availableSeats: null
    };
    const fields = [];
    const params = [];
    const seenCols = new Set();
    for (const [key, rawVal] of Object.entries(patchBody)) {
      if (!Object.hasOwn(columns, key)) {
        return res.status(422).json({ detail: `Không hỗ trợ cập nhật trường "${key}".` });
      }
      const col = columns[key];
      if (col === null || seenCols.has(col)) continue;
      seenCols.add(col);
      const val = rawVal;
      if (val !== undefined && val !== null) {
        if (key === "images" && (!Array.isArray(val) || val.length > 12 || val.some(image => typeof image !== "string" || image.length > 1200))) {
          return res.status(422).json({ detail: "Danh sách ảnh tour không hợp lệ." });
        }
        fields.push(`${col} = ?`);
        if (key === "images") params.push(JSON.stringify(val));
        else if (["inclusions", "exclusions", "terms"].includes(key)) params.push(JSON.stringify(safeJsonStringArray(val)));
        else if (key === "itinerary") params.push(Array.isArray(val) ? JSON.stringify(val) : String(val || "[]"));
        else if (key === "flash_sale" || key === "active") params.push(val ? 1 : 0);
        else params.push(val);
      }
    }

    if (fields.length > 0) {
      fields.push("updated_at = ?");
      params.push(new Date().toISOString());
      params.push(tour_id);
      db.prepare(`UPDATE tours SET ${fields.join(", ")} WHERE id = ?`).run(...params);
    }

    const incomingItin = patchBody.itinerary || patchBody.itinerary_json;
    if (incomingItin) {
      try {
        const parsedItin = typeof incomingItin === "string" ? JSON.parse(incomingItin) : incomingItin;
        if (Array.isArray(parsedItin) && parsedItin.length > 0) {
          db.prepare("DELETE FROM itinerary_items WHERE tour_id = ?").run(tour_id);
          const insertItin = db.prepare(`
            INSERT INTO itinerary_items (id, tour_id, day_number, sequence, category, title, description, location, start_time)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          parsedItin.forEach((d, idx) => {
            const dNum = Number(d.day_number || d.day || (idx + 1));
            const dayTitle = d.title || `Ngày ${dNum}`;
            if (d.morning) insertItin.run(crypto.randomUUID(), tour_id, dNum, 1, d.morningCategory || "transport", dayTitle + " - Buổi sáng", d.morning, "", "08:00");
            if (d.afternoon) insertItin.run(crypto.randomUUID(), tour_id, dNum, 2, d.afternoonCategory || "activity", dayTitle + " - Buổi chiều", d.afternoon, "", "14:00");
            if (d.evening) insertItin.run(crypto.randomUUID(), tour_id, dNum, 3, d.eveningCategory || "meal", dayTitle + " - Buổi tối", d.evening, "", "19:00");
            if (!d.morning && !d.afternoon && !d.evening && d.description) {
              insertItin.run(crypto.randomUUID(), tour_id, dNum, 1, "activity", dayTitle, d.description, "", null);
            }
          });
          persistItinerarySnapshot(tour_id, parsedItin);
        }
      } catch (_) { }
    }

    const updated = db.prepare("SELECT * FROM tours WHERE id = ?").get(tour_id);
    audit(req.user.id, "TOUR_UPDATED", tour_id);
    res.json(publicTour(updated));
  });

  router.delete("/api/v1/admin/tours/:tour_id", requireAdmin, async (req, res) => {
    const { tour_id } = req.params;
    const pool = await getSqlServerPool();
    if (pool && sqlServerService) {
      try {
        await sqlServerService.deleteTour(tour_id, req.user?.id);
      } catch (ssErr) {
        console.error("[SQL SERVER ERROR] deleteTour failed:", ssErr.message);
        return res.status(500).json({ detail: "Lỗi lưu vĩnh viễn vào Microsoft SQL Server: " + ssErr.message });
      }
    } else if (SQL_SERVER_CONFIG.password) {
      return res.status(503).json({ detail: sqlServerUnavailableDetail("xóa tour") });
    }
    const tour = db.prepare("SELECT * FROM tours WHERE id = ?").get(tour_id);
    if (tour) {
      try {
        const oldImgs = tourImages(tour.image);
        for (const oldImg of oldImgs) {
          if (typeof oldImg === "string" && oldImg.startsWith("assets/images/uploads/")) {
            const oldFilePath = path.join(FRONTEND_DIR, oldImg.replace(/\//g, path.sep));
            if (fs.existsSync(oldFilePath)) {
              try { fs.unlinkSync(oldFilePath); } catch (_) { }
            }
          }
        }
        deleteOldTourUploads(tour_id);
      } catch (_) { }
    }
    db.prepare("UPDATE tours SET active = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), tour_id);
    audit(req.user.id, "TOUR_DEACTIVATED", tour_id);
    res.json({ status: "ok", id: tour_id });
  });

  // Schedules Management
  router.get("/api/v1/admin/schedules", requireAdmin, (req, res) => {
    const rows = db.prepare("SELECT * FROM schedules ORDER BY departure_at ASC").all();
    res.json(rows.map(publicSchedule));
  });

  router.post("/api/v1/admin/schedules", requireAdmin, async (req, res) => {
    const { tour_id, departure_at, total_seats = 20 } = req.body || {};
    if (!tour_id || !departure_at) return res.status(422).json({ detail: "Thiếu thông tin lịch trình." });

    const depDate = new Date(departure_at);
    if (isNaN(depDate.getTime())) return res.status(422).json({ detail: "Ngày khởi hành không hợp lệ." });

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (depDate < today) {
      return res.status(422).json({ detail: "Ngày khởi hành không được ở quá khứ. Vui lòng chọn ngày từ hôm nay trở đi." });
    }

    const totalSeatsNum = Number(total_seats) || 20;
    if (totalSeatsNum <= 0 || totalSeatsNum > 1000) {
      return res.status(422).json({ detail: "Số chỗ mở bán không hợp lệ (từ 1 đến 1000 chỗ)." });
    }

    let newMaChuyen = null;
    const pool = await getSqlServerPool();
    if (pool && sqlServerService) {
      try {
        const ssRes = await sqlServerService.createSchedule(req.body, req.user?.id);
        newMaChuyen = ssRes?.maChuyen;
      } catch (ssErr) {
        console.error("[SQL SERVER ERROR] createSchedule failed:", ssErr.message);
        return res.status(500).json({ detail: "Lỗi lưu vĩnh viễn vào Microsoft SQL Server: " + ssErr.message });
      }
    } else if (SQL_SERVER_CONFIG.password) {
      return res.status(503).json({ detail: sqlServerUnavailableDetail("tạo lịch khởi hành") });
    }

    const id = newMaChuyen ? ("SCHED-" + newMaChuyen) : crypto.randomUUID();
    db.prepare(`
      INSERT INTO schedules (id, tour_id, departure_at, total_seats, reserved_seats, active)
      VALUES (?, ?, ?, ?, 0, 1)
    `).run(id, tour_id, depDate.toISOString(), totalSeatsNum);

    const sched = db.prepare("SELECT * FROM schedules WHERE id = ?").get(id);
    audit(req.user.id, "SCHEDULE_CREATED", id);
    res.status(201).json(publicSchedule(sched));
  });

  router.patch("/api/v1/admin/schedules/:schedule_id", requireAdmin, async (req, res) => {
    const { schedule_id } = req.params;
    const s = db.prepare("SELECT * FROM schedules WHERE id = ?").get(schedule_id);
    if (!s) return res.status(404).json({ detail: "Không tìm thấy lịch." });

    const body = req.body || {};
    const departure_at = body.departure_at ?? body.departureAt;
    const total_seats = body.total_seats ?? body.totalSeats;
    const available_seats = body.available_seats ?? body.availableSeats;
    const active = body.active;
    const status = body.status;

    if (departure_at !== undefined) {
      const depDate = new Date(departure_at);
      if (isNaN(depDate.getTime())) return res.status(422).json({ detail: "Ngày khởi hành không hợp lệ." });
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (depDate < today) {
        return res.status(422).json({ detail: "Ngày khởi hành không được ở quá khứ. Vui lòng chọn ngày từ hôm nay trở đi." });
      }
    }

    if (total_seats !== undefined) {
      const totalSeatsNum = Number(total_seats);
      if (isNaN(totalSeatsNum) || totalSeatsNum < 0 || totalSeatsNum > 1000) {
        return res.status(422).json({ detail: "Số chỗ mở bán không hợp lệ." });
      }
      if (totalSeatsNum < Number(s.reserved_seats || 0)) {
        return res.status(422).json({
          detail: `Không thể giảm số chỗ mở bán (${totalSeatsNum}) thấp hơn số chỗ đã có khách đặt (${s.reserved_seats || 0} chỗ).`
        });
      }
    }

    const pool = await getSqlServerPool();
    if (pool && sqlServerService) {
      try {
        await sqlServerService.updateSchedule(schedule_id, { ...(req.body || {}), tour_id: s.tour_id }, req.user?.id);
      } catch (ssErr) {
        console.error("[SQL SERVER ERROR] updateSchedule failed:", ssErr.message);
        return res.status(500).json({ detail: "Lỗi lưu vĩnh viễn vào Microsoft SQL Server: " + ssErr.message });
      }
    } else if (SQL_SERVER_CONFIG.password) {
      return res.status(503).json({ detail: sqlServerUnavailableDetail("cập nhật lịch khởi hành") });
    }

    if (departure_at !== undefined) {
      db.prepare("UPDATE schedules SET departure_at = ? WHERE id = ?").run(new Date(departure_at).toISOString(), schedule_id);
    }
    if (total_seats !== undefined) {
      const totalSeatsNum = Number(total_seats);
      if (available_seats !== undefined) {
        const availNum = Number(available_seats);
        if (isNaN(availNum) || availNum < 0 || availNum > totalSeatsNum) {
          return res.status(422).json({ detail: "Số chỗ còn trống không hợp lệ." });
        }
        db.prepare("UPDATE schedules SET total_seats = ?, reserved_seats = ? WHERE id = ?")
          .run(totalSeatsNum, totalSeatsNum - availNum, schedule_id);
      } else {
        db.prepare("UPDATE schedules SET total_seats = ? WHERE id = ?").run(totalSeatsNum, schedule_id);
      }
    } else if (available_seats !== undefined) {
      const availNum = Number(available_seats);
      if (isNaN(availNum) || availNum < 0 || availNum > 1000) {
        return res.status(422).json({ detail: "Số chỗ còn trống không hợp lệ." });
      }
      db.prepare("UPDATE schedules SET total_seats = ? WHERE id = ?").run(availNum + Number(s.reserved_seats || 0), schedule_id);
    }

    if (active !== undefined) {
      db.prepare("UPDATE schedules SET active = ? WHERE id = ?").run(active ? 1 : 0, schedule_id);
    } else if (status !== undefined) {
      const normStatus = String(status).toUpperCase();
      const nextActive = ["CLOSED", "INACTIVE", "FALSE"].includes(normStatus) ? 0 : 1;
      db.prepare("UPDATE schedules SET active = ? WHERE id = ?").run(nextActive, schedule_id);
    }

    const updated = db.prepare("SELECT * FROM schedules WHERE id = ?").get(schedule_id);
    audit(req.user.id, "SCHEDULE_UPDATED", schedule_id);
    res.json(publicSchedule(updated));
  });

  router.delete("/api/v1/admin/schedules/:schedule_id", requireAdmin, async (req, res) => {
    const { schedule_id } = req.params;
    const s = db.prepare("SELECT * FROM schedules WHERE id = ?").get(schedule_id);
    const pool = await getSqlServerPool();
    if (pool && sqlServerService) {
      try {
        await sqlServerService.deleteSchedule(schedule_id, req.user?.id, s?.tour_id);
      } catch (ssErr) {
        console.error("[SQL SERVER ERROR] deleteSchedule failed:", ssErr.message);
        return res.status(500).json({ detail: "Lỗi xóa lịch khởi hành trên Microsoft SQL Server: " + ssErr.message });
      }
    } else if (SQL_SERVER_CONFIG.password) {
      return res.status(503).json({ detail: sqlServerUnavailableDetail("xóa lịch khởi hành") });
    }
    db.prepare("UPDATE schedules SET active = 0 WHERE id = ?").run(schedule_id);
    audit(req.user.id, "SCHEDULE_DELETED", schedule_id);
    res.json({ status: "ok", id: schedule_id });
  });

  // Bookings & Refunds Management
  router.get("/api/v1/admin/bookings", requireAdmin, (req, res) => {
    const rows = db.prepare(`
      SELECT b.*, s.departure_at AS schedule_departure_at
      FROM bookings b
      LEFT JOIN schedules s ON s.id = b.schedule_id
      ORDER BY b.created_at DESC
      LIMIT 100
    `).all();
    res.json(rows.map(b => ({
      ...bookingDict(b),
      customerPhone: b.customer_phone,
      customerEmail: b.customer_email,
      customerNotes: b.note || "",
      departureDate: b.schedule_departure_at ? iso(b.schedule_departure_at) : null,
      cancellationReason: b.cancellation_reason || "",
      userId: b.user_id
    })));
  });

  router.patch("/api/v1/admin/bookings/:booking_id", requireAdmin, async (req, res) => {
    const { booking_id } = req.params;
    const { status, reason } = req.body || {};
    const allowed = new Set(["PENDING_PAYMENT", "PAID", "CONFIRMED", "COMPLETED", "CANCELLED", "REFUND_PENDING", "REFUNDED"]);
    if (!status || !allowed.has(status)) {
      return res.status(422).json({ detail: "Trạng thái đơn không hợp lệ." });
    }
    const b = db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").get(booking_id, booking_id);
    if (!b) return res.status(404).json({ detail: "Không tìm thấy đơn." });

    const now = new Date().toISOString();
    db.exec("BEGIN");
    try {
      if (status === "CANCELLED" && b.status !== "CANCELLED") {
        db.prepare("UPDATE bookings SET status = 'CANCELLED', cancellation_reason = ?, updated_at = ? WHERE id = ?")
          .run(String(reason || "Quản trị viên hủy đơn").trim(), now, b.id);
        db.prepare("UPDATE schedules SET reserved_seats = MAX(0, reserved_seats - ?) WHERE id = ?")
          .run(b.seats_held || 0, b.schedule_id);
        releaseBookingVoucherRedemption(b.id);
      } else if (status === "REFUNDED" && b.status !== "REFUNDED") {
        db.prepare("UPDATE bookings SET status = 'REFUNDED', cancellation_reason = ?, updated_at = ? WHERE id = ?")
          .run(String(reason || "Admin đã duyệt & hoàn tiền 100% cho khách hàng").trim(), now, b.id);
        db.prepare("UPDATE schedules SET reserved_seats = MAX(0, reserved_seats - ?) WHERE id = ?")
          .run(b.seats_held || 0, b.schedule_id);
        releaseBookingVoucherRedemption(b.id);
      } else if (status === "CONFIRMED" || status === "PAID") {
        db.prepare("UPDATE bookings SET status = ?, payment_confirmed_at = COALESCE(payment_confirmed_at, ?), updated_at = ? WHERE id = ?")
          .run(status, now, now, b.id);
      } else {
        db.prepare("UPDATE bookings SET status = ?, cancellation_reason = COALESCE(?, cancellation_reason), updated_at = ? WHERE id = ?")
          .run(status, reason || null, now, b.id);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(409).json({ detail: "Không thể cập nhật đơn: " + err.message });
    }

    if (["CANCELLED", "REFUNDED"].includes(status)) {
      await ssReleaseVoucherByExternalBooking(b.id);
      const pool = await getSqlServerPool();
      if (pool && sqlServerService && typeof sqlServerService.cancelBooking === "function") {
        try {
          await sqlServerService.cancelBooking({
            bookingRef: b.reference,
            bookingId: b.id,
            scheduleId: b.schedule_id,
            seats: b.seats_held,
            userId: req.user?.id
          });
        } catch (ssErr) {
          console.warn("[SQL SERVER CANCEL BOOKING WARNING]:", ssErr.message);
        }
      }
    }

    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(b.id);
    audit(req.user.id, status === "REFUNDED" ? "BOOKING_REFUND_APPROVED" : "BOOKING_STATUS_UPDATED", b.id, { status, reason: reason || null });
    let emailNotification = null;
    if ((status === "PAID" || status === "CONFIRMED") && b.status !== status) {
      const schedRow = db.prepare("SELECT * FROM schedules WHERE id = ?").get(updated.schedule_id);
      emailNotification = await sendBookingEmailNotification({
        booking: {
          ...bookingDict(updated),
          customerPhone: updated.customer_phone,
          customerEmail: updated.customer_email,
          note: updated.note,
          userId: updated.user_id
        },
        schedule: schedRow,
        eventType: status
      });
    }
    const resp = bookingDict(updated);
    if (emailNotification) resp.emailNotification = emailNotification;
    res.json(resp);
  });

  router.post("/api/v1/admin/bookings/:booking_id/approve-refund", requireAdmin, async (req, res) => {
    const { booking_id } = req.params;
    const { refundReference = "", notes = "", transaction_code = "", note = "" } = req.body || {};
    const b = db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").get(booking_id, booking_id);
    if (!b) return res.status(404).json({ detail: "Không tìm thấy đơn." });

    const now = new Date().toISOString();
    const txRef = String(refundReference || transaction_code || ("MBBank-REFUND-" + Date.now())).trim();
    const noteText = String(notes || note || "Chính sách hoàn tiền 24h").trim();
    const reasonText = `Admin đã duyệt & hoàn tiền 100% [Mã GD: ${txRef} | Ghi chú: ${noteText}]`;
    const evidenceText = `REFUNDED: ${txRef}${b.payment_evidence ? " | " + b.payment_evidence : ""}`;

    db.exec("BEGIN");
    try {
      db.prepare("UPDATE bookings SET status = 'REFUNDED', payment_evidence = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?")
        .run(evidenceText, reasonText, now, b.id);
      db.prepare("UPDATE schedules SET reserved_seats = MAX(0, reserved_seats - ?) WHERE id = ?")
        .run(b.seats_held || 0, b.schedule_id);
      releaseBookingVoucherRedemption(b.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(409).json({ detail: "Lỗi hoàn tiền: " + err.message });
    }

    await ssReleaseVoucherByExternalBooking(b.id);

    const pool = await getSqlServerPool();
    if (pool && sqlServerService && typeof sqlServerService.cancelBooking === "function") {
      try {
        await sqlServerService.cancelBooking({
          bookingRef: b.reference,
          bookingId: b.id,
          scheduleId: b.schedule_id,
          seats: b.seats_held,
          userId: req.user?.id
        });
      } catch (ssErr) {
        console.warn("[SQL SERVER CANCEL BOOKING WARNING]:", ssErr.message);
      }
    }
    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(b.id);
    audit(req.user.id, "BOOKING_REFUND_APPROVED", b.id, { refundReference: txRef, notes: noteText, reasonText });
    res.json({
      success: true,
      ...bookingDict(updated),
      status: "REFUNDED",
      message: "Đã duyệt và xác nhận hoàn tiền thành công cho khách hàng."
    });
  });

  router.post("/api/v1/admin/bookings/:booking_id/confirm-payment", requireAdmin, async (req, res) => {
    const { booking_id } = req.params;
    const { reference } = req.body || {};
    const b = db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").get(booking_id, booking_id);
    if (!b) return res.status(404).json({ detail: "Không tìm thấy đơn." });

    const ref = String(reference || b.payment_evidence || ("VIETQR-MB-0325536936-" + Date.now())).trim();
    if (b.status === "CANCELLED") {
      return res.status(409).json({ detail: "Không xác nhận thanh toán đơn đã hủy." });
    }
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE bookings SET status = 'PAID', payment_evidence = ?, payment_confirmed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(ref, now, now, b.id);

    const pool = await getSqlServerPool();
    if (pool && sqlServerService && typeof sqlServerService.recordPayment === "function") {
      try {
        await sqlServerService.recordPayment({
          bookingId: b.id,
          bookingRef: b.reference,
          method: "Chuyển khoản / Quản trị viên duyệt",
          amount: b.total_price,
          transactionCode: ref,
          userId: req.user?.id
        });
      } catch (ssPayErr) {
        console.warn("[SQL SERVER] Lỗi ghi nhận THANHTOAN:", ssPayErr.message);
      }
    }

    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(b.id);
    audit(req.user.id, "PAYMENT_MANUALLY_VERIFIED", b.id, { proofReference: ref });
    const schedRow = db.prepare("SELECT * FROM schedules WHERE id = ?").get(updated.schedule_id);
    const emailNotification = await sendBookingEmailNotification({
      booking: {
        ...bookingDict(updated),
        customerPhone: updated.customer_phone,
        customerEmail: updated.customer_email,
        note: updated.note,
        userId: updated.user_id
      },
      schedule: schedRow,
      eventType: "PAID"
    });
    res.json({ ...bookingDict(updated), emailNotification });
  });

  // Articles Management (dbo.BAIVIET_QUANGBA)
  router.post("/api/v1/admin/articles", requireAdmin, async (req, res) => {
    const { title, slug, summary, content, image } = req.body || {};
    if (!title) return res.status(422).json({ detail: "Tiêu đề bài viết không được để trống." });
    if (sqlServerService && typeof sqlServerService.createArticle === "function") {
      try {
        const result = await sqlServerService.createArticle({
          title, slug, summary, content, image,
          authorId: req.user?.id ? Number(req.user.id) || 1 : 1
        });
        audit(req.user.id, "ARTICLE_CREATED", result.id, { title });
        return res.status(201).json(result);
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi lưu bài viết vào SQL Server: " + e.message });
      }
    }
    res.status(503).json({ detail: "SQL Server chưa sẵn sàng." });
  });

  const handleUpdateArticle = async (req, res) => {
    const { article_id } = req.params;
    const { title, slug, summary, content, image, active } = req.body || {};
    if (sqlServerService && typeof sqlServerService.updateArticle === "function") {
      try {
        const result = await sqlServerService.updateArticle(article_id, {
          title, slug, summary, content, image, active
        }, req.user?.id);
        audit(req.user.id, "ARTICLE_UPDATED", article_id, { title });
        return res.json(result);
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi cập nhật bài viết vào SQL Server: " + e.message });
      }
    }
    res.status(503).json({ detail: "SQL Server chưa sẵn sàng." });
  };
  router.patch("/api/v1/admin/articles/:article_id", requireAdmin, handleUpdateArticle);
  router.put("/api/v1/admin/articles/:article_id", requireAdmin, handleUpdateArticle);

  router.delete("/api/v1/admin/articles/:article_id", requireAdmin, async (req, res) => {
    const { article_id } = req.params;
    if (sqlServerService && typeof sqlServerService.deleteArticle === "function") {
      try {
        const result = await sqlServerService.deleteArticle(article_id, req.user?.id);
        audit(req.user.id, "ARTICLE_DELETED", article_id, {});
        return res.json(result);
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi xóa bài viết trong SQL Server: " + e.message });
      }
    }
    res.status(503).json({ detail: "SQL Server chưa sẵn sàng." });
  });

  return router;
}

module.exports = { createAdminRouter };
