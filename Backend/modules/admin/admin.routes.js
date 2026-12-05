const express = require("express");
const fs = require("fs");
const path = require("path");
const { FRONTEND_DIR, SQL_SERVER_CONFIG } = require("../../config/env");
const repository = require("../../database/sqlserver_repository");
const { sqlServerService, setSqlServerTestConnection, ensureSqlServerVoucherSchema, getSqlServerPool } = require("../../database/sqlserver");
const {
  deleteOldTourUploads,
  saveBase64Image,
  tourImages,
  publicSchedule,
  publicTour,
  adminTourDetails,
  bookingDict,
  audit
} = require("../../utils/formatters");
const { sendBookingEmailNotification } = require("../../utils/mailer");
const { requireAdmin } = require("../../middleware/auth");
const { createVietQrRefundUrl } = require("../payment/vietqr-refund");

function parseJson(value) {
  if (!value) return {};
  try {
    return JSON.parse(value);
  } catch {
    return { value };
  }
}

function publicAdminBooking(booking) {
  return {
    ...bookingDict(booking),
    customerPhone: booking.customer_phone,
    customerEmail: booking.customer_email,
    customerNotes: booking.note || "",
    departureDate: booking.schedule_departure_at || null,
    cancellationReason: booking.cancellation_reason || "",
    userId: booking.user_id
  };
}

