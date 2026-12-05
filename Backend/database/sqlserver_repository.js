const mssql = require("mssql");
const sqlServerService = require("./sqlserver_sync_service");
const { ensureBookingSchema } = require("./sqlserver");

const TOUR_CODES = new Map([
  [1, "DL-HL01"], [2, "DL-DN02"], [3, "DL-PQ03"], [4, "DL-SP05"],
  [7, "DL-DL04"], [9, "DL-MT06"], [10, "DL-NB07"], [11, "DL-HG08"],
  [12, "DL-CB09"], [13, "DL-MC10"], [14, "DL-HU11"], [15, "DL-NT12"],
  [16, "DL-QN13"], [17, "DL-PY14"], [18, "DL-TN15"], [19, "DL-CD16"]
]);
const TOUR_COLUMNS = `
  t.MaTour, t.MaDanhMuc, t.TenTour, t.LichTrinhTongQuan, t.MoTaChiTiet,
  t.GiaKhuyenNghi, t.HinhAnhDaiDien, t.TrangThai
`;
const BOOKING_COLUMNS = `
  b.MaDatTour, b.BookingId, b.Reference, b.MaKhachHang, b.MaChuyen,
  b.TourTitleSnapshot, b.CustomerName, b.CustomerPhone, b.CustomerEmail, b.Note,
  b.Adults, b.Children, b.Infants, b.SoLuongKhach, b.SubtotalPrice, b.DiscountAmount,
  b.VoucherCode, b.VoucherName, b.TongTien, b.TrangThaiDat, b.TrangThaiThanhToan,
  b.PaymentEvidence, b.PaymentConfirmedAt, b.CancellationReason, b.ExpiresAt,
  b.NgayDat, b.UpdatedAt, b.IdempotencyKey, b.PayloadFingerprint
`;

async function getPool() {
  const pool = await sqlServerService.getPool();
  if (!pool) {
    throw new Error(sqlServerService.getLastError() || "SQL Server is unavailable.");
  }
  await ensureBookingSchema(pool);
  return pool;
}

function userFromRow(row) {
  if (!row) return null;
  return {
    id: String(row.MaNguoiDung),
    full_name: row.HoTen,
    email: String(row.Email || "").trim().toLowerCase(),
    phone: String(row.SoDienThoai || "").trim(),
    password_hash: row.MatKhau,
    role: /admin|quan\s*tri/i.test(String(row.VaiTro || "")) ? "ADMIN" : "CUSTOMER",
    active: row.TrangThai === true || row.TrangThai === 1,
    avatar: row.Avatar || null,
    created_at: row.NgayTao,
    total_bookings: Number(row.TotalBookings || 0)
  };
}

function mapTourId(maTour, code) {
  if (code) return String(code);
  return TOUR_CODES.get(Number(maTour)) || String(maTour);
}

function parseJsonRows(value, fieldName) {
  const rows = value ? JSON.parse(value) : [];
  if (!Array.isArray(rows)) throw new TypeError(`SQL Server returned invalid ${fieldName} JSON.`);
  return rows;
}

function tourFromRow(row) {
  if (!row) return null;
  const id = mapTourId(row.MaTour, row.TourCode);
  const images = Array.isArray(row.Images) ? row.Images : [];
  const primaryImage = row.HinhAnhDaiDien || images[0] || "";
  const summary = String(row.LichTrinhTongQuan || "").split("|").map(part => part.trim());
  const itinerary = row.ItineraryJson || "[]";
  const tour = {
    id,
    sql_id: Number(row.MaTour),
    slug: row.Slug || `tour-${id.toLowerCase()}`,
    title: row.TenTour,
    region: row.Region || "north",
    duration: row.Duration || summary[0] || "3N2Đ",
    departure: row.Departure || summary[1] || "Hà Nội / TP.HCM",
    transport: row.Transport || summary[2] || "Xe du lịch",
    image: JSON.stringify(images.length ? images : [primaryImage].filter(Boolean)),
    description: row.MoTaChiTiet || "",
    itinerary_json: itinerary,
    price: Number(row.GiaKhuyenNghi) || 0,
    original_price: Number(row.OriginalPrice || row.GiaKhuyenNghi) || 0,
    flash_sale: Boolean(row.FlashSale),
    badge: row.Badge || "",
    inclusions_json: row.InclusionsJson || "[]",
    exclusions_json: row.ExclusionsJson || "[]",
    terms_json: row.TermsJson || "[]",
    active: Boolean(row.TrangThai),
    updated_at: row.UpdatedAt || null
  };
  if (Object.hasOwn(row, "ScheduleRows")) {
    tour.preloaded_schedules = parseJsonRows(row.ScheduleRows, "schedule")
      .map(schedule => scheduleFromRow(schedule, id));
  }
  if (Object.hasOwn(row, "ItineraryRows")) {
    tour.preloaded_itinerary = parseJsonRows(row.ItineraryRows, "itinerary");
  }
  return tour;
}

