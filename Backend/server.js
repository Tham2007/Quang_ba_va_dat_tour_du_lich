/**
 * Delta Travel 2.0 - Official Commercial Node.js Server (Modular Architecture)
 * Entry point: nạp config, middleware, các mô-đun nghiệp vụ và phục vụ Frontend.
 */

const express = require("express");
const path = require("path");
const fs = require("fs");
const cookieParser = require("cookie-parser");
const cors = require("cors");

const { PORT, HOST, FRONTEND_DIR, THREE_D_DIR } = require("./config/env");
const {
  sqlServerService,
  setSqlServerTestConnection,
  initDirectSqlServer,
  getSqlServerPool,
  validateSqlServerSchema
} = require("./database/sqlserver");
const { setMailTransportForTest } = require("./utils/mailer");
const { createAuthRouter } = require("./modules/auth/auth.routes");
const { createToursRouter } = require("./modules/tours/tours.routes");
const { createVoucherRouter } = require("./modules/voucher/voucher.routes");
const { createBookingRouter } = require("./modules/booking/booking.routes");
const { createPaymentRouter } = require("./modules/payment/payment.routes");
const { createAdminRouter } = require("./modules/admin/admin.routes");
const { createAssistantRouter } = require("./modules/ai/assistant.routes");
const { startAutoTunnel, freePortIfOccupied, cleanupTunnel } = require("./modules/tunnel/tunnel.service");

const app = express();

// Middleware toàn cục & Security headers
app.use(cors({ origin: true, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy",
    "default-src 'self' 'unsafe-inline' 'unsafe-eval' https: data: blob:; " +
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; " +
    "font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net data:; " +
    "img-src 'self' https: data: blob: http:; " +
    "connect-src 'self' https: http:; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
});

// 1. SQL Server is the only persistent store; health checks never report a local fallback.
app.get("/api/v1/health/ready", async (req, res) => {
  try {
    const pool = await getSqlServerPool();
    if (!pool) throw new Error(sqlServerService.getLastError() || "SQL Server is unavailable.");
    await validateSqlServerSchema(pool);
    const result = await pool.request().query("SELECT COUNT_BIG(*) AS tours FROM dbo.TOUR");
    res.json({
      status: "ok",
      db: "SQL Server",
      sqlServerConnected: true,
      writesDatabase: "SQL Server",
      tours: Number(result.recordset[0]?.tours || 0),
      catalogMode: "sqlserver"
    });
  } catch (error) {
    res.status(503).json({
      status: "error",
      db: "SQL Server",
      sqlServerConnected: false,
      detail: error.message
    });
  }
});

// 2. Đăng ký các mô-đun nghiệp vụ Backend
app.use(createAuthRouter());
app.use(createToursRouter());
app.use(createVoucherRouter());
app.use(createBookingRouter());
app.use(createAdminRouter());
app.use(createPaymentRouter());
app.use(createAssistantRouter());

// 3. Catch-all guard cho API
app.use("/api/v1", (req, res) => {
  res.status(404).json({ detail: "API endpoint không tồn tại." });
});

// 4. Redirects & Phục vụ Frontend static + Dữ liệu ảnh 3D
app.get("/favicon.ico", (req, res) => res.redirect(307, "/favicon.svg"));
app.get("/admin", (req, res) => res.redirect(307, "/admin.html"));

if (fs.existsSync(THREE_D_DIR)) {
  app.use("/3d-frames", express.static(THREE_D_DIR, { maxAge: "1d" }));
  app.use("/3D Image data", express.static(THREE_D_DIR, { maxAge: "1d" }));
  app.use("/3D%20Image%20data", express.static(THREE_D_DIR, { maxAge: "1d" }));
}

const SQL_TOUR_IMAGES = {
  "korea-seoul-nami.jpg": "luxury-cruise-view.jpg",
  "danang-bana-hoian.jpg": "tour-da-nang.jpg",
  "phuquoc-honthom.jpg": "tour-phu-quoc.jpg",
  "sapa-fansipan.jpg": "tour-sapa.jpg",
  "seoul-autumn.jpg": "hero-bg.png",
  "namsan-tower.jpg": "luxury-cruise-view.jpg",
  "lotte-world.jpg": "hero-bg.png",
  "cau-vang-danang.jpg": "danang.png",
  "hoi-an-den-long.jpg": "tour-hue.jpg",
  "son-tra-linh-ung.jpg": "tour-da-nang.jpg",
  "sunset-town.jpg": "phuquoc.png",
  "cap-treo-hon-thom.jpg": "tour-phu-quoc.jpg",
  "fansipan-peak.jpg": "sapa.png",
  "cat-cat-waterfall.jpg": "tour-sapa.jpg"
};

app.get(["/images/tours/:filename", "/images/gallery/:filename"], (req, res) => {
  const mapped = SQL_TOUR_IMAGES[req.params.filename] || "halong.png";
  const filePath = path.resolve(FRONTEND_DIR, "assets", "images", mapped);
  if (fs.existsSync(filePath)) return res.sendFile(filePath);
  res.sendFile(path.resolve(FRONTEND_DIR, "assets", "images", "halong.png"));
});

if (!fs.existsSync(FRONTEND_DIR)) {
  console.error("Lỗi: Không tìm thấy thư mục Frontend tại", FRONTEND_DIR);
} else {
  app.use("/an-live", express.static(FRONTEND_DIR));
  app.use(express.static(FRONTEND_DIR));
}

// 5. Global Error Handler
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && (err.status === 400 || err.statusCode === 400)) {
    return res.status(400).json({ detail: "Dữ liệu JSON không hợp lệ." });
  }
  if (!res.headersSent) {
    res.status(err.status || err.statusCode || 500).json({ detail: err.message || "Lỗi máy chủ nội bộ." });
  }
});