function createAdminRouter() {
  const router = express.Router();

  router.get("/api/v1/admin/sqlserver/status", requireAdmin, async (req, res) => {
    try {
      const pool = await getSqlServerPool();
      res.json({
        connected: Boolean(pool && pool.connected !== false),
        server: SQL_SERVER_CONFIG.server,
        database: SQL_SERVER_CONFIG.database,
        user: SQL_SERVER_CONFIG.user,
        hasPassword: Boolean(SQL_SERVER_CONFIG.password),
        lastError: sqlServerService.getLastError(),
        vouchersReady: Boolean(pool)
      });
    } catch (error) {
      res.status(503).json({ connected: false, lastError: error.message });
    }
  });

  router.post("/api/v1/admin/sqlserver/reconnect", requireAdmin, async (req, res) => {
    try {
      const pool = await sqlServerService.getPool(true);
      if (!pool) return res.status(503).json({ success: false, error: sqlServerService.getLastError() || "Không thể kết nối SQL Server." });
      setSqlServerTestConnection(pool, false);
      await ensureSqlServerVoucherSchema(pool);
      const tours = await repository.listTours();
      res.json({
        success: true,
        message: `Đã kết nối SQL Server (${SQL_SERVER_CONFIG.server} / ${SQL_SERVER_CONFIG.database}).`,
        server: SQL_SERVER_CONFIG.server,
        database: SQL_SERVER_CONFIG.database,
        tourCount: tours.length
      });
    } catch (error) {
      res.status(503).json({ success: false, error: `Lỗi kết nối SQL Server: ${error.message}` });
    }
  });

  router.get(["/api/v1/admin/metrics", "/api/v1/admin/dashboard"], requireAdmin, async (req, res) => {
    try {
      const metrics = await repository.getDashboardMetrics();
      res.json({
        users: Number(metrics.Users),
        tours: Number(metrics.Tours),
        bookings: {
          PENDING_PAYMENT: Number(metrics.PendingPayment),
          CONFIRMED: Number(metrics.Confirmed),
          COMPLETED: Number(metrics.Completed),
          CANCELLED: Number(metrics.Cancelled)
        },
        expiredToursCount: Number(metrics.ExpiredSchedules),
        soldOutToursCount: Number(metrics.SoldOutSchedules),
        refundPendingCount: Number(metrics.RefundPending)
      });
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải thống kê từ SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/admin/audit", requireAdmin, async (req, res) => {
    try {
      const logs = await repository.listAuditEntries(100);
      res.json(logs.map(log => ({
        id: log.MaLog,
        event: log.HanhDong,
        actorId: log.MaNguoiThucHien,
        subjectId: log.DuLieuCu,
        details: parseJson(log.DuLieuMoi),
        at: log.ThoiGian
      })));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải nhật ký từ SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/admin/tours", requireAdmin, async (req, res) => {
    try {
      const tours = await repository.listTours({
        includeSchedules: true,
        includeItinerary: true
      });
      res.json(await Promise.all(tours.map(async tour => ({ ...await publicTour(tour), active: Boolean(tour.active) }))));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải tour từ SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/admin/sync-sqlserver", requireAdmin, async (req, res) => {
    try {
      const tours = await repository.listTours();
      res.json({ status: "ok", source: "sqlserver", count: tours.length, message: "Backend đọc trực tiếp dữ liệu SQL Server; không cần đồng bộ cơ sở dữ liệu cục bộ." });
    } catch (error) {
      res.status(503).json({ detail: "Không thể đọc danh mục từ SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/admin/tours/:tour_id/details", requireAdmin, async (req, res) => {
    try {
      const tour = await repository.getTourById(req.params.tour_id, false, {
        includeSchedules: true,
        includeItinerary: true
      });
      if (!tour) return res.status(404).json({ detail: "Không tìm thấy tour." });
      res.json(await adminTourDetails(tour));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải chi tiết tour từ SQL Server: " + error.message });
    }
  });

  router.put("/api/v1/admin/tours/:tour_id/details", requireAdmin, async (req, res) => {
    const { price, original_price, originalPrice, cost_items: costItems, itinerary } = req.body || {};
    const costCategories = new Set(["transport", "accommodation", "meal", "sightseeing", "activity", "guide", "insurance", "other"]);
    const itineraryCategories = new Set(["transport", "meal", "accommodation", "activity", "team_building", "note"]);
    if (!Number.isInteger(price) || price < 1 || price > 2_000_000_000) {
      return res.status(422).json({ detail: "Giá bán không hợp lệ." });
    }
    if (!Array.isArray(costItems) || costItems.length > 100 || !Array.isArray(itinerary) || itinerary.length > 500) {
      return res.status(422).json({ detail: "Danh sách khoản chi hoặc lịch trình không hợp lệ." });
    }
    for (const item of costItems) {
      if (!item || !costCategories.has(item.category) || typeof item.name !== "string" ||
        item.name.trim().length < 2 || item.name.length > 150 ||
        !Number.isInteger(item.amount_per_person) || item.amount_per_person < 0 ||
        item.amount_per_person > 2_000_000_000) {
        return res.status(422).json({ detail: "Thông tin khoản chi không hợp lệ." });
      }
    }
    const seenSlots = new Set();
    for (const item of itinerary) {
      const slot = item && `${item.day_number}:${item.sequence}`;
      const hasTitle = typeof item?.title === "string" && item.title.trim().length >= 2 && item.title.length <= 180;
      const hasDescription = typeof item?.description === "string" && item.description.trim().length >= 2;
      if (!item || !Number.isInteger(item.day_number) || item.day_number < 1 || item.day_number > 365 ||
        !Number.isInteger(item.sequence) || item.sequence < 1 || item.sequence > 100 ||
        !itineraryCategories.has(item.category) || (!hasTitle && !hasDescription) ||
        (item.title !== undefined && (typeof item.title !== "string" || item.title.length > 180)) ||
        (item.description !== undefined && (typeof item.description !== "string" || item.description.length > 4000)) ||
        seenSlots.has(slot)) {
        return res.status(422).json({ detail: "Thông tin lịch trình không hợp lệ." });
      }
      seenSlots.add(slot);
    }
    const baseCost = costItems.reduce((sum, item) => sum + item.amount_per_person, 0);
    if (baseCost > 0 && price <= baseCost) {
      return res.status(422).json({ detail: "Giá bán phải cao hơn tổng giá gốc." });
    }
    try {
      await sqlServerService.replaceTourDetails(req.params.tour_id, {
        ...req.body,
        price,
        original_price: original_price ?? originalPrice,
        cost_items: costItems,
        itinerary
      }, req.user.id);
      await audit(req.user.id, "TOUR_DETAILS_REPLACED", req.params.tour_id, {
        price,
        costItemCount: costItems.length,
        itineraryItemCount: itinerary.length
      });
      const tour = await repository.getTourById(req.params.tour_id, false, {
        includeSchedules: true,
        includeItinerary: true
      });
      res.json(await adminTourDetails(tour));
    } catch (error) {
      res.status(503).json({ detail: "Không thể lưu chi tiết tour vào SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/admin/tours", requireAdmin, async (req, res) => {
    const data = req.body || {};
    if (!data.id || !/^DL-[A-Z0-9]{2,20}$/.test(data.id)) {
      return res.status(422).json({ detail: "Mã tour phải có định dạng DL-XXXX." });
    }
    try {
      if (await repository.getTourById(data.id)) return res.status(409).json({ detail: "Mã tour đã tồn tại." });
      const image = typeof data.image === "string" ? saveBase64Image(data.image, data.id) : data.image;
      const images = Array.isArray(data.images)
        ? data.images.map(value => typeof value === "string" ? saveBase64Image(value, data.id) : value)
        : undefined;
      if (images && (images.length > 12 || images.some(value => typeof value !== "string" || value.length > 500))) {
        return res.status(422).json({ detail: "Danh sách ảnh tour không hợp lệ." });
      }
      await sqlServerService.createTour({ ...data, image, images }, req.user.id);
      await audit(req.user.id, "TOUR_CREATED", data.id);
      const tour = await repository.getTourById(data.id, false, {
        includeSchedules: true,
        includeItinerary: true
      });
      if (!tour) throw new Error("SQL Server đã lưu tour nhưng không thể đọc lại bằng mã tour.");
      res.status(201).json(await publicTour(tour));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tạo tour trong SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/admin/upload-image", requireAdmin, async (req, res) => {
    const { image, tourId } = req.body || {};
    if (!image || typeof image !== "string" || !image.startsWith("data:image/")) {
      return res.status(400).json({ detail: "Dữ liệu ảnh base64 không hợp lệ." });
    }
    const savedPath = saveBase64Image(image, tourId || "tour");
    try {
      if (tourId) {
        const tour = await repository.getTourById(tourId);
        if (tour) {
          const images = [savedPath, ...tourImages(tour.image).filter(item => !item.startsWith("assets/images/uploads/"))];
          await sqlServerService.updateTour(tourId, { image: JSON.stringify(images), images }, req.user.id);
        }
      }
      res.json({ success: true, url: savedPath });
    } catch (error) {
      res.status(503).json({ detail: "Không thể lưu ảnh liên kết tour vào SQL Server: " + error.message });
    }
  });

  router.patch("/api/v1/admin/tours/:tour_id", requireAdmin, async (req, res) => {
    const { tour_id: tourId } = req.params;
    try {
      const tour = await repository.getTourById(tourId);
      if (!tour) return res.status(404).json({ detail: "Không tìm thấy tour." });
      const patch = { ...(req.body || {}) };
      if (typeof patch.image === "string" && patch.image.startsWith("data:image/")) patch.image = saveBase64Image(patch.image, tourId);
      if (Array.isArray(patch.images)) {
        patch.images = patch.images.map(value => typeof value === "string" && value.startsWith("data:image/") ? saveBase64Image(value, tourId) : value);
        if (patch.images.length > 12 || patch.images.some(value => typeof value !== "string" || value.length > 500)) {
          return res.status(422).json({ detail: "Danh sách ảnh tour không hợp lệ." });
        }
      }
      const allowed = new Set([
        "title", "slug", "region", "description", "price", "original_price", "originalPrice",
        "active", "image", "images", "duration", "departure", "transport", "flash_sale",
        "isFlashSale", "badge", "inclusions", "exclusions", "terms", "itinerary", "itinerary_json",
        "available_seats", "availableSeats"
      ]);
      const unsupported = Object.keys(patch).find(key => !allowed.has(key));
      if (unsupported) return res.status(422).json({ detail: `Không hỗ trợ cập nhật trường "${unsupported}".` });
      await sqlServerService.updateTour(tourId, patch, req.user.id);
      await audit(req.user.id, "TOUR_UPDATED", tourId);
      if (patch.images || patch.image) {
        for (const oldImage of tourImages(tour.image)) {
          if (oldImage.startsWith("assets/images/uploads/") && !(patch.images || [patch.image]).includes(oldImage)) {
            const oldFile = path.join(FRONTEND_DIR, oldImage.replace(/\//g, path.sep));
            if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
          }
        }
      }
      const updated = await repository.getTourById(tourId, false, {
        includeSchedules: true,
        includeItinerary: true
      });
      res.json(await publicTour(updated));
    } catch (error) {
      res.status(503).json({ detail: "Không thể cập nhật tour trong SQL Server: " + error.message });
    }
  });

  router.delete("/api/v1/admin/tours/:tour_id", requireAdmin, async (req, res) => {
    try {
      const tour = await repository.getTourById(req.params.tour_id);
      if (!tour) return res.status(404).json({ detail: "Không tìm thấy tour." });
      await sqlServerService.deleteTour(req.params.tour_id, req.user.id);
      for (const oldImage of tourImages(tour.image)) {
        if (oldImage.startsWith("assets/images/uploads/")) {
          const oldFile = path.join(FRONTEND_DIR, oldImage.replace(/\//g, path.sep));
          if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
        }
      }
      deleteOldTourUploads(req.params.tour_id);
      await audit(req.user.id, "TOUR_DEACTIVATED", req.params.tour_id);
      res.json({ status: "ok", id: req.params.tour_id });
    } catch (error) {
      res.status(503).json({ detail: "Không thể ngừng bán tour trong SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/admin/schedules", requireAdmin, async (req, res) => {
    try {
      res.json((await repository.listSchedules()).map(publicSchedule));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải lịch khởi hành từ SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/admin/schedules", requireAdmin, async (req, res) => {
    const { tour_id, departure_at, total_seats = 20 } = req.body || {};
    const date = new Date(departure_at);
    if (!tour_id || !departure_at || Number.isNaN(date.getTime())) {
      return res.status(422).json({ detail: "Thông tin lịch khởi hành không hợp lệ." });
    }
    if (date < new Date(new Date().setHours(0, 0, 0, 0)) || !Number.isInteger(Number(total_seats)) || Number(total_seats) < 1 || Number(total_seats) > 1000) {
      return res.status(422).json({ detail: "Ngày khởi hành hoặc số chỗ mở bán không hợp lệ." });
    }
    try {
      const result = await sqlServerService.createSchedule({ ...req.body, tour_id, departure_at: date.toISOString(), total_seats: Number(total_seats) }, req.user.id);
      const schedule = await repository.getScheduleById(`SCHED-${result.maChuyen}`);
      await audit(req.user.id, "SCHEDULE_CREATED", schedule?.id || result.maChuyen);
      res.status(201).json(publicSchedule(schedule));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tạo lịch khởi hành trong SQL Server: " + error.message });
    }
  });

  router.patch("/api/v1/admin/schedules/:schedule_id", requireAdmin, async (req, res) => {
    try {
      const schedule = await repository.getScheduleById(req.params.schedule_id);
      if (!schedule) return res.status(404).json({ detail: "Không tìm thấy lịch." });
      const body = req.body || {};
      const departureAt = body.departure_at ?? body.departureAt;
      const totalSeats = body.total_seats ?? body.totalSeats;
      const availableSeats = body.available_seats ?? body.availableSeats;
      if (departureAt && Number.isNaN(new Date(departureAt).getTime())) return res.status(422).json({ detail: "Ngày khởi hành không hợp lệ." });
      if (totalSeats !== undefined && (!Number.isInteger(Number(totalSeats)) || Number(totalSeats) < schedule.reserved_seats || Number(totalSeats) > 1000)) {
        return res.status(422).json({ detail: "Số chỗ mở bán không hợp lệ." });
      }
      if (availableSeats !== undefined && (!Number.isInteger(Number(availableSeats)) || Number(availableSeats) < 0 || Number(availableSeats) > 1000)) {
        return res.status(422).json({ detail: "Số chỗ còn trống không hợp lệ." });
      }
      await sqlServerService.updateSchedule(req.params.schedule_id, { ...body, tour_id: schedule.tour_id }, req.user.id);
      await audit(req.user.id, "SCHEDULE_UPDATED", req.params.schedule_id);
      res.json(publicSchedule(await repository.getScheduleById(req.params.schedule_id)));
    } catch (error) {
      res.status(503).json({ detail: "Không thể cập nhật lịch trong SQL Server: " + error.message });
    }
  });

  router.delete("/api/v1/admin/schedules/:schedule_id", requireAdmin, async (req, res) => {
    try {
      const schedule = await repository.getScheduleById(req.params.schedule_id);
      if (!schedule) return res.status(404).json({ detail: "Không tìm thấy lịch." });
      await sqlServerService.deleteSchedule(schedule.id, req.user.id, schedule.tour_id);
      await audit(req.user.id, "SCHEDULE_DELETED", schedule.id);
      res.json({ status: "ok", id: schedule.id });
    } catch (error) {
      res.status(503).json({ detail: "Không thể hủy lịch trong SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/admin/bookings", requireAdmin, async (req, res) => {
    try {
      res.json((await repository.listBookings(null, 100)).map(publicAdminBooking));
    } catch (error) {
      res.status(503).json({ detail: "Không thể tải đơn đặt tour từ SQL Server: " + error.message });
    }
  });

  router.get("/api/v1/admin/bookings/:booking_id/refund-qr", requireAdmin, async (req, res) => {
    try {
      const booking = await repository.getBookingById(req.params.booking_id);
      if (!booking) return res.status(404).json({ detail: "Không tìm thấy đơn." });
      if (booking.status !== "REFUND_PENDING") {
        return res.status(409).json({ detail: "Đơn không có yêu cầu hoàn tiền đang chờ xử lý." });
      }
      const refund = await repository.getPendingRefundByBooking(booking.id);
      if (!refund) return res.status(409).json({ detail: "Không tìm thấy yêu cầu hoàn tiền đang chờ xử lý." });
      const transferContent = `REFUND ${refund.refund_reference}`;
      const qrDataUrl = createVietQrRefundUrl({
        bankBin: refund.bank_bin,
        accountNumber: refund.account_number,
        accountName: refund.account_name,
        amount: refund.amount,
        reference: transferContent
      });
      res.json({
        qrDataUrl,
        amount: refund.amount,
        transferContent,
        refundReference: refund.refund_reference,
        bankName: refund.bank_name,
        accountNumber: refund.account_number,
        accountName: refund.account_name
      });
    } catch (error) {
      res.status(503).json({ detail: "Không thể tạo QR hoàn tiền từ SQL Server: " + error.message });
    }
  });

  router.patch("/api/v1/admin/bookings/:booking_id", requireAdmin, async (req, res) => {
    const { status, reason } = req.body || {};
    const allowed = new Set(["PENDING_PAYMENT", "PAID", "CONFIRMED", "COMPLETED", "CANCELLED"]);
    if (!allowed.has(status)) return res.status(422).json({ detail: "Trạng thái đơn không hợp lệ." });
    try {
      const booking = await repository.getBookingById(req.params.booking_id);
      if (!booking) return res.status(404).json({ detail: "Không tìm thấy đơn." });
      if (booking.status === "REFUND_PENDING" || booking.status === "REFUNDED") {
        return res.status(409).json({ detail: "Đơn đang chờ hoàn hoặc đã hoàn tiền; không thể đổi trạng thái tại đây." });
      }
      let updated;
      if (status === "CANCELLED") {
        await sqlServerService.cancelBooking({
          bookingRef: booking.reference, bookingId: booking.id, scheduleId: booking.schedule_id,
          seats: booking.seats_held, userId: req.user.id, tourId: booking.tour_id
        });
        updated = await repository.getBookingById(booking.id);
      } else if (status === "PAID" || status === "CONFIRMED") {
        await sqlServerService.recordPayment({
          bookingId: booking.id, bookingRef: booking.reference, method: "Quản trị viên xác nhận",
          amount: booking.total_price, transactionCode: `ADMIN-${Date.now()}`, userId: req.user.id
        });
        updated = await repository.getBookingById(booking.id);
      } else {
        updated = await repository.updateBookingStatus(booking.id, status, reason || null);
      }
      await audit(req.user.id, "BOOKING_STATUS_UPDATED", booking.id, { status, reason: reason || null });
      let emailNotification = null;
      if (["PAID", "CONFIRMED"].includes(status) && booking.status !== status) {
        const schedule = await repository.getScheduleById(booking.schedule_id);
        emailNotification = await sendBookingEmailNotification({
          booking: { ...bookingDict(updated), userId: updated.user_id },
          schedule,
          eventType: status
        });
      }
      res.json({ ...bookingDict(updated), ...(emailNotification ? { emailNotification } : {}) });
    } catch (error) {
      res.status(503).json({ detail: "Không thể cập nhật đơn trong SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/admin/bookings/:booking_id/approve-refund", requireAdmin, async (req, res) => {
    return res.status(409).json({ detail: "Chỉ webhook SePay xác nhận được giao dịch hoàn tiền sau khi nhận giao dịch tiền ra hợp lệ." });
  });

  router.post("/api/v1/admin/bookings/:booking_id/confirm-payment", requireAdmin, async (req, res) => {
    const { reference } = req.body || {};
    try {
      const booking = await repository.getBookingById(req.params.booking_id);
      if (!booking) return res.status(404).json({ detail: "Không tìm thấy đơn." });
      if (!["PENDING_PAYMENT", "PAID"].includes(booking.status)) {
        return res.status(409).json({ detail: "Đơn đã hủy, đang hoàn tiền hoặc đã kết thúc; không thể xác nhận thanh toán." });
      }
      const paymentReference = String(reference || `ADMIN-PAYMENT-${Date.now()}`).trim();
      await sqlServerService.recordPayment({
        bookingId: booking.id,
        bookingRef: booking.reference,
        method: "Chuyển khoản / Quản trị viên duyệt",
        amount: booking.total_price,
        transactionCode: paymentReference,
        userId: req.user.id
      });
      const updated = await repository.getBookingById(booking.id);
      await audit(req.user.id, "PAYMENT_MANUALLY_VERIFIED", booking.id, { proofReference: paymentReference });
      const schedule = await repository.getScheduleById(updated.schedule_id);
      const emailNotification = await sendBookingEmailNotification({
        booking: { ...bookingDict(updated), userId: updated.user_id },
        schedule,
        eventType: "PAID"
      });
      res.json({ ...bookingDict(updated), emailNotification });
    } catch (error) {
      res.status(503).json({ detail: "Không thể xác nhận thanh toán trong SQL Server: " + error.message });
    }
  });

  router.post("/api/v1/admin/articles", requireAdmin, async (req, res) => {
    const { title, slug, summary, content, image } = req.body || {};
    if (!title) return res.status(422).json({ detail: "Tiêu đề bài viết không được để trống." });
    try {
      const result = await sqlServerService.createArticle({
        title, slug, summary, content, image,
        authorId: Number(req.user.id) || 1
      });
      await audit(req.user.id, "ARTICLE_CREATED", result.id, { title });
      res.status(201).json(result);
    } catch (error) {
      res.status(503).json({ detail: "Không thể lưu bài viết vào SQL Server: " + error.message });
    }
  });

  const handleUpdateArticle = async (req, res) => {
    try {
      const result = await sqlServerService.updateArticle(req.params.article_id, req.body || {}, req.user.id);
      await audit(req.user.id, "ARTICLE_UPDATED", req.params.article_id, { title: req.body?.title });
      res.json(result);
    } catch (error) {
      res.status(503).json({ detail: "Không thể cập nhật bài viết trong SQL Server: " + error.message });
    }
  };
  router.patch("/api/v1/admin/articles/:article_id", requireAdmin, handleUpdateArticle);
  router.put("/api/v1/admin/articles/:article_id", requireAdmin, handleUpdateArticle);

  router.delete("/api/v1/admin/articles/:article_id", requireAdmin, async (req, res) => {
    try {
      const result = await sqlServerService.deleteArticle(req.params.article_id, req.user.id);
      await audit(req.user.id, "ARTICLE_DELETED", req.params.article_id);
      res.json(result);
    } catch (error) {
      res.status(503).json({ detail: "Không thể xóa bài viết trong SQL Server: " + error.message });
    }
  });

  return router;
}

module.exports = { createAdminRouter };