function scheduleFromRow(row, tourId) {
  if (!row) return null;
  return {
    id: `SCHED-${row.MaChuyen}`,
    sql_id: Number(row.MaChuyen),
    tour_id: tourId || mapTourId(row.MaTour, row.TourCode),
    departure_at: row.NgayKhoiHanh,
    total_seats: Number(row.SoChoToiDa),
    reserved_seats: Number(row.SoChoDaDat || 0),
    active: row.TrangThaiChuyen === "Mở bán"
  };
}

function bookingStatus(row) {
  if (row.RefundPending) return "REFUND_PENDING";
  if (row.Refunded) return "REFUNDED";
  if (row.TrangThaiDat === "Đã hủy") {
    return row.TrangThaiThanhToan === "Đã thanh toán" ? "CANCELLED" : "CANCELLED";
  }
  if (row.TrangThaiDat === "Đã hoàn thành") return "COMPLETED";
  if (row.TrangThaiThanhToan === "Đã thanh toán") return "PAID";
  if (row.TrangThaiDat === "Đã xác nhận") return "CONFIRMED";
  return "PENDING_PAYMENT";
}

function bookingFromRow(row) {
  if (!row) return null;
  const status = bookingStatus(row);
  return {
    id: row.BookingId || String(row.MaDatTour),
    sql_id: Number(row.MaDatTour),
    reference: row.Reference || `BK${String(row.MaDatTour).padStart(10, "0")}`,
    user_id: String(row.MaKhachHang),
    schedule_id: `SCHED-${row.MaChuyen}`,
    tour_id: mapTourId(row.MaTour, row.TourCode),
    tour_title: row.TourTitleSnapshot || row.TenTour || "",
    customer_name: row.CustomerName || row.UserName || "",
    customer_phone: row.CustomerPhone || row.UserPhone || "",
    customer_email: row.CustomerEmail || row.UserEmail || "",
    note: row.Note || "",
    adults: Number(row.Adults || row.SoLuongKhach || 1),
    children: Number(row.Children || 0),
    infants: Number(row.Infants || 0),
    seats_held: Number(row.SoLuongKhach || 0),
    unit_price: Number(row.GiaThucTe || 0),
    subtotal_price: Number(row.SubtotalPrice || row.TongTien || 0),
    discount_amount: Number(row.DiscountAmount || 0),
    voucher_code: row.VoucherCode || null,
    voucher_name: row.VoucherName || null,
    total_price: Number(row.TongTien || 0),
    status,
    expires_at: row.ExpiresAt || row.NgayDat,
    created_at: row.NgayDat,
    updated_at: row.UpdatedAt || row.NgayDat,
    payment_evidence: row.PaymentEvidence || null,
    payment_confirmed_at: row.PaymentConfirmedAt || null,
    cancellation_reason: row.CancellationReason || null,
    schedule_departure_at: row.NgayKhoiHanh || null,
    idempotency_key: row.IdempotencyKey || null,
    payload_fingerprint: row.PayloadFingerprint || null
  };
}

async function findUserByIdentifier(identifier) {
  const rawIdentifier = String(identifier || "").trim();
  const clean = rawIdentifier.toLowerCase();
  const phoneIdentifier = /^0[35789]\d{8}$/.test(rawIdentifier) ? rawIdentifier : "";
  if (phoneIdentifier) {
    const phoneMatches = await findUsersByPhone(phoneIdentifier);
    return phoneMatches.length === 1 ? phoneMatches[0] : null;
  }

  const req = (await getPool()).request();
  req.input("email", mssql.VarChar(100), clean);
  const result = await req.query(`
    SELECT TOP (1) u.MaNguoiDung, u.HoTen, u.Email, u.SoDienThoai, u.MatKhau, u.VaiTro,
                  u.TrangThai, u.NgayTao,
                  (SELECT COUNT_BIG(*) FROM dbo.DATTOUR b WHERE b.MaKhachHang = u.MaNguoiDung) AS TotalBookings
    FROM dbo.NGUOIDUNG
    AS u
    WHERE LOWER(u.Email) = @email
    ORDER BY u.MaNguoiDung DESC
  `);
  return userFromRow(result.recordset[0]);
}

async function getUserById(id) {
  const req = (await getPool()).request();
  req.input("id", mssql.Int, Number(id));
  const result = await req.query(`
    SELECT u.MaNguoiDung, u.HoTen, u.Email, u.SoDienThoai, u.MatKhau, u.VaiTro,
           u.TrangThai, u.NgayTao,
           (SELECT COUNT_BIG(*) FROM dbo.DATTOUR b WHERE b.MaKhachHang = u.MaNguoiDung) AS TotalBookings
    FROM dbo.NGUOIDUNG AS u WHERE u.MaNguoiDung = @id
  `);
  return userFromRow(result.recordset[0]);
}

