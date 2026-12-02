const { SQL_SERVER_CONFIG } = require("../config/env");
const { db } = require("./sqlite");
const sqlServerService = require("./sqlserver_sync_service");

let sqlServerPool = null;
let sqlServerVoucherReady = false;

function getRawPool() {
  return sqlServerPool;
}

function setSqlServerTestConnection(pool, ready = false) {
  sqlServerPool = pool;
  if (sqlServerService && typeof sqlServerService.setPool === "function") {
    sqlServerService.setPool(pool);
  }
  sqlServerVoucherReady = Boolean(pool && ready);
}

function sqlServerUnavailableDetail(action) {
  if (!SQL_SERVER_CONFIG.password) {
    return "Chưa cấu hình mật khẩu SQL Server (SQL_SERVER_PASS hoặc DELTA_MSSQL_PASSWORD) trên Render Environment Variables.";
  }
  const lastErr = sqlServerService?.getLastError?.();
  if (lastErr) {
    return `Không thể kết nối máy chủ Microsoft SQL Server để ${action} (${lastErr}).`;
  }
  return `Không thể kết nối máy chủ Microsoft SQL Server để ${action}. Vui lòng thử lại sau ít giây.`;
}

function useSqlServerVouchers() {
  return Boolean(sqlServerPool && sqlServerVoucherReady);
}

async function ensureSqlServerVoucherSchema(pool) {
  if (!pool) return false;
  await pool.request().query(`
    IF NOT EXISTS (SELECT 1 FROM dbo.AUDITLOG WHERE HanhDong = N'VOUCHER_DEF')
    BEGIN
      DECLARE @StartIso VARCHAR(32) = CONVERT(VARCHAR(30), DATEADD(day, -7, SYSUTCDATETIME()), 127) + 'Z';
      DECLARE @EndIso   VARCHAR(32) = CONVERT(VARCHAR(30), DATEADD(day, 180, SYSUTCDATETIME()), 127) + 'Z';
      DECLARE @NowSeed  VARCHAR(32) = CONVERT(VARCHAR(30), SYSUTCDATETIME(), 127) + 'Z';

      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES
      (NULL, N'VOUCHER_DEF', N'DELTA10',
       CONCAT(N'{"code":"DELTA10","name":"Ưu đãi khám phá Miền Bắc","description":"Giảm 10% (tối đa 1.000.000đ) cho tour Miền Bắc đơn từ 2.000.000đ","discountType":"percent","discountValue":10,"maxDiscount":1000000,"minOrderValue":2000000,"scopeType":"region","scopeRegions":["north"],"scopeTourIds":[],"startAt":"', @StartIso, N'","endAt":"', @EndIso, N'","usageLimit":100,"usedCount":0,"perUserLimit":1,"targetAudience":"all","active":true,"createdAt":"', @NowSeed, N'","updatedAt":"', @NowSeed, N'"}'),
       GETDATE()),
      (NULL, N'VOUCHER_DEF', N'HE2026',
       CONCAT(N'{"code":"HE2026","name":"Chào hè biển đảo Miền Trung & Nam","description":"Giảm trực tiếp 500.000đ cho các tour Đà Nẵng, Phú Quốc, Nha Trang, Quy Nhơn, Côn Đảo đơn từ 3.000.000đ","discountType":"fixed","discountValue":500000,"maxDiscount":null,"minOrderValue":3000000,"scopeType":"tours","scopeRegions":[],"scopeTourIds":["2","3","DL-DN02","DL-PQ03","DL-NT12","DL-QN13","DL-CD16"],"startAt":"', @StartIso, N'","endAt":"', @EndIso, N'","usageLimit":50,"usedCount":0,"perUserLimit":1,"targetAudience":"all","active":true,"createdAt":"', @NowSeed, N'","updatedAt":"', @NowSeed, N'"}'),
       GETDATE()),
      (NULL, N'VOUCHER_DEF', N'VIPTOUR',
       CONCAT(N'{"code":"VIPTOUR","name":"Đặc quyền thành viên đăng nhập","description":"Giảm 15% (tối đa 1.500.000đ) cho thành viên đăng nhập đơn từ 5.000.000đ","discountType":"percent","discountValue":15,"maxDiscount":1500000,"minOrderValue":5000000,"scopeType":"all","scopeRegions":[],"scopeTourIds":[],"startAt":"', @StartIso, N'","endAt":"', @EndIso, N'","usageLimit":30,"usedCount":0,"perUserLimit":1,"targetAudience":"logged_in","active":true,"createdAt":"', @NowSeed, N'","updatedAt":"', @NowSeed, N'"}'),
       GETDATE()),
      (NULL, N'VOUCHER_DEF', N'BANMOI',
       CONCAT(N'{"code":"BANMOI","name":"Quà tặng khách hàng mới","description":"Giảm 200.000đ cho khách hàng đặt tour lần đầu đơn từ 1.500.000đ","discountType":"fixed","discountValue":200000,"maxDiscount":null,"minOrderValue":1500000,"scopeType":"all","scopeRegions":[],"scopeTourIds":[],"startAt":"', @StartIso, N'","endAt":"', @EndIso, N'","usageLimit":100,"usedCount":0,"perUserLimit":1,"targetAudience":"new_customer","active":true,"createdAt":"', @NowSeed, N'","updatedAt":"', @NowSeed, N'"}'),
       GETDATE()),
      (NULL, N'VOUCHER_DEF', N'HALONG100K',
       CONCAT(N'{"code":"HALONG100K","name":"Ưu đãi Du Thuyền Hạ Long","description":"Giảm ngay 100.000đ riêng cho tour Vịnh Hạ Long (DL-HL01) đơn từ 1.000.000đ","discountType":"fixed","discountValue":100000,"maxDiscount":null,"minOrderValue":1000000,"scopeType":"tours","scopeRegions":[],"scopeTourIds":["1","DL-HL01"],"startAt":"', @StartIso, N'","endAt":"', @EndIso, N'","usageLimit":50,"usedCount":0,"perUserLimit":2,"targetAudience":"all","active":true,"createdAt":"', @NowSeed, N'","updatedAt":"', @NowSeed, N'"}'),
       GETDATE());
    END;
  `);
  sqlServerVoucherReady = true;
  return true;
}

