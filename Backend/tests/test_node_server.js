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
const { ensureBookingSchema, validateSqlServerSchema } = require("../database/sqlserver");
const { MIGRATION_FILES, splitSqlBatches } = require("../database/sqlserver_migrations");
const { availableSeatsForSchedule, publicSchedule, buildDayItineraryFromItems } = require("../utils/formatters");
const { hashPassword, verifyPassword } = require("../utils/crypto");
const { createAuthRouter } = require("../modules/auth/auth.routes");
const authMiddleware = require("../middleware/auth");
const voucherService = require("../modules/voucher/voucher.service");
const { SQL_SERVER_CONFIG } = require("../config/env");
const { createVietQrRefundUrl } = require("../modules/payment/vietqr-refund");
const { handleSepayWebhook } = require("../modules/payment/payment.routes");
const { setMailTransportForTest } = require("../utils/mailer");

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

  const groupedItinerary = await buildDayItineraryFromItems("TEST-TOUR", [
    {
      day_number: 1, sequence: 1, day_title: "Ngày 1: Khởi hành",
      title: "Đón khách", description: "Xe đón tại điểm hẹn", start_time: "08:00", category: "transport"
    },
    {
      day_number: 1, sequence: 2, day_title: "Ngày 1: Khởi hành",
      title: "Tham quan", description: "Tham quan vịnh", start_time: "10:00", category: "activity"
    },
    {
      day_number: 2, sequence: 1, day_title: "Ngày 2: Trải nghiệm",
      title: "Ngày 2: Trải nghiệm", description: "BUỔI SÁNG\n08:00 - Ăn sáng\nBUỔI TỐI\n19:00 - Ăn tối",
      is_day_summary: true, category: "activity"
    }
  ]);
  check("Itinerary API groups activities by day and migrates legacy time slots", () => {
    assert.equal(groupedItinerary.length, 2);
    assert.equal(groupedItinerary[0].activities.length, 2);
    assert.deepEqual(groupedItinerary[0].activities.map(activity => activity.startTime), ["08:00", "10:00"]);
    assert.equal(groupedItinerary[0].title, "Ngày 1: Khởi hành");
    assert.deepEqual(groupedItinerary[1].activities.map(activity => activity.startTime), ["08:00", "19:00"]);
    assert.ok(groupedItinerary[1].activities.every(activity => !/BUỔI\s+(SÁNG|CHIỀU|TỐI)/i.test(activity.description)));
  });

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
    assert.match(schema, /SET ExpiresAt = ThoiHanGiuCho/);
    assert.match(schema, /MaNguoiDung = MaKhachHang/);
    assert.match(schema, /CREATE INDEX IX_NGUOIDUNG_SoDienThoai/);
    assert.doesNotMatch(schema, /CREATE UNIQUE INDEX UX_NGUOIDUNG_SoDienThoai/);
    assert.match(schema, /CREATE INDEX IX_THANHTOAN_MaGiaoDich/);
    assert.doesNotMatch(schema, /CREATE UNIQUE INDEX UX_THANHTOAN_MaGiaoDich/);
  });
  check("Payment transaction constraint accepts payments and refunds without rejecting legacy values", () => {
    assert.match(schema, /CK_THANHTOAN_LoaiGiaoDich/);
    assert.match(schema, /N''THANH_TOAN'', N''HOAN_TIEN''/);
    assert.match(schema, /SELECT DISTINCT LoaiGiaoDich\s+FROM dbo\.THANHTOAN/);
    assert.match(schema, /QUOTENAME\(existing\.LoaiGiaoDich, ''''\)/);
    assert.match(schema, /WITH CHECK\s+ADD CONSTRAINT CK_THANHTOAN_LoaiGiaoDich/);
  });

  const programmability = read("database/programmability.sql");
  const queries = read("database/queries.sql");
  check("Database migrations run in dependency order and split on GO batches", () => {
    assert.deepEqual(MIGRATION_FILES, ["schema.sql", "queries.sql", "programmability.sql"]);
    assert.deepEqual(splitSqlBatches("SELECT 1;\r\nGO\r\nSELECT 2;\r\n"), ["SELECT 1;", "SELECT 2;"]);
  });
  check("SQL Server procedures and triggers cover booking and refunds", () => {
    for (const name of [
      "TRG_DATTOUR_CheckAndLockSeats", "TRG_DATTOUR_HandleCancellation",
      "TRG_DANHGIA_CheckCompletedTour", "sp_TaoDonDatTour",
      "sp_XacNhanThanhToanDonTour", "sp_HuyDonDatTour", "sp_ExpireUnpaidBookings",
      "sp_TaoYeuCauHoanTien", "sp_DuyetHoanTien"
    ]) assert.match(programmability, new RegExp(name));
    assert.match(programmability, /@SoLuongKhach <> @SoNguoiLon \+ @TreEm \+ @EmBe/);
    assert.match(programmability, /sys\.sp_getapplock/);
    assert.match(programmability, /@ExpiresAt <= SYSUTCDATETIME\(\)[\s\S]*THROW 51028/);
    assert.match(programmability, /PAYMENT_EXPIRED: quá thời hạn thanh toán 15 phút/);
  });
  check("Refund requests persist structured recipient details and a unique transfer reference", () => {
    for (const column of ["BankBin", "BankName", "AccountNumber", "AccountName", "RefundReference"]) {
      assert.match(schema, new RegExp(`ADD ${column}\\b`));
      assert.match(programmability, new RegExp(`@${column}\\b`));
    }
    assert.match(schema, /UX_YEUCAU_RefundReference/);
    assert.match(programmability, /INSERT INTO dbo\.YEUCAU_HOANTIEN_DOILICH[\s\S]*BankBin, BankName, AccountNumber, AccountName, RefundReference/);
  });
  check("Refund VietQR contains validated bank/account/amount and exact webhook memo", () => {
    const qrUrl = new URL(createVietQrRefundUrl({
      bankBin: "970422",
      accountNumber: "1234567890",
      accountName: "NGUYEN VAN A",
      amount: 1250000,
      reference: "REFUND RF0123456789ABCDEF"
    }));
    assert.equal(qrUrl.hostname, "img.vietqr.io");
    assert.equal(qrUrl.pathname, "/image/970422-1234567890-compact2.png");
    assert.equal(qrUrl.searchParams.get("amount"), "1250000");
    assert.equal(qrUrl.searchParams.get("addInfo"), "REFUND RF0123456789ABCDEF");
    assert.throws(() => createVietQrRefundUrl({
      bankBin: "bad",
      accountNumber: "1234567890",
      accountName: "NGUYEN VAN A",
      amount: 1250000,
      reference: "REFUND RF0123456789ABCDEF"
    }), /BIN/);
  });
  check("SePay outgoing refund webhook checks account, reference, amount and idempotency before confirming", () => {
    const paymentRoutes = read("modules/payment/payment.routes.js");
    assert.match(paymentRoutes, /handleOutgoingRefundWebhook/);
    assert.match(paymentRoutes, /transferType === "out"/);
    assert.match(paymentRoutes, /repository\.getRefundByReference/);
    assert.match(paymentRoutes, /amount !== refund\.amount/);
    assert.match(paymentRoutes, /refund\.transaction_id === transactionId/);
    assert.match(paymentRoutes, /sqlServerService\.approveRefund/);
    assert.match(paymentRoutes, /configuredApiKey/);
  });
  {
    const savedApiKey = process.env.SEPAY_API_KEY;
    const savedAccountNumber = process.env.SEPAY_ACCOUNT_NUMBER;
    const originalGetRefund = repository.getRefundByReference;
    const originalGetBooking = repository.getBookingById;
    const originalWriteAudit = repository.writeAudit;
    const originalApproveRefund = sqlServerService.approveRefund;
    const refundRecord = {
      request_id: 73,
      booking_id: "booking-refund-test",
      booking_reference: "BK12345678",
      amount: 1250000,
      status: "CHO_DUYET",
      refund_reference: "RF0123456789ABCDEF",
      transaction_id: null
    };
    const bookingRecord = {
      id: refundRecord.booking_id,
      reference: refundRecord.booking_reference,
      status: "REFUNDED",
      total_price: refundRecord.amount,
      subtotal_price: refundRecord.amount,
      discount_amount: 0,
      adults: 1,
      children: 0,
      infants: 0,
      seats_held: 1,
      unit_price: refundRecord.amount,
      user_id: "44"
    };
    let approvedRefund = null;
    const respond = () => ({
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; }
    });
    const webhookRequest = overrides => ({
      headers: { authorization: "Apikey refund-webhook-test" },
      body: {
        id: "TX-REFUND-73",
        accountNumber: "0325536936",
        content: "REFUND RF0123456789ABCDEF",
        transferType: "out",
        transferAmount: refundRecord.amount,
        ...overrides
      }
    });
    try {
      process.env.SEPAY_API_KEY = "refund-webhook-test";
      process.env.SEPAY_ACCOUNT_NUMBER = "0325536936";
      repository.getRefundByReference = async () => ({ ...refundRecord });
      repository.getBookingById = async () => bookingRecord;
      repository.writeAudit = async () => ({ success: true });
      sqlServerService.approveRefund = async args => { approvedRefund = args; };
      setMailTransportForTest({ sendMail: async () => ({ messageId: "refund-test" }) });

      const wrongAmountResponse = respond();
      await handleSepayWebhook(webhookRequest({ transferAmount: refundRecord.amount - 1 }), wrongAmountResponse);
      assert.equal(wrongAmountResponse.body.success, false);
      assert.equal(approvedRefund, null);

      const wrongAccountResponse = respond();
      await handleSepayWebhook(webhookRequest({ accountNumber: "0000000000" }), wrongAccountResponse);
      assert.equal(wrongAccountResponse.body.success, false);
      assert.equal(approvedRefund, null);

      const validResponse = respond();
      await handleSepayWebhook(webhookRequest(), validResponse);
      assert.equal(validResponse.body.success, true);
      assert.equal(approvedRefund.requestId, refundRecord.request_id);
      assert.equal(approvedRefund.refundReference, "TX-REFUND-73");
      assert.equal(validResponse.body.refundTransactionId, "TX-REFUND-73");

      refundRecord.status = "DA_DUYET";
      refundRecord.transaction_id = "TX-REFUND-73";
      const duplicateResponse = respond();
      await handleSepayWebhook(webhookRequest(), duplicateResponse);
      assert.equal(duplicateResponse.body.success, true);
      assert.match(duplicateResponse.body.message, /đã được xử lý trước đó/);

      passed++;
      console.log("[PASS] SePay refund webhook rejects wrong amount/account and confirms valid transfer idempotently");
    } finally {
      process.env.SEPAY_API_KEY = savedApiKey;
      process.env.SEPAY_ACCOUNT_NUMBER = savedAccountNumber;
      repository.getRefundByReference = originalGetRefund;
      repository.getBookingById = originalGetBooking;
      repository.writeAudit = originalWriteAudit;
      sqlServerService.approveRefund = originalApproveRefund;
      setMailTransportForTest(null);
    }
  }
  check("Customer cancellation sends structured bank details; admin only receives QR flow", () => {
    const bookingRoutes = read("modules/booking/booking.routes.js");
    const adminRoutes = read("modules/admin/admin.routes.js");
    const customerPage = read("../Frontend/my-bookings.html");
    const adminPage = read("../Frontend/admin.html");
    const adminScript = read("../Frontend/modules/admin/admin.js");
    assert.match(bookingRoutes, /bankInfo: refundBank/);
    assert.match(adminRoutes, /\/api\/v1\/admin\/bookings\/:booking_id\/refund-qr/);
    assert.match(adminRoutes, /Chỉ webhook SePay xác nhận được giao dịch hoàn tiền/);
    assert.match(customerPage, /Webhook SePay chỉ báo tài khoản Delta Travel nhận tiền/);
    assert.match(adminPage, /adminBookingRefundModal/);
    assert.match(adminScript, /adminGetRefundQr/);
    assert.doesNotMatch(adminScript, /openApproveRefundModal/);
  });
  const completePool = {
    request: () => ({
      query: async () => ({ recordset: [{ TableCount: 18, ProgrammabilityCount: 13 }] })
    })
  };
  assert.equal(await validateSqlServerSchema(completePool), true);
  const migrationQueries = [];
  const migrationPool = {
    request: () => ({
      query: async query => {
        migrationQueries.push(query);
        return { recordset: [] };
      }
    })
  };
  assert.equal(await ensureBookingSchema(migrationPool), true);
  assert.equal(await ensureBookingSchema(migrationPool), true);
  assert.equal(migrationQueries.length, 1);
  assert.match(migrationQueries[0], /COL_LENGTH\(N'dbo\.DATTOUR', N'PayloadFingerprint'\)/);
  assert.match(migrationQueries[0], /ALTER TABLE dbo\.DATTOUR ADD PayloadFingerprint VARCHAR\(64\) NULL/);
  passed++;
  console.log("[PASS] Booking schema adds missing idempotency fingerprint column once per connection");
  await assert.rejects(
    () => validateSqlServerSchema({
      request: () => ({
        query: async () => ({ recordset: [{ TableCount: 18, ProgrammabilityCount: 12 }] })
      })
    }),
    /schema is incomplete/
  );
  for (const name of ["vw_TourCatalog", "vw_TourSchedules", "vw_BookingDetails", "vw_RefundLedger"]) {
    assert.match(queries, new RegExp(name));
  }
  passed++;
  console.log("[PASS] Readiness requires all tables, views, procedures and triggers");
  check("Payment expiry is enforced and the browser confirms cancellation before redirecting", () => {
    const bookingPage = read("../Frontend/booking.html");
    const bookingRoutes = read("modules/booking/booking.routes.js");
    const paymentRoutes = read("modules/payment/payment.routes.js");
    assert.match(bookingRoutes, /\/api\/v1\/bookings\/:booking_id\/expire/);
    assert.match(paymentRoutes, /Number\(error\.number\) === 51028/);
    assert.match(bookingPage, /Đặt tour không thành công vì bạn chưa thanh toán trong 15 phút/);
    assert.match(bookingPage, /window\.location\.assign\("\/"\)/);
    assert.match(bookingPage, /startPaymentCountdown\(15 \* 60, booking\.expiresAt\)/);
  });
  check("Password verification has no bypass and password reset requires authentication", () => {
    const cryptoSource = read("utils/crypto.js");
    const authRoutes = read("modules/auth/auth.routes.js");
    const authApi = read("../Frontend/modules/core/api.js");
    const authUi = read("../Frontend/modules/auth/auth.js");
    const storedHash = hashPassword("Test-only long passphrase 2026!");
    assert.equal(verifyPassword("Test-only long passphrase 2026!", storedHash), true);
    assert.equal(verifyPassword("Incorrect test passphrase", storedHash), false);
    assert.doesNotMatch(cryptoSource, /\.includes\(password\)/);
    assert.match(authRoutes, /router\.post\("\/api\/v1\/auth\/reset-password", requireAuth/);
    assert.match(authRoutes, /verifyPassword\(currentPassword, req\.user\.password_hash\)/);
    assert.match(authRoutes, /newPassword\.length < 12/);
    assert.doesNotMatch(authApi, /resetPassword,/);
    assert.doesNotMatch(authUi, /DeltaAPI\.resetPassword/);
    assert.match(authRoutes, /new_password\.length < 12/);
  });
  check("Public booking availability uses the same schedule seat calculation", () => {
    const schedule = {
      id: "SCHED-8", tour_id: "DL-TEST77", departure_at: "2030-01-01",
      total_seats: 40, reserved_seats: 2, active: true
    };
    assert.equal(availableSeatsForSchedule(schedule), 38);
    assert.equal(publicSchedule(schedule).availableSeats, 38);
  });
  let expiryRequestName = null;
  let expiryBookingId = null;
  sqlServerService.setPool({
    request: () => ({
      input(name, _type, value) {
        if (name === "MaDatTour") expiryBookingId = value;
        return this;
      },
      execute: async name => {
        expiryRequestName = name;
        return { recordset: [{ ExpiredCount: 1 }] };
      }
    })
  });
  assert.equal(await sqlServerService.expireUnpaidBookings(42), 1);
  assert.equal(expiryRequestName, "dbo.sp_ExpireUnpaidBookings");
  assert.equal(expiryBookingId, 42);
  sqlServerService.setPool(null);
  passed++;
  console.log("[PASS] Expiry service targets the SQL Server cancellation procedure");
  await assert.rejects(
    () => sqlServerService.createBooking({ adults: 1, children: 1, infants: 1, totalSeats: 2 }),
    /Tổng số chỗ phải bằng tổng người lớn, trẻ em và em bé/
  );
  passed++;
  console.log("[PASS] Booking rejects seat totals that omit children or infants");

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
  const catalogQuery = statements.find(query => /ScheduleRows/.test(query));
  assert.equal(statements.length, 2);
  assert.ok(catalogQuery);
  assert.match(catalogQuery, /ItineraryRows/);
  assert.match(catalogQuery, /is_day_summary/);
  assert.match(catalogQuery, /day_title/);
  assert.doesNotMatch(catalogQuery, /\bt\.TourCode\b|\bt\.Slug\b|\bh\.ThuTu\b|\bThuTu\b/);
  assert.match(catalogQuery, /ROW_NUMBER\(\) OVER/);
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
        if (/IF OBJECT_ID\(N'dbo\.DATTOUR'/i.test(query)) {
          return { recordset: [] };
        }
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
  assert.match(detailSql, /is_day_summary/);
  assert.match(detailSql, /day_title/);
  assert.doesNotMatch(detailSql, /\bt\.(TourCode|Slug|Region|Duration|Departure|Transport|ItineraryJson|OriginalPrice|FlashSale|Badge|InclusionsJson|ExclusionsJson|TermsJson|UpdatedAt)\b|\bh\.ThuTu\b|\bThuTu\b/);
  assert.match(detailSql, /ROW_NUMBER\(\) OVER/);
  passed++;
  console.log("[PASS] Tour detail resolves legacy IDs and reads persisted itinerary rows");

  const timedItinerary = await buildDayItineraryFromItems("DL-TIMED", [
    { day_number: 1, sequence: 1, title: "Vịnh Hạ Long", description: "08:00 - Đón khách\n09:30 - Tham quan" }
  ]);
  assert.deepEqual(timedItinerary, [{
    day: 1,
    title: "Vịnh Hạ Long",
    schedule: "08:00 - Đón khách\n09:30 - Tham quan"
  }]);
  passed++;
  console.log("[PASS] One-row timed itinerary is returned as a readable daily schedule");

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
  assert.deepEqual(identifierInputs
    .filter(inputs => Object.hasOwn(inputs, "email"))
    .map(({ email }) => email), ["phamtham312007@gmail.com"]);
  assert.ok(identifierInputs.some(inputs => inputs.phone === "0989895987"));
  passed++;
  console.log("[PASS] Email and phone lookups use separate typed parameters");
  assert.ok(userQueries.every(query => !/\bu\.Avatar\b|\bAvatar\s*=/i.test(query)));
  passed++;
  console.log("[PASS] User persistence queries do not require the optional Avatar column");

  const ambiguousPhoneRows = [
    { MaNguoiDung: 4, HoTen: "User A", Email: "a@example.com", SoDienThoai: "0989895987", MatKhau: "hash", VaiTro: "CUSTOMER", TrangThai: 1 },
    { MaNguoiDung: 3, HoTen: "User B", Email: "b@example.com", SoDienThoai: "0989895987", MatKhau: "hash", VaiTro: "CUSTOMER", TrangThai: 1 }
  ];
  sqlServerService.setPool({
    connected: true,
    request: () => ({
      input() { return this; },
      query: async () => ({ recordset: ambiguousPhoneRows })
    })
  });
  try {
    assert.equal(await repository.findUserByIdentifier("0989895987"), null);
    assert.equal(await repository.getUserByPhone("0989895987"), null);
  } finally {
    sqlServerService.setPool(null);
  }
  passed++;
  console.log("[PASS] Ambiguous legacy phone numbers cannot select an arbitrary account");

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
        if (/IF OBJECT_ID\(N'dbo\.DATTOUR'/i.test(query)) {
          return { recordset: [] };
        }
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