async function getUserBookingCount(id) {
  const req = (await getPool()).request();
  req.input("id", mssql.Int, Number(id));
  const result = await req.query("SELECT COUNT_BIG(*) AS total FROM dbo.DATTOUR WHERE MaKhachHang = @id");
  return Number(result.recordset[0]?.total || 0);
}

async function saveSession({ tokenHash, userId, csrfHash, expiresAt }) {
  const req = (await getPool()).request();
  req.input("token", mssql.VarChar(64), tokenHash);
  req.input("userId", mssql.Int, Number(userId));
  req.input("csrf", mssql.VarChar(64), csrfHash);
  req.input("expires", mssql.DateTime2, new Date(expiresAt));
  await req.query(`
    INSERT INTO dbo.API_PHIENDANGNHAP (TokenHash, MaNguoiDung, CsrfHash, HetHan)
    VALUES (@token, @userId, @csrf, @expires)
  `);
}

async function getSessionUser(tokenHash) {
  const req = (await getPool()).request();
  req.input("token", mssql.VarChar(64), tokenHash);
  const result = await req.query(`
    SELECT s.TokenHash, s.CsrfHash, s.HetHan, u.MaNguoiDung, u.HoTen, u.Email,
           u.SoDienThoai, u.MatKhau, u.VaiTro, u.TrangThai, u.NgayTao
    FROM dbo.API_PHIENDANGNHAP AS s
    JOIN dbo.NGUOIDUNG AS u ON u.MaNguoiDung = s.MaNguoiDung
    WHERE s.TokenHash = @token AND s.HetHan > SYSUTCDATETIME() AND u.TrangThai = 1
  `);
  const row = result.recordset[0];
  return row ? { ...userFromRow(row), token_hash: row.TokenHash, csrf_hash: row.CsrfHash, expires_at: row.HetHan } : null;
}

async function deleteSession(tokenHash) {
  const req = (await getPool()).request();
  req.input("token", mssql.VarChar(64), tokenHash);
  await req.query("DELETE FROM dbo.API_PHIENDANGNHAP WHERE TokenHash = @token");
}

async function getTourById(tourId, activeOnly = false, { includeSchedules = false, includeItinerary = false } = {}) {
  const pool = await getPool();
  const maTour = await sqlServerService.resolveMaTour(pool, tourId);
  if (!maTour) return null;
  const req = pool.request();
  req.input("id", mssql.Int, maTour);
  const relatedColumns = [];
  if (includeSchedules) {
    relatedColumns.push(`(
      SELECT c.MaChuyen, c.MaTour, c.NgayKhoiHanh, c.SoChoToiDa,
             c.SoChoDaDat, c.TrangThaiChuyen
      FROM dbo.CHUYENKHOIHANH AS c
      WHERE c.MaTour = t.MaTour AND c.TrangThaiChuyen = N'Mở bán'
      ORDER BY c.NgayKhoiHanh
      FOR JSON PATH
    ) AS ScheduleRows`);
  }
  if (includeItinerary) {
    relatedColumns.push(`(
      SELECT NgayThu AS day_number,
             ROW_NUMBER() OVER (PARTITION BY MaTour, NgayThu ORDER BY MaLichTrinh) AS sequence,
             N'activity' AS category,
             TieuDeNgay AS title, TieuDeNgay AS day_title,
             NoiDungChiTiet AS description, CAST(1 AS BIT) AS is_day_summary,
             CAST(N'' AS NVARCHAR(180)) AS location, CAST(NULL AS TIME) AS start_time
      FROM dbo.LICH_TRINH_DETAIL
      WHERE MaTour = t.MaTour
      ORDER BY NgayThu, MaLichTrinh
      FOR JSON PATH
    ) AS ItineraryRows`);
  }
  const result = await req.query(`
    SELECT ${TOUR_COLUMNS}, (
      SELECT h.DuongDanAnh AS url
      FROM dbo.HINHANH_TOUR AS h
      WHERE h.MaTour = t.MaTour
      ORDER BY h.MaHinhAnh
      FOR JSON PATH
    ) AS ImageRows${relatedColumns.length ? `, ${relatedColumns.join(", ")}` : ""}
    FROM dbo.TOUR AS t
    WHERE t.MaTour = @id ${activeOnly ? "AND t.TrangThai = 1" : ""}
  `);
  const row = result.recordset[0];
  if (!row) return null;
  row.Images = parseJsonRows(row.ImageRows, "image").map(item => item.url);
  return tourFromRow(row);
}