async function initDirectSqlServer() {
  if (!SQL_SERVER_CONFIG.user || !SQL_SERVER_CONFIG.server || !SQL_SERVER_CONFIG.database) {
    return false;
  }
  if (!SQL_SERVER_CONFIG.password) {
    console.warn("[SQL SERVER] Warning: Missing password! Ensure SQL_SERVER_PASS or DELTA_MSSQL_PASSWORD is set in Render Environment Variables.");
    return false;
  }
  try {
    sqlServerPool = await sqlServerService.getPool();
    if (sqlServerPool) {
      await ensureSqlServerVoucherSchema(sqlServerPool);
      console.log(`[SQL SERVER] Đã kết nối TRỰC TIẾP thành công tới SQL Server (${SQL_SERVER_CONFIG.server}:${SQL_SERVER_CONFIG.port} / ${SQL_SERVER_CONFIG.database}) và kích hoạt hệ thống Voucher!`);
      const result = await sqlServerService.syncAllFromSqlServer(db);
      return Boolean(result?.success);
    }
    return false;
  } catch (err) {
    sqlServerVoucherReady = false;
    console.warn("[SQL SERVER] Optional connection unavailable:", err.name, err.message);
    return false;
  }
}

async function getSqlServerPool(maxRetries = 2) {
  if (sqlServerPool && sqlServerPool.connected !== false && typeof sqlServerPool.request === "function") {
    try {
      await sqlServerPool.request().query("SELECT 1");
      return sqlServerPool;
    } catch (_) {
      sqlServerPool = null;
    }
  }
  if (!SQL_SERVER_CONFIG.password) return null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (sqlServerService && typeof sqlServerService.getPool === "function") {
      try {
        const p = await sqlServerService.getPool(attempt > 0);
        if (p && p.connected !== false && typeof p.request === "function") {
          sqlServerPool = p;
          return p;
        }
      } catch (_) { }
    }
    if (attempt < maxRetries) {
      await new Promise(r => setTimeout(r, 800));
    }
  }
  return null;
}

