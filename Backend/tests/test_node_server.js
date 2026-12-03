const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

for (const key of ["SQL_SERVER_PASS", "SQL_SERVER_PASSWORD", "DELTA_MSSQL_PASSWORD", "MSSQL_PASSWORD"]) {
  process.env[key] = "";
}
process.env.DELTA_SESSION_SECRET = "test-session-secret-with-at-least-32-chars";

const root = path.resolve(__dirname, "..");
const repository = require("../database/sqlserver_repository");
const sqlServerService = require("../database/sqlserver_sync_service");
const { validateSqlServerSchema } = require("../database/sqlserver");
const { createAuthRouter } = require("../modules/auth/auth.routes");
const authMiddleware = require("../middleware/auth");
const voucherService = require("../modules/voucher/voucher.service");
const { SQL_SERVER_CONFIG } = require("../config/env");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

async function runTests() {
  let passed = 0;
  const check = (name, callback) => {
    callback();
    passed++;
    console.log(`[PASS] ${name}`);
  };

  const expectedTables = [
    "NGUOIDUNG", "DANHMUC", "TOUR", "HINHANH_TOUR", "LICH_TRINH_DETAIL",
    "CHUYENKHOIHANH", "DATTOUR", "CHITIET_HANHKHACH", "THANHTOAN",
    "DANHGIA", "BAIVIET_QUANGBA", "AUDITLOG", "TOUR_YEUTHICH",
    "LIENHE_TUVAN", "BANNER_QUANGCAO", "YEUCAU_HOANTIEN_DOILICH",
    "HOANTIEN", "API_PHIENDANGNHAP"
  ];
  const schema = read("database/schema.sql");
  check("Schema contains all ERD tables and SQL Server additions", () => {
    for (const table of expectedTables) assert.match(schema, new RegExp(`dbo\\.${table}\\b`));
  });
  check("Schema is rerunnable without destructive table drops", () => {
    assert.doesNotMatch(schema, /\bDROP\s+(DATABASE|TABLE)\b/i);
    assert.match(schema, /IF OBJECT_ID\(N'dbo\.HOANTIEN', N'U'\) IS NULL/);
  });

  const programmability = read("database/programmability.sql");
  const queries = read("database/queries.sql");
  check("SQL Server procedures and triggers cover booking and refunds", () => {
    for (const name of [
      "TRG_DATTOUR_CheckAndLockSeats", "TRG_DATTOUR_HandleCancellation",
      "TRG_DANHGIA_CheckCompletedTour", "sp_TaoDonDatTour",
      "sp_XacNhanThanhToanDonTour", "sp_HuyDonDatTour",
      "sp_TaoYeuCauHoanTien", "sp_DuyetHoanTien"
    ]) assert.match(programmability, new RegExp(name));
  });
  const completePool = {
    request: () => ({
      query: async () => ({ recordset: [{ TableCount: 18, ProgrammabilityCount: 12 }] })
    })
  };
  assert.equal(await validateSqlServerSchema(completePool), true);
  await assert.rejects(
    () => validateSqlServerSchema({
      request: () => ({
        query: async () => ({ recordset: [{ TableCount: 18, ProgrammabilityCount: 11 }] })
      })
    }),
    /schema is incomplete/
  );
  for (const name of ["vw_TourCatalog", "vw_TourSchedules", "vw_BookingDetails", "vw_RefundLedger"]) {
    assert.match(queries, new RegExp(name));
  }
  passed++;
  console.log("[PASS] Readiness requires all tables, views, procedures and triggers");

  check("Repository mappings preserve persisted external tour identifiers", () => {
    const tour = repository.tourFromRow({
      MaTour: 77, TourCode: "DL-TEST77", Slug: "test-tour", TenTour: "Test Tour",
      GiaKhuyenNghi: 1000000, OriginalPrice: 1200000, HinhAnhDaiDien: "tour.jpg",
      Images: ["tour.jpg"], TrangThai: true,
      ScheduleRows: JSON.stringify([{
        MaChuyen: 8, MaTour: 77, NgayKhoiHanh: "2030-01-01",
        SoChoToiDa: 20, SoChoDaDat: 3, TrangThaiChuyen: "Mở bán"
      }]),
      ItineraryRows: JSON.stringify([{ day_number: 1, sequence: 1, title: "Day 1" }])
    });
    assert.equal(tour.id, "DL-TEST77");
    assert.equal(tour.price, 1000000);
    assert.equal(tour.original_price, 1200000);
    assert.equal(tour.preloaded_schedules.length, 1);
    assert.equal(tour.preloaded_itinerary.length, 1);
  });

  const statements = [];
  sqlServerService.setPool({
    connected: true,
    request: () => ({
      query: async query => {
        statements.push(query);
        return { recordset: [] };
      }
    })
  });
  const listedTours = await repository.listTours({
    activeOnly: true,
    includeSchedules: true,
    includeItinerary: true
  });
  sqlServerService.setPool(null);
  assert.deepEqual(listedTours, []);
  assert.equal(statements.length, 1);
  assert.match(statements[0], /ScheduleRows/);
  assert.match(statements[0], /ItineraryRows/);
  assert.doesNotMatch(statements[0], /\bt\.TourCode\b|\bt\.Slug\b|\bh\.ThuTu\b|\bThuTu\b/);
  assert.match(statements[0], /ROW_NUMBER\(\) OVER/);
  passed++;
  console.log("[PASS] Tour catalog preloads legacy SQL Server schedules and itinerary in one round-trip");

  const detailQueries = [];
  sqlServerService.setPool({
    connected: true,
    request: () => ({
      input() {
        return this;
      },
      query: async query => {
        detailQueries.push(query);
        if (/SELECT MaTour FROM dbo\.TOUR WHERE MaTour = @mt/i.test(query)) {
          return { recordset: [{ MaTour: 12 }] };
        }
        if (/FROM dbo\.TOUR AS t/i.test(query)) {
          return {
            recordset: [{
              MaTour: 12,
              MaDanhMuc: 1,
              TenTour: "Tour Cao Bằng",
              LichTrinhTongQuan: "3N2Đ | Hà Nội | Xe du lịch đời mới",
              MoTaChiTiet: "Mô tả tour",
              GiaKhuyenNghi: 4890000,
              HinhAnhDaiDien: "tour-caobang.jpg",
              TrangThai: true,
              ImageRows: JSON.stringify([{ url: "tour-caobang.jpg" }]),
              ScheduleRows: JSON.stringify([{
                MaChuyen: 20, MaTour: 12, NgayKhoiHanh: "2030-01-01",
                SoChoToiDa: 25, SoChoDaDat: 4, TrangThaiChuyen: "Mở bán"
              }]),
              ItineraryRows: JSON.stringify([{
                day_number: 1, sequence: 1, title: "Ngày 1", description: "Lịch trình"
              }])
            }]
          };
        }
        throw new Error(`Unexpected SQL in legacy tour detail test: ${query}`);
      }
    })
  });
  let legacyTour;
  try {
    legacyTour = await repository.getTourById("DL-CB09", true, {
      includeSchedules: true,
      includeItinerary: true
    });
  } finally {
    sqlServerService.setPool(null);
  }
  const detailSql = detailQueries.find(query => /FROM dbo\.TOUR AS t/i.test(query));
  assert.equal(legacyTour.id, "DL-CB09");
  assert.equal(legacyTour.departure, "Hà Nội");
  assert.equal(legacyTour.transport, "Xe du lịch đời mới");
  assert.equal(legacyTour.preloaded_schedules.length, 1);
  assert.equal(legacyTour.preloaded_itinerary.length, 1);
  assert.doesNotMatch(detailSql, /\bt\.(TourCode|Slug|Region|Duration|Departure|Transport|ItineraryJson|OriginalPrice|FlashSale|Badge|InclusionsJson|ExclusionsJson|TermsJson|UpdatedAt)\b|\bh\.ThuTu\b|\bThuTu\b/);
  assert.match(detailSql, /ROW_NUMBER\(\) OVER/);
  passed++;
  console.log("[PASS] Tour detail resolves legacy IDs and reads persisted itinerary rows");

  const identifierInputs = [];
  const userQueries = [];
  sqlServerService.setPool({
    connected: true,
    request: () => {
      const inputs = {};
      return {
        input(name, _type, value) {
          inputs[name] = value;
          return this;
        },
        query: async query => {
          identifierInputs.push(inputs);
          userQueries.push(query);
          return { recordset: [] };
        }
      };
    }
  });
  try {
    await repository.findUserByIdentifier("Phamtham312007@gmail.com");
    await repository.findUserByIdentifier("0989895987");
    await repository.getUserById(1);
    await repository.getSessionUser("a".repeat(64));
    await repository.getUserByPhone("0989895987");
    await repository.updateUser(1, { fullName: "Test User", phone: "0989895987" });
  } finally {
    sqlServerService.setPool(null);
  }
  assert.deepEqual(identifierInputs.slice(0, 2).map(({ email, phone }) => [email, phone]), [
    ["phamtham312007@gmail.com", ""],
    ["0989895987", "0989895987"]
  ]);
  passed++;
  console.log("[PASS] User lookup keeps long email values out of the phone parameter");
  assert.ok(userQueries.every(query => !/\bu\.Avatar\b|\bAvatar\s*=/i.test(query)));
  passed++;
  console.log("[PASS] User persistence queries do not require the optional Avatar column");

  const authRouter = createAuthRouter();
  const registerHandler = authRouter.stack.find(layer =>
    layer.route?.path === "/api/v1/auth/register"
  )?.route.stack[0].handle;
  assert.equal(typeof registerHandler, "function");
  for (const password of ["12345678901", "x".repeat(129)]) {
    let response;
    await registerHandler({
      body: {
        full_name: "Test User",
        email: "test@example.com",
        phone: "0989895987",
        password
      }
    }, {
      status(code) {
        response = { status: code };
        return this;
      },
      json(body) {
        response.body = body;
        return this;
      }
    });
    assert.equal(response.status, 422);
    assert.match(response.body.detail, /12 đến 128/);
  }
  let invalidEmailResponse;
  await registerHandler({
    body: {
      full_name: "Test User",
      email: "not-an-email",
      phone: "0989895987",
      password: "valid-password-123"
    }
  }, {
    status(code) {
      invalidEmailResponse = { status: code };
      return this;
    },
    json(body) {
      invalidEmailResponse.body = body;
      return this;
    }
  });
  assert.equal(invalidEmailResponse.status, 422);
  passed++;
  console.log("[PASS] Registration validates email syntax and enforces the password range");

  let sessionTableInsertAttempts = 0;
  sqlServerService.setPool({
    connected: true,
    request: () => ({
      input() {
        return this;
      },
      query: async query => {
        if (/INSERT INTO dbo\.API_PHIENDANGNHAP/i.test(query)) {
          sessionTableInsertAttempts++;
          const error = new Error("Invalid object name 'dbo.API_PHIENDANGNHAP'.");
          error.number = 208;
          throw error;
        }
        if (/FROM dbo\.NGUOIDUNG AS u WHERE u\.MaNguoiDung = @id/i.test(query)) {
          return {
            recordset: [{
              MaNguoiDung: 42, HoTen: "Test User", Email: "test@example.com",
              SoDienThoai: "0989895987", MatKhau: "stored-hash", VaiTro: "CUSTOMER",
              TrangThai: 1, NgayTao: new Date()
            }]
          };
        }
        throw new Error(`Unexpected SQL in session fallback test: ${query}`);
      }
    })
  });
  try {
    const cookies = {};
    const session = await authMiddleware.createSession({
      cookie(name, value) {
        cookies[name] = value;
      }
    }, { id: "42", role: "CUSTOMER", email: "test@example.com" });
    const restoredUser = await authMiddleware.getSessionUser({
      cookies: { delta_session: cookies.delta_session },
      headers: {}
    });
    assert.equal(sessionTableInsertAttempts, 1);
    assert.ok(cookies.delta_csrf);
    assert.equal(restoredUser.id, "42");
    assert.match(restoredUser.csrf_hash, /^[a-f0-9]{64}$/);
    await authMiddleware.deleteSession(cookies.delta_session);
    assert.equal(sessionTableInsertAttempts, 1);
  } finally {
    sqlServerService.setPool(null);
  }
  passed++;
  console.log("[PASS] Signed SQL-backed sessions work when the session table is absent");

  check("SQL Server pool has bounded Render-friendly limits", () => {
    assert.equal(SQL_SERVER_CONFIG.pool.max, 5);
    assert.equal(SQL_SERVER_CONFIG.pool.min, 0);
    assert.equal(SQL_SERVER_CONFIG.connectionTimeout, 20000);
    assert.equal(SQL_SERVER_CONFIG.requestTimeout, 30000);
  });

  check("Voucher discount is bounded by subtotal and max discount", () => {
    const result = voucherService.calculateVoucherDiscount({
      discount_type: "percent", discount_value: 50, max_discount: 1000
    }, 5000);
    assert.deepEqual(result, { discountAmount: 1000, finalTotal: 4000 });
  });

  check("Backend routes load without a local database module", () => {
    require("../modules/admin/admin.routes");
    require("../modules/auth/auth.routes");
    require("../modules/booking/booking.routes");
    require("../modules/tours/tours.routes");
    require("../modules/payment/payment.routes");
    require("../modules/voucher/voucher.routes");
    require("../modules/ai/assistant.routes");
    assert.equal(fs.existsSync(path.join(root, "database", "sqlite.js")), false);
  });

  check("Backend JavaScript contains no SQLite connection or sync path", () => {
    const files = [];
    const walk = directory => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(fullPath);
        else if (entry.name.endsWith(".js") && !fullPath.includes(`${path.sep}tests${path.sep}`)) files.push(fullPath);
      }
    };
    walk(root);
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      assert.doesNotMatch(source, /node:sqlite|database\/sqlite|syncAllFromSqlServer|DELTA_DB_PATH/i, file);
    }
    const manifest = JSON.parse(read("../package.json"));
    assert.ok(Object.keys(manifest.dependencies || {}).every(name => !/sqlite/i.test(name)));
  });

  for (const relativePath of [
    "database/sqlserver_repository.js",
    "database/sqlserver_sync_service.js"
  ]) {
    assert.doesNotMatch(read(relativePath), /\bSELECT\s+\*/i, relativePath);
  }
  passed++;
  console.log("[PASS] Database reads use explicit column projections");

  let poolClosed = false;
  sqlServerService.setPool({
    close: async () => {
      poolClosed = true;
    }
  });
  await sqlServerService.closePool();
  assert.equal(poolClosed, true);
  passed++;
  console.log("[PASS] SQL Server pool closes cleanly on shutdown");

  sqlServerService.setPool(null);
  await assert.rejects(() => repository.listTours(), /SQL Server is unavailable|password/i);
  passed++;
  console.log("[PASS] Database reads fail explicitly when SQL Server is unavailable");
  console.log(`\n${passed} checks passed.`);
}

runTests().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