async function listTours({ activeOnly = false, includeSchedules = false, includeItinerary = false } = {}) {
  const pool = await getPool();
  const relatedColumns = [];
  if (includeSchedules) {
    relatedColumns.push(`(
      SELECT c.MaChuyen, c.MaTour, c.NgayKhoiHanh, c.SoChoToiDa,
             c.SoChoDaDat, c.TrangThaiChuyen
      FROM dbo.CHUYENKHOIHANH AS c
      WHERE c.MaTour = t.MaTour AND c.TrangThaiChuyen = N'Mở bán'
      ORDER BY c.NgayKhoiHanh
      FOR JSON PATH
    ) AS ScheduleRows`);
  }
  if (includeItinerary) {
    relatedColumns.push(`(
      SELECT NgayThu AS day_number,
             ROW_NUMBER() OVER (PARTITION BY MaTour, NgayThu ORDER BY MaLichTrinh) AS sequence,
             N'activity' AS category,
             TieuDeNgay AS title, TieuDeNgay AS day_title,
             NoiDungChiTiet AS description, CAST(1 AS BIT) AS is_day_summary,
             CAST(N'' AS NVARCHAR(180)) AS location, CAST(NULL AS TIME) AS start_time
      FROM dbo.LICH_TRINH_DETAIL
      WHERE MaTour = t.MaTour
      ORDER BY NgayThu, MaLichTrinh
      FOR JSON PATH
    ) AS ItineraryRows`);
  }
  const result = await pool.request().query(`
    SELECT ${TOUR_COLUMNS}, (
      SELECT h.DuongDanAnh AS url
      FROM dbo.HINHANH_TOUR AS h
      WHERE h.MaTour = t.MaTour
      ORDER BY h.MaHinhAnh
      FOR JSON PATH
    ) AS ImageRows${relatedColumns.length ? `, ${relatedColumns.join(", ")}` : ""}
    FROM dbo.TOUR AS t
    ${activeOnly ? "WHERE t.TrangThai = 1" : ""}
    ORDER BY t.TrangThai DESC, t.MaTour
  `);
  return result.recordset.map(row => {
    row.Images = parseJsonRows(row.ImageRows, "image").map(item => item.url);
    return tourFromRow(row);
  });
}

async function getScheduleById(scheduleId, activeOnly = false) {
  const pool = await getPool();
  const maChuyen = await sqlServerService.resolveMaChuyen(pool, scheduleId);
  if (!maChuyen) return null;
  const req = pool.request();
  req.input("id", mssql.Int, maChuyen);
  const result = await req.query(`
    SELECT c.MaChuyen, c.MaTour, c.NgayKhoiHanh,
           c.GiaThucTe, c.SoChoToiDa, c.SoChoDaDat, c.TrangThaiChuyen
    FROM dbo.CHUYENKHOIHANH AS c JOIN dbo.TOUR AS t ON t.MaTour = c.MaTour
    WHERE c.MaChuyen = @id ${activeOnly ? "AND c.TrangThaiChuyen = N'Mở bán'" : ""}
  `);
  return scheduleFromRow(result.recordset[0]);
}

async function listSchedules(tourId = null, activeOnly = false) {
  const pool = await getPool();
  const req = pool.request();
  let where = "";
  if (tourId) {
    const maTour = await sqlServerService.resolveMaTour(pool, tourId);
    if (!maTour) return [];
    req.input("tourId", mssql.Int, maTour);
    where += " AND c.MaTour = @tourId";
  }
  if (activeOnly) where += " AND c.TrangThaiChuyen = N'Mở bán'";
  const result = await req.query(`
    SELECT c.MaChuyen, c.MaTour, c.NgayKhoiHanh,
           c.GiaThucTe, c.SoChoToiDa, c.SoChoDaDat, c.TrangThaiChuyen
    FROM dbo.CHUYENKHOIHANH AS c JOIN dbo.TOUR AS t ON t.MaTour = c.MaTour
    WHERE 1 = 1 ${where}
    ORDER BY c.NgayKhoiHanh
  `);
  return result.recordset.map(row => scheduleFromRow(row, tourId || undefined));
}

async function listItinerary(tourId) {
  const pool = await getPool();
  const maTour = await sqlServerService.resolveMaTour(pool, tourId);
  if (!maTour) return [];
  const req = pool.request();
  req.input("id", mssql.Int, maTour);
  const result = await req.query(`
    SELECT NgayThu AS day_number,
           ROW_NUMBER() OVER (PARTITION BY MaTour, NgayThu ORDER BY MaLichTrinh) AS sequence,
           N'activity' AS category,
           TieuDeNgay AS title, NoiDungChiTiet AS description,
           CAST(N'' AS NVARCHAR(180)) AS location, CAST(NULL AS TIME) AS start_time
    FROM dbo.LICH_TRINH_DETAIL
    WHERE MaTour = @id ORDER BY NgayThu, MaLichTrinh
  `);
  return result.recordset;
}

