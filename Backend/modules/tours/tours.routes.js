const express = require("express");
const { db } = require("../../database/sqlite");
const { sqlServerService, proxySqlServerCatalog } = require("../../database/sqlserver");
const { publicSchedule, tourDepartureStatus, safeJsonStringArray, publicTour, audit } = require("../../utils/formatters");
const { requireAuth } = require("../../middleware/auth");

function createToursRouter() {
  const router = express.Router();

  router.get("/api/v1/tours", async (req, res) => {
    if (await proxySqlServerCatalog(req, res, "/api/v1/tours", ["q", "region", "max_price"])) return;
    const { search, q, destination, region, flash_sale, min_price, max_price } = req.query;
    let query = "SELECT * FROM tours WHERE active = 1";
    const params = [];

    if (region && region !== "all" && !destination) {
      query += " AND region = ?";
      params.push(region);
    }
    if (flash_sale !== undefined) {
      query += " AND flash_sale = ?";
      params.push(flash_sale === "true" || flash_sale === "1" ? 1 : 0);
    }
    if (min_price && !isNaN(Number(min_price))) {
      query += " AND price >= ?";
      params.push(Number(min_price));
    }
    if (max_price && !isNaN(Number(max_price))) {
      query += " AND price <= ?";
      params.push(Number(max_price));
    }
    query += " ORDER BY updated_at DESC, id ASC";
    let tours = db.prepare(query).all(...params);

    const term = (destination || search || q || "").trim();
    if (term) {
      const normalize = s => String(s || "").toLowerCase().replace(/[đĐ]/g, "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      const normTerm = normalize(term);
      tours = tours.filter(t => {
        const text = normalize([t.title, t.description, t.departure, t.itinerary_json].join(" "));
        return text.includes(normTerm);
      });
    }

    if (req.query.include_expired !== "true") {
      tours = tours.filter(t => !tourDepartureStatus(t.id).isExpired);
    }

    res.json(tours.map(publicTour));
  });

  router.get("/api/v1/tours/:tour_id", async (req, res) => {
    if (await proxySqlServerCatalog(req, res, `/api/v1/tours/${encodeURIComponent(req.params.tour_id)}`)) return;
    const tour = db.prepare("SELECT * FROM tours WHERE id = ? AND active = 1").get(req.params.tour_id);
    if (!tour) return res.status(404).json({ detail: "Không tìm thấy thông tin tour." });
    res.json(publicTour(tour));
  });

  router.get("/api/v1/tours/:tour_id/schedules", async (req, res) => {
    if (await proxySqlServerCatalog(req, res, `/api/v1/tours/${encodeURIComponent(req.params.tour_id)}/schedules`)) return;
    const schedules = db.prepare(`
      SELECT * FROM schedules
      WHERE tour_id = ? AND active = 1 AND departure_at > datetime('now')
      ORDER BY departure_at ASC
    `).all(req.params.tour_id);
    res.json(schedules.map(publicSchedule));
  });

  router.get("/api/v1/tours/:tour_id/itinerary", async (req, res) => {
    if (await proxySqlServerCatalog(req, res, `/api/v1/tours/${encodeURIComponent(req.params.tour_id)}/itinerary`)) return;
    const items = db.prepare(`
      SELECT day_number, sequence, category, title, description, location, start_time
      FROM itinerary_items WHERE tour_id = ? ORDER BY day_number, sequence
    `).all(req.params.tour_id);
    if (items.length > 0) {
      return res.json(items.map(item => ({
        dayNumber: Number(item.day_number),
        sequence: Number(item.sequence),
        category: item.category,
        title: item.title,
        description: item.description,
        location: item.location,
        startTime: item.start_time
      })));
    }
    const tour = db.prepare("SELECT itinerary_json FROM tours WHERE id = ?").get(req.params.tour_id);
    const days = safeJsonStringArray(tour?.itinerary_json);
    let dayObjects = [];
    if (tour?.itinerary_json) {
      try {
        const parsed = JSON.parse(tour.itinerary_json);
        if (Array.isArray(parsed)) dayObjects = parsed;
      } catch (_) { }
    }
    const expanded = [];
    dayObjects.forEach((d, idx) => {
      const dayNumber = Number(d.day || d.dayNumber || (idx + 1));
      const baseTitle = d.title || `Ngày ${dayNumber}`;
      if (d.morning) expanded.push({ dayNumber, sequence: 1, category: d.morningCategory || "transport", title: `${baseTitle} - Buổi sáng`, description: d.morning, location: "", startTime: null });
      if (d.afternoon) expanded.push({ dayNumber, sequence: 2, category: d.afternoonCategory || "activity", title: `${baseTitle} - Buổi chiều`, description: d.afternoon, location: "", startTime: null });
      if (d.evening) expanded.push({ dayNumber, sequence: 3, category: d.eveningCategory || "meal", title: `${baseTitle} - Buổi tối`, description: d.evening, location: "", startTime: null });
    });
    res.json(expanded.length ? expanded : days);
  });

  router.get("/api/v1/categories", async (req, res) => {
    if (sqlServerService && typeof sqlServerService.getCategories === "function") {
      try {
        const cats = await sqlServerService.getCategories();
        if (cats && cats.length > 0) return res.json(cats);
      } catch (_) { }
    }
    res.json([
      { id: 1, name: "Tour Kỳ Quan Miền Bắc", description: "Chiêm ngưỡng kỳ quan thiên nhiên thế giới Vịnh Hạ Long, Vịnh Lan Hạ và quần thể danh thắng" },
      { id: 2, name: "Tour Miền Trung Di Sản", description: "Hành trình di sản văn hóa: Đà Nẵng, Bà Nà Hills, Phố cổ Hội An, Cố đô Huế" },
      { id: 3, name: "Tour Biển Đảo Nghỉ Dưỡng", description: "Nghỉ dưỡng đẳng cấp tại Phú Quốc, Côn Đảo, Nha Trang, Vịnh Hạ Long" },
      { id: 4, name: "Tour Khám Phá Vùng Cao Miền Bắc", description: "Chinh phục nóc nhà Đông Dương Fansipan Sa Pa, Mù Cang Chải, Hà Giang mùa hoa" }
    ]);
  });

  router.get("/api/v1/articles", async (req, res) => {
    if (sqlServerService && typeof sqlServerService.getArticles === "function") {
      try {
        const articles = await sqlServerService.getArticles();
        return res.json(articles);
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi tải bài viết từ SQL Server: " + e.message });
      }
    }
    res.json([]);
  });

  router.get("/api/v1/reviews", async (req, res) => {
    const tourId = req.query.tour_id || req.query.tourId || null;
    if (sqlServerService && typeof sqlServerService.getReviews === "function") {
      try {
        const list = await sqlServerService.getReviews(tourId);
        return res.json(list);
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi tải đánh giá từ SQL Server: " + e.message });
      }
    }
    res.json([]);
  });

  router.get("/api/v1/tours/:tour_id/reviews", async (req, res) => {
    const { tour_id } = req.params;
    if (sqlServerService && typeof sqlServerService.getReviews === "function") {
      try {
        const list = await sqlServerService.getReviews(tour_id);
        return res.json(list);
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi tải đánh giá từ SQL Server: " + e.message });
      }
    }
    res.json([]);
  });

  router.post("/api/v1/tours/:tour_id/reviews", requireAuth, async (req, res) => {
    const { tour_id } = req.params;
    const { rating, comment, content, image, booking_id } = req.body || {};
    if (sqlServerService && typeof sqlServerService.createReview === "function") {
      try {
        const revRes = await sqlServerService.createReview({
          tourId: tour_id,
          bookingId: booking_id,
          rating: Number(rating) || 5,
          content: comment || content || "Chuyến đi tuyệt vời!",
          image: image || "",
          userId: req.user?.id
        });
        audit(req.user.id, "REVIEW_CREATED", revRes.maDanhGia, { tour_id, rating });
        return res.status(201).json({ success: true, ...revRes });
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi lưu đánh giá vào SQL Server: " + e.message });
      }
    }
    res.status(503).json({ detail: "SQL Server chưa sẵn sàng." });
  });

  router.post("/api/v1/reviews", requireAuth, async (req, res) => {
    const { tour_id, tourId, rating, comment, content, image, booking_id } = req.body || {};
    const targetTour = tour_id || tourId || null;
    if (sqlServerService && typeof sqlServerService.createReview === "function") {
      try {
        const revRes = await sqlServerService.createReview({
          tourId: targetTour,
          bookingId: booking_id,
          rating: Number(rating) || 5,
          content: comment || content || "Chuyến đi tuyệt vời!",
          image: image || "",
          userId: req.user?.id
        });
        audit(req.user.id, "REVIEW_CREATED", revRes.maDanhGia, { targetTour, rating });
        return res.status(201).json({ success: true, ...revRes });
      } catch (e) {
        return res.status(500).json({ detail: "Lỗi lưu đánh giá vào SQL Server: " + e.message });
      }
    }
    res.status(503).json({ detail: "SQL Server chưa sẵn sàng." });
  });

  return router;
}

module.exports = { createToursRouter };
