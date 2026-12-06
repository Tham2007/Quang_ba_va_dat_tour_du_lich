const express = require("express");
const repository = require("../../database/sqlserver_repository");
const { sqlServerService } = require("../../database/sqlserver");
const { publicSchedule, publicTour, audit } = require("../../utils/formatters");
const { requireAuth } = require("../../middleware/auth");

function normalizeText(value) {
  return String(value || "").toLowerCase().replace(/[đĐ]/g, "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

function createToursRouter() {
  const router = express.Router();

  router.get("/api/v1/tours", async (req, res) => {
    try {
      const { search, q, destination, region, flash_sale, min_price, max_price } = req.query;
      let tours = await repository.listTours({
        activeOnly: true,
        includeSchedules: true,
        includeItinerary: true
      });
      if (region && region !== "all" && !destination) tours = tours.filter(tour => tour.region === region);
      if (flash_sale !== undefined) {
        const enabled = flash_sale === "true" || flash_sale === "1";
        tours = tours.filter(tour => Boolean(tour.flash_sale) === enabled);
      }
      if (min_price && Number.isFinite(Number(min_price))) {
        tours = tours.filter(tour => Number(tour.price) >= Number(min_price));
      }
      if (max_price && Number.isFinite(Number(max_price))) {
        tours = tours.filter(tour => Number(tour.price) <= Number(max_price));
      }
      const term = normalizeText(destination || search || q || "");
      if (term) {
        tours = tours.filter(tour => normalizeText([
          tour.title, tour.description, tour.departure, tour.itinerary_json
        ].join(" ")).includes(term));
      }
      if (req.query.include_expired !== "true") {
        const records = await Promise.all(tours.map(async tour => ({ tour, data: await publicTour(tour) })));
        return res.json(records.filter(record => !record.data.isExpired).map(record => record.data));
      }
      res.json(await Promise.all(tours.map(publicTour)));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải danh sách tour từ SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/tours/:tour_id", async (req, res) => {
    const tour = await repository.getTourById(req.params.tour_id, true, {
      includeSchedules: true,
      includeItinerary: true
    });
    if (!tour) return res.status(404).json({ detail: "Không tìm thấy thông tin tour." });
    res.json(await publicTour(tour));
  });

  router.get("/api/v1/tours/:tour_id/schedules", async (req, res) => {
    const schedules = await repository.listSchedules(req.params.tour_id, true);
    res.json(schedules
      .filter(schedule => new Date(schedule.departure_at) >= new Date())
      .map(publicSchedule));
  });

  router.get("/api/v1/tours/:tour_id/itinerary", async (req, res) => {
    const items = await repository.listItinerary(req.params.tour_id);
    if (items.length) {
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

    const tour = await repository.getTourById(req.params.tour_id);
    if (!tour?.itinerary_json) return res.json([]);
    let days;
    try {
      days = JSON.parse(tour.itinerary_json);
    } catch (error) {
      return res.status(500).json({ detail: "Lịch trình tour trong SQL Server không phải JSON hợp lệ." });
    }
    if (!Array.isArray(days)) return res.status(500).json({ detail: "Lịch trình tour trong SQL Server không hợp lệ." });
    const expanded = [];
    days.forEach((day, index) => {
      const dayNumber = Number(day.day || day.dayNumber || (index + 1));
      const title = day.title || `Ngày ${dayNumber}`;
      if (day.schedule) {
        expanded.push({ dayNumber, sequence: 1, category: "activity", title, description: day.schedule, location: "", startTime: null });
      } else {
        if (day.morning) expanded.push({ dayNumber, sequence: 1, category: day.morningCategory || "transport", title: `${title} - Buổi sáng`, description: day.morning, location: "", startTime: null });
        if (day.afternoon) expanded.push({ dayNumber, sequence: 2, category: day.afternoonCategory || "activity", title: `${title} - Buổi chiều`, description: day.afternoon, location: "", startTime: null });
        if (day.evening) expanded.push({ dayNumber, sequence: 3, category: day.eveningCategory || "meal", title: `${title} - Buổi tối`, description: day.evening, location: "", startTime: null });
      }
    });
    res.json(expanded);
  });

  router.get("/api/v1/categories", async (req, res) => {
    const categories = await sqlServerService.getCategories();
    res.json(categories);
  });

  router.get("/api/v1/articles", async (req, res) => {
    try {
      res.json(await sqlServerService.getArticles());
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải bài viết từ SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/reviews", async (req, res) => {
    const tourId = req.query.tour_id || req.query.tourId || null;
    res.json(await sqlServerService.getReviews(tourId));
  });

  router.get("/api/v1/tours/:tour_id/reviews", async (req, res) => {
    res.json(await sqlServerService.getReviews(req.params.tour_id));
  });

  router.post("/api/v1/tours/:tour_id/reviews", requireAuth, async (req, res) => {
    const { rating, comment, content, image, booking_id } = req.body || {};
    if (!booking_id || !Number.isInteger(Number(rating)) || Number(rating) < 1 || Number(rating) > 5) {
      return res.status(422).json({ detail: "Cần mã đơn hoàn thành và số sao từ 1 đến 5." });
    }
    try {
      const result = await sqlServerService.createReview({
        tourId: req.params.tour_id,
        bookingId: booking_id,
        rating: Number(rating) || 5,
        content: comment || content || "Chuyến đi tuyệt vời!",
        image: image || "",
        userId: req.user.id
      });
      await audit(req.user.id, "REVIEW_CREATED", result.maDanhGia, { tourId: req.params.tour_id, rating });
      res.status(201).json({ success: true, ...result });
    } catch (error) {
      res.status(409).json({ detail: "Không thể lưu đánh giá vào SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/reviews", requireAuth, async (req, res) => {
    const { tour_id, tourId, rating, comment, content, image, booking_id } = req.body || {};
    if (!booking_id || !Number.isInteger(Number(rating)) || Number(rating) < 1 || Number(rating) > 5) {
      return res.status(422).json({ detail: "Cần mã đơn hoàn thành và số sao từ 1 đến 5." });
    }
    const targetTour = tour_id || tourId || null;
    try {
      const result = await sqlServerService.createReview({
        tourId: targetTour,
        bookingId: booking_id,
        rating: Number(rating) || 5,
        content: comment || content || "Chuyến đi tuyệt vời!",
        image: image || "",
        userId: req.user.id
      });
      await audit(req.user.id, "REVIEW_CREATED", result.maDanhGia, { targetTour, rating });
      res.status(201).json({ success: true, ...result });
    } catch (error) {
      res.status(409).json({ detail: "Không thể lưu đánh giá vào SQL Server: " + error.message });
    }
  });

  return router;
}

module.exports = { createToursRouter };