async function getTourDetails(tourId, preloadedItinerary = null) {
  const pool = await getPool();
  const maTour = await sqlServerService.resolveMaTour(pool, tourId);
  const req = pool.request();
  req.input("externalId", mssql.NVarChar(100), `%"tourId":"${String(tourId)}"%`);
  req.input("numericId", mssql.NVarChar(100), `%"maTour":${Number(maTour) || -1}%`);
  const result = await req.query(`
    SELECT TOP (1) DuLieuMoi
    FROM dbo.AUDITLOG
    WHERE HanhDong IN (N'ADMIN_REPLACE_TOUR_DETAILS', N'ADMIN_CREATE_TOUR', N'ADMIN_UPDATE_TOUR')
      AND (DuLieuMoi LIKE @externalId OR DuLieuMoi LIKE @numericId)
    ORDER BY MaLog DESC
  `);
  let auditDetails = {};
  try {
    auditDetails = JSON.parse(result.recordset[0]?.DuLieuMoi || "{}");
  } catch (error) {
    console.warn("[SQL SERVER] Stored tour details are invalid JSON:", error.message);
  }

  const rawItinerary = Array.isArray(auditDetails.structured_itinerary)
    ? auditDetails.structured_itinerary
    : Array.isArray(auditDetails.itinerary) ? auditDetails.itinerary : null;
  const itinerary = rawItinerary
    ? rawItinerary.map(item => {
        if (Array.isArray(item.activities)) {
          return {
            day: Number(item.day || item.day_number || 1),
            title: item.title || "",
            activities: item.activities.map(activity => typeof activity === "string" ? {
              title: "",
              description: activity,
              category: "activity"
            } : ({
              title: activity.title || "",
              description: activity.description || "",
              location: activity.location || "",
              category: activity.category || "activity",
              startTime: activity.startTime || activity.start_time || ""
            }))
          };
        }
        if (item.morning || item.afternoon || item.evening) {
          return {
            day: Number(item.day || item.day_number || 1),
            title: item.title || "",
            activities: ["morning", "afternoon", "evening"]
              .filter(period => item[period])
              .map(period => ({
                title: "",
                description: item[period],
                category: item[`${period}Category`] || "activity"
              }))
          };
        }
        return {
            day_number: Number(item.day_number || item.day || 1),
            sequence: Number(item.sequence || 1),
            category: item.category || "activity",
            day_title: item.day_title || item.dayTitle || "",
            title: item.title || "",
            description: item.description || "",
            is_day_summary: Boolean(item.is_day_summary),
            location: item.location || "",
            start_time: item.start_time || item.startTime || null
          };
      })
    : preloadedItinerary || await listItinerary(tourId);
  return {
    costItems: Array.isArray(auditDetails.cost_items) ? auditDetails.cost_items : [],
    itinerary
  };
}

async function getBookingById(identifier) {
  const req = (await getPool()).request();
  req.input("identifier", mssql.NVarChar(100), String(identifier));
  const result = await req.query(`
    SELECT TOP (1) ${BOOKING_COLUMNS}, c.MaTour, c.NgayKhoiHanh, c.GiaThucTe,
           t.TenTour, u.HoTen AS UserName, u.SoDienThoai AS UserPhone, u.Email AS UserEmail,
           CASE WHEN EXISTS (
             SELECT 1 FROM dbo.YEUCAU_HOANTIEN_DOILICH r
             WHERE r.MaDatTour = b.MaDatTour AND r.TrangThai = N'CHO_DUYET'
           ) THEN 1 ELSE 0 END AS RefundPending,
           CASE WHEN EXISTS (
             SELECT 1 FROM dbo.HOANTIEN h
             WHERE h.MaDatTour = b.MaDatTour AND h.TrangThai = N'DA_HOAN'
           ) AND b.TrangThaiThanhToan = N'Đã hoàn tiền' THEN 1 ELSE 0 END AS Refunded
    FROM dbo.DATTOUR AS b
    JOIN dbo.CHUYENKHOIHANH AS c ON c.MaChuyen = b.MaChuyen
    JOIN dbo.TOUR AS t ON t.MaTour = c.MaTour
    JOIN dbo.NGUOIDUNG AS u ON u.MaNguoiDung = b.MaKhachHang
    WHERE b.BookingId = @identifier OR b.Reference = @identifier
       OR b.MaDatTour = TRY_CONVERT(INT, @identifier)
  `);
  return bookingFromRow(result.recordset[0]);
}

async function getBookingByIdempotency(userId, key) {
  const req = (await getPool()).request();
  req.input("userId", mssql.Int, Number(userId));
  req.input("key", mssql.NVarChar(100), String(key));
  const result = await req.query(`
    SELECT TOP (1) ${BOOKING_COLUMNS}, c.MaTour, c.NgayKhoiHanh, c.GiaThucTe,
           t.TenTour, u.HoTen AS UserName, u.SoDienThoai AS UserPhone, u.Email AS UserEmail,
           CASE WHEN EXISTS (
             SELECT 1 FROM dbo.YEUCAU_HOANTIEN_DOILICH r
             WHERE r.MaDatTour = b.MaDatTour AND r.TrangThai = N'CHO_DUYET'
           ) THEN 1 ELSE 0 END AS RefundPending,
           CASE WHEN EXISTS (
             SELECT 1 FROM dbo.HOANTIEN h
             WHERE h.MaDatTour = b.MaDatTour AND h.TrangThai = N'DA_HOAN'
           ) AND b.TrangThaiThanhToan = N'Đã hoàn tiền' THEN 1 ELSE 0 END AS Refunded
    FROM dbo.DATTOUR AS b
    JOIN dbo.CHUYENKHOIHANH AS c ON c.MaChuyen = b.MaChuyen
    JOIN dbo.TOUR AS t ON t.MaTour = c.MaTour
    JOIN dbo.NGUOIDUNG AS u ON u.MaNguoiDung = b.MaKhachHang
    WHERE b.MaKhachHang = @userId AND b.IdempotencyKey = @key
  `);
  return bookingFromRow(result.recordset[0]);
}