async function proxySqlServerCatalog(req, res, endpoint, queryKeys = []) {
  const configuredUrl = process.env.THAM_SQLSERVER_CATALOG_API_URL;
  if (!configuredUrl) return false;

  let upstreamUrl;
  try {
    const baseUrl = new URL(configuredUrl);
    if (!["http:", "https:"].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
      throw new TypeError("Invalid catalog API URL");
    }
    upstreamUrl = new URL(endpoint, `${baseUrl.origin}/`);
    for (const key of queryKeys) {
      const value = req.query[key];
      if (typeof value === "string" && value !== "") upstreamUrl.searchParams.set(key, value);
    }
  } catch (error) {
    console.error("Invalid SQL Server catalog API configuration.", error.name);
    res.status(500).json({ detail: "Cấu hình API danh mục SQL Server không hợp lệ." });
    return true;
  }

  try {
    const response = await fetch(upstreamUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (error) {
    console.error("SQL Server catalog API request failed.", error.name);
    res.status(503).json({ detail: "Không thể tải danh mục SQL Server chỉ đọc." });
  }
  return true;
}

async function syncSqlServerCatalogToLocalDb() {
  const pool = await getSqlServerPool();
  if (pool && sqlServerService) {
    try {
      const directResult = await sqlServerService.syncAllFromSqlServer(db);
      if (directResult && directResult.success) {
        return { synced: directResult.count, source: "direct_sqlserver" };
      }
    } catch (e) {
      console.warn("[SYNC] Direct SQL Server sync fallback:", e.message);
    }
  }

  const configuredUrl = process.env.THAM_SQLSERVER_CATALOG_API_URL;
  if (!configuredUrl) return { synced: 0 };

  try {
    const res = await fetch(`${configuredUrl}/api/v1/tours`);
    if (!res.ok) return { synced: 0 };
    const sqlTours = await res.json();
    if (!Array.isArray(sqlTours) || sqlTours.length === 0) return { synced: 0 };

    const imageMap = {
      "1": "assets/images/luxury-cruise-view.jpg",
      "2": "assets/images/tour-da-nang.jpg",
      "3": "assets/images/tour-phu-quoc.jpg",
      "4": "assets/images/tour-sapa.jpg"
    };
    const regionMap = { "1": "north", "2": "central", "3": "south", "4": "north" };
    const sqlIds = [];
    const now = new Date().toISOString();

    for (const st of sqlTours) {
      const tourId = String(st.id);
      sqlIds.push(tourId);
      const title = st.title;
      const slug = st.slug || ("tour-" + tourId);
      const region = regionMap[tourId] || (st.region === "bac" ? "north" : st.region === "trung" ? "central" : st.region === "nam" ? "south" : "north");
      const duration = st.itinerarySummary ? st.itinerarySummary.split("|")[0].trim() : "3N2Đ";
      const price = Number(st.price) || 0;
      const originalPrice = Number(st.originalPrice) || Math.round(price * 1.15);
      const chosenImage = imageMap[tourId] || "assets/images/halong.png";
      const imagesJson = JSON.stringify([chosenImage]);
      const departure = st.category || "Hà Nội / TP.HCM";
      const transport = "Xe du lịch / Máy bay";
      const description = st.description || "";

      db.prepare(`
        INSERT INTO tours (id, slug, title, region, duration, price, original_price, image, departure, transport, flash_sale, description, itinerary_json, active, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, '[]', 1, ?)
        ON CONFLICT(id) DO UPDATE SET
          slug = excluded.slug, title = excluded.title, region = excluded.region, duration = excluded.duration,
          price = excluded.price, original_price = excluded.original_price, image = excluded.image,
          departure = excluded.departure, transport = excluded.transport, description = excluded.description,
          active = 1, updated_at = excluded.updated_at
      `).run(tourId, slug, title, region, duration, price, originalPrice, imagesJson, departure, transport, description, now);

      try {
        const sRes = await fetch(`${configuredUrl}/api/v1/tours/${encodeURIComponent(tourId)}/schedules`);
        if (sRes.ok) {
          const schedList = await sRes.json();
          for (const s of schedList) {
            const sid = "SCHED-" + s.id;
            const depAt = s.departureAt ? new Date(s.departureAt).toISOString() : now;
            const total = Number(s.totalSeats) || 25;
            const reserved = total - (Number(s.availableSeats) || 0);
            const active = s.active ? 1 : 0;
            db.prepare(`
              INSERT INTO schedules (id, tour_id, departure_at, total_seats, reserved_seats, active)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                tour_id = excluded.tour_id, departure_at = excluded.departure_at,
                total_seats = excluded.total_seats, reserved_seats = excluded.reserved_seats, active = excluded.active
            `).run(sid, tourId, depAt, total, reserved, active);
          }
        }
      } catch (_) { }

      try {
        const iRes = await fetch(`${configuredUrl}/api/v1/tours/${encodeURIComponent(tourId)}/itinerary`);
        if (iRes.ok) {
          const itinList = await iRes.json();
          db.prepare("DELETE FROM itinerary_items WHERE tour_id = ?").run(tourId);
          const insertItin = db.prepare(`
            INSERT INTO itinerary_items (id, tour_id, day_number, sequence, category, title, description, location, start_time)
            VALUES (?, ?, ?, ?, 'sightseeing', ?, ?, ?, '08:00')
          `);
          itinList.forEach((item, idx) => {
            const dayNum = item.dayNumber || item.day || (idx + 1);
            insertItin.run(`ITIN-${tourId}-${dayNum}-${idx + 1}`, tourId, dayNum, idx + 1, item.title || "", item.description || "", item.meals || "");
          });
        }
      } catch (_) { }
    }

    if (sqlIds.length > 0) {
      const placeholders = sqlIds.map(() => "?").join(",");
      db.prepare(`UPDATE tours SET active = 0 WHERE id NOT IN (${placeholders})`).run(...sqlIds);
    }

    console.log(`[SQLSERVER SYNC] Đã đồng bộ thành công ${sqlTours.length} tour từ SQL Server vào hệ thống Admin & Khách hàng.`);
    return { synced: sqlTours.length, tourIds: sqlIds };
  } catch (err) {
    console.error("[SQLSERVER SYNC] Lỗi đồng bộ SQL Server:", err.message);
    return { synced: 0, error: err.message };
  }
}

module.exports = {
  sqlServerService,
  getRawPool,
  setSqlServerTestConnection,
  sqlServerUnavailableDetail,
  useSqlServerVouchers,
  ensureSqlServerVoucherSchema,
  initDirectSqlServer,
  getSqlServerPool,
  proxySqlServerCatalog,
  syncSqlServerCatalogToLocalDb
};