// 6. Khởi động Server only after SQL Server migrations and readiness checks succeed.
let server = null;
let bookingExpiryTimer = null;
let bookingExpiryRunning = false;

function listenServer() {
  startBookingExpiryWorker();
  server = app.listen(PORT, HOST, () => {
    const addr = server.address();
    const port = addr ? addr.port : PORT;
    const displayHost = HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST;
    console.log("==================================================================");
    console.log("  DELTA TRAVEL 2.0 (MODULAR NODE.JS SERVER) ĐANG CHẠY");
    console.log(`  Trang chủ đặt tour:  http://${displayHost}:${port}/`);
    console.log(`  Cổng quản trị Admin: http://${displayHost}:${port}/admin.html`);
    console.log(`  Kiểm tra hệ thống:  http://${displayHost}:${port}/api/v1/health/ready`);
    console.log("==================================================================");

    startAutoTunnel(port).catch(() => { });
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      if (!retriedPortFree) {
        retriedPortFree = true;
        console.warn(`\n[PORT] Cổng ${PORT} đang bị tiến trình cũ chiếm dụng. Đang tự động giải phóng...`);
        freePortIfOccupied(PORT);
        setTimeout(() => {
          try { server.listen(PORT, HOST); } catch (_) { }
        }, 1000);
        return;
      }
      console.error(`\n❌ LỖI: Cổng ${PORT} đang bị chiếm dụng bởi tiến trình khác.`);
    } else {
      console.error("❌ Lỗi khởi động server:", err.message);
    }
    process.exit(1);
  });
}

function startBookingExpiryWorker() {
  const expireDueBookings = async () => {
    if (bookingExpiryRunning) return;
    bookingExpiryRunning = true;
    try {
      const expiredCount = await sqlServerService.expireUnpaidBookings();
      if (expiredCount > 0) {
        console.info(`[BOOKING EXPIRY] Automatically cancelled ${expiredCount} unpaid expired booking(s).`);
      }
    } catch (error) {
      console.error("[BOOKING EXPIRY] Failed to process expired bookings:", error.message);
    } finally {
      bookingExpiryRunning = false;
    }
  };

  expireDueBookings();
  bookingExpiryTimer = setInterval(expireDueBookings, 15000);
}

initDirectSqlServer()
  .then(listenServer)
  .catch(async err => {
    console.error("[SQL SERVER] Startup migration/connection failed; server was not started:", err.message);
    cleanupTunnel();
    try {
      await sqlServerService.closePool();
    } catch (closeError) {
      console.error("[SQL SERVER] Failed to close connection pool after startup failure:", closeError.message);
    }
    process.exitCode = 1;
  });

function cleanupAndExit() {
  if (bookingExpiryTimer) clearInterval(bookingExpiryTimer);
  cleanupTunnel();
  const closeServer = callback => server ? server.close(callback) : callback();
  closeServer(async () => {
    try {
      await sqlServerService.closePool();
    } catch (error) {
      console.error("[SQL SERVER] Failed to close connection pool during shutdown:", error.message);
    }
    process.exit(0);
  });
}
process.on("SIGINT", cleanupAndExit);
process.on("SIGTERM", cleanupAndExit);
process.on("uncaughtException", (err) => {
  console.error("[FATAL] Uncaught Exception:", err);
});
process.on("unhandledRejection", (reason) => {
  console.error("[FATAL] Unhandled Rejection:", reason);
});

let retriedPortFree = false;

module.exports = {
  app,
  get server() { return server; },
  setSqlServerTestConnection,
  setMailTransportForTest
};