async function listBookings(userId = null, limit = 100) {
  const req = (await getPool()).request();
  req.input("limit", mssql.Int, Math.max(1, Math.min(500, Number(limit) || 100)));
  let where = "";
  if (userId !== null && userId !== undefined) {
    req.input("userId", mssql.Int, Number(userId));
    where = "WHERE b.MaKhachHang = @userId";
  }
  const result = await req.query(`
    SELECT TOP (@limit) ${BOOKING_COLUMNS}, c.MaTour, c.NgayKhoiHanh, c.GiaThucTe,
           t.TenTour, u.HoTen AS UserName, u.SoDienThoai AS UserPhone, u.Email AS UserEmail,
           CASE WHEN EXISTS (
             SELECT 1 FROM dbo.YEUCAU_HOANTIEN_DOILICH r
             WHERE r.MaDatTour = b.MaDatTour AND r.TrangThai = N'CHO_DUYET'
           ) THEN 1 ELSE 0 END AS RefundPending,
           CASE WHEN EXISTS (
             SELECT 1 FROM dbo.HOANTIEN h
             WHERE h.MaDatTour = b.MaDatTour AND h.TrangThai = N'DA_HOAN'
           ) AND b.TrangThaiThanhToan = N'Đã hoàn tiền' THEN 1 ELSE 0 END AS Refunded
    FROM dbo.DATTOUR AS b
    JOIN dbo.CHUYENKHOIHANH AS c ON c.MaChuyen = b.MaChuyen
    JOIN dbo.TOUR AS t ON t.MaTour = c.MaTour
    JOIN dbo.NGUOIDUNG AS u ON u.MaNguoiDung = b.MaKhachHang
    ${where}
    ORDER BY b.NgayDat DESC, b.MaDatTour DESC
  `);
  return result.recordset.map(bookingFromRow);
}

async function updatePaymentEvidence(identifier, evidence) {
  const req = (await getPool()).request();
  req.input("identifier", mssql.NVarChar(100), String(identifier));
  req.input("evidence", mssql.NVarChar(250), String(evidence).slice(0, 250));
  const result = await req.query(`
    UPDATE dbo.DATTOUR
    SET PaymentEvidence = @evidence, UpdatedAt = SYSUTCDATETIME()
    WHERE BookingId = @identifier OR Reference = @identifier
       OR MaDatTour = TRY_CONVERT(INT, @identifier)
  `);
  return result.rowsAffected[0] > 0;
}

function refundFromRow(row) {
  if (!row) return null;
  return {
    request_id: Number(row.MaYeuCau),
    booking_id: row.BookingId || String(row.MaDatTour),
    booking_reference: row.Reference,
    user_id: String(row.MaNguoiDung),
    amount: Number(row.SoTienYeuCauHoan || 0),
    status: row.TrangThai,
    bank_bin: row.BankBin || "",
    bank_name: row.BankName || "",
    account_number: row.AccountNumber || "",
    account_name: row.AccountName || "",
    refund_reference: row.RefundReference || "",
    transaction_id: row.MaGiaoDichHoan || null
  };
}

async function getRefundByReference(refundReference) {
  const req = (await getPool()).request();
  req.input("refundReference", mssql.VarChar(30), String(refundReference || ""));
  const result = await req.query(`
    SELECT TOP (1) r.MaYeuCau, r.MaDatTour, r.MaNguoiDung, r.SoTienYeuCauHoan,
           r.TrangThai, r.BankBin, r.BankName, r.AccountNumber, r.AccountName,
           r.RefundReference, b.BookingId, b.Reference, h.MaGiaoDichHoan
    FROM dbo.YEUCAU_HOANTIEN_DOILICH AS r
    JOIN dbo.DATTOUR AS b ON b.MaDatTour = r.MaDatTour
    LEFT JOIN dbo.HOANTIEN AS h ON h.MaYeuCau = r.MaYeuCau AND h.TrangThai = N'DA_HOAN'
    WHERE r.RefundReference = @refundReference AND r.LoaiYeuCau = N'HOAN_TIEN'
    ORDER BY r.NgayTao DESC
  `);
  return refundFromRow(result.recordset[0]);
}

async function getPendingRefundByBooking(identifier) {
  const req = (await getPool()).request();
  req.input("identifier", mssql.NVarChar(100), String(identifier || ""));
  const result = await req.query(`
    SELECT TOP (1) r.MaYeuCau, r.MaDatTour, r.MaNguoiDung, r.SoTienYeuCauHoan,
           r.TrangThai, r.BankBin, r.BankName, r.AccountNumber, r.AccountName,
           r.RefundReference, b.BookingId, b.Reference, h.MaGiaoDichHoan
    FROM dbo.YEUCAU_HOANTIEN_DOILICH AS r
    JOIN dbo.DATTOUR AS b ON b.MaDatTour = r.MaDatTour
    LEFT JOIN dbo.HOANTIEN AS h ON h.MaYeuCau = r.MaYeuCau AND h.TrangThai = N'DA_HOAN'
    WHERE (b.BookingId = @identifier OR b.Reference = @identifier
       OR b.MaDatTour = TRY_CONVERT(INT, @identifier))
      AND r.LoaiYeuCau = N'HOAN_TIEN' AND r.TrangThai = N'CHO_DUYET'
    ORDER BY r.NgayTao DESC
  `);
  return refundFromRow(result.recordset[0]);
}

async function updateUser(userId, { fullName, phone, passwordHash, active } = {}) {
  const req = (await getPool()).request();
  req.input("id", mssql.Int, Number(userId));
  req.input("name", mssql.NVarChar(100), fullName ?? null);
  req.input("phone", mssql.VarChar(15), phone ?? null);
  req.input("password", mssql.VarChar(255), passwordHash ?? null);
  req.input("active", mssql.Bit, active == null ? null : Boolean(active));
  await req.query(`
    UPDATE dbo.NGUOIDUNG
    SET HoTen = COALESCE(@name, HoTen),
        SoDienThoai = COALESCE(@phone, SoDienThoai),
        MatKhau = COALESCE(@password, MatKhau),
        TrangThai = COALESCE(@active, TrangThai)
    WHERE MaNguoiDung = @id
  `);
  return getUserById(userId);
}

async function getUserByPhone(phone) {
  const matches = await findUsersByPhone(phone);
  return matches.length === 1 ? matches[0] : null;
}

async function findUsersByPhone(phone) {
  const req = (await getPool()).request();
  req.input("phone", mssql.VarChar(15), String(phone || "").trim());
  const result = await req.query(`
    SELECT TOP (2) u.MaNguoiDung, u.HoTen, u.Email, u.SoDienThoai, u.MatKhau, u.VaiTro,
           u.TrangThai, u.NgayTao,
           (SELECT COUNT_BIG(*) FROM dbo.DATTOUR b WHERE b.MaKhachHang = u.MaNguoiDung) AS TotalBookings
    FROM dbo.NGUOIDUNG AS u WHERE u.SoDienThoai = @phone
    ORDER BY u.MaNguoiDung DESC
  `);
  return result.recordset.map(userFromRow);
}

async function createUser({ fullName, email, phone, passwordHash, role = "CUSTOMER" }) {
  const req = (await getPool()).request();
  req.input("name", mssql.NVarChar(100), fullName);
  req.input("email", mssql.VarChar(100), String(email).trim().toLowerCase());
  req.input("phone", mssql.VarChar(15), phone);
  req.input("password", mssql.VarChar(255), passwordHash);
  req.input("role", mssql.NVarChar(30), role);
  const result = await req.query(`
    INSERT INTO dbo.NGUOIDUNG (HoTen, Email, SoDienThoai, MatKhau, VaiTro, TrangThai)
    OUTPUT INSERTED.MaNguoiDung
    VALUES (@name, @email, @phone, @password, @role, 1)
  `);
  return getUserById(result.recordset[0].MaNguoiDung);
}

async function listFavorites(userId) {
  const req = (await getPool()).request();
  req.input("userId", mssql.Int, Number(userId));
  const result = await req.query(`
    SELECT t.MaTour
    FROM dbo.TOUR_YEUTHICH AS f
    JOIN dbo.TOUR AS t ON t.MaTour = f.MaTour
    WHERE f.MaNguoiDung = @userId
    ORDER BY f.NgayLuu DESC
  `);
  return result.recordset.map(row => mapTourId(row.MaTour));
}

async function setFavorite(userId, tourId, add) {
  const pool = await getPool();
  const maTour = await sqlServerService.resolveMaTour(pool, tourId);
  if (!maTour) return false;
  const req = pool.request();
  req.input("userId", mssql.Int, Number(userId));
  req.input("tourId", mssql.Int, maTour);
  await req.query(add
    ? `IF NOT EXISTS (SELECT 1 FROM dbo.TOUR_YEUTHICH WHERE MaNguoiDung = @userId AND MaTour = @tourId)
       INSERT INTO dbo.TOUR_YEUTHICH (MaNguoiDung, MaTour) VALUES (@userId, @tourId);`
    : "DELETE FROM dbo.TOUR_YEUTHICH WHERE MaNguoiDung = @userId AND MaTour = @tourId;");
  return true;
}

async function writeAudit(actorId, eventType, subjectId, details = {}) {
  const req = (await getPool()).request();
  const actor = Number(actorId);
  req.input("actor", mssql.Int, Number.isInteger(actor) && actor > 0 ? actor : null);
  req.input("event", mssql.NVarChar(100), String(eventType).slice(0, 100));
  req.input("old", mssql.NVarChar(mssql.MAX), String(subjectId ?? ""));
  req.input("details", mssql.NVarChar(mssql.MAX), JSON.stringify(details));
  await req.query(`
    INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
    VALUES (@actor, @event, @old, @details, SYSUTCDATETIME())
  `);
}

async function listAuditEntries(limit = 100) {
  const req = (await getPool()).request();
  req.input("limit", mssql.Int, Math.max(1, Math.min(500, Number(limit) || 100)));
  const result = await req.query(`
    SELECT TOP (@limit) MaLog, MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian
    FROM dbo.AUDITLOG
    ORDER BY ThoiGian DESC, MaLog DESC
  `);
  return result.recordset;
}

async function getDashboardMetrics() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      (SELECT COUNT_BIG(*) FROM dbo.NGUOIDUNG) AS Users,
      (SELECT COUNT_BIG(*) FROM dbo.TOUR) AS Tours,
      (SELECT COUNT_BIG(*) FROM dbo.TOUR WHERE TrangThai = 1) AS ActiveTours,
      (SELECT COUNT_BIG(DISTINCT MaTour) FROM dbo.CHUYENKHOIHANH WHERE TrangThaiChuyen = N'Mở bán' AND NgayKhoiHanh < SYSUTCDATETIME()) AS ExpiredSchedules,
      (SELECT COUNT_BIG(DISTINCT MaTour) FROM dbo.CHUYENKHOIHANH WHERE TrangThaiChuyen = N'Mở bán' AND SoChoDaDat >= SoChoToiDa) AS SoldOutSchedules,
      (SELECT COUNT_BIG(*) FROM dbo.DATTOUR WHERE TrangThaiThanhToan = N'Chưa thanh toán' AND TrangThaiDat <> N'Đã hủy') AS PendingPayment,
      (SELECT COUNT_BIG(*) FROM dbo.DATTOUR WHERE TrangThaiThanhToan = N'Đã thanh toán' AND TrangThaiDat = N'Đã xác nhận') AS Confirmed,
      (SELECT COUNT_BIG(*) FROM dbo.DATTOUR WHERE TrangThaiDat = N'Đã hoàn thành') AS Completed,
      (SELECT COUNT_BIG(*) FROM dbo.DATTOUR WHERE TrangThaiDat = N'Đã hủy') AS Cancelled,
      (SELECT COUNT_BIG(*) FROM dbo.YEUCAU_HOANTIEN_DOILICH WHERE LoaiYeuCau = N'HOAN_TIEN' AND TrangThai = N'CHO_DUYET') AS RefundPending
  `);
  return result.recordset[0];
}

async function updateBookingStatus(identifier, status, reason = null) {
  const req = (await getPool()).request();
  req.input("identifier", mssql.NVarChar(100), String(identifier));
  req.input("status", mssql.NVarChar(50), status);
  req.input("reason", mssql.NVarChar(1000), reason);
  await req.query(`
    UPDATE dbo.DATTOUR
    SET TrangThaiDat = CASE WHEN @status = N'COMPLETED' THEN N'Đã hoàn thành' ELSE N'Chờ xác nhận' END,
        TrangThaiThanhToan = CASE WHEN @status = N'COMPLETED' THEN N'Đã thanh toán' ELSE N'Chưa thanh toán' END,
        CancellationReason = COALESCE(@reason, CancellationReason),
        UpdatedAt = SYSUTCDATETIME()
    WHERE BookingId = @identifier OR Reference = @identifier
       OR MaDatTour = TRY_CONVERT(INT, @identifier)
  `);
  return getBookingById(identifier);
}

module.exports = {
  getPool,
  userFromRow,
  tourFromRow,
  scheduleFromRow,
  bookingFromRow,
  findUserByIdentifier,
  findUsersByPhone,
  getUserById,
  getUserByPhone,
  getUserBookingCount,
  saveSession,
  getSessionUser,
  deleteSession,
  getTourById,
  listTours,
  getScheduleById,
  listSchedules,
  listItinerary,
  getTourDetails,
  getBookingById,
  getBookingByIdempotency,
  listBookings,
  updatePaymentEvidence,
  getRefundByReference,
  getPendingRefundByBooking,
  updateUser,
  createUser,
  listFavorites,
  setFavorite,
  writeAudit,
  listAuditEntries,
  getDashboardMetrics,
  updateBookingStatus,
  mapTourId
};
