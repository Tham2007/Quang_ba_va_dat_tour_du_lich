const { SQL_SERVER_CONFIG } = require("../config/env");
const sqlServerService = require("./sqlserver_sync_service");
const { applySqlServerMigrations } = require("./sqlserver_migrations");

let sqlServerPool = null;
let sqlServerVoucherReady = false;
const bookingSchemaMigrations = new WeakMap();

const REQUIRED_TABLES = [
  "NGUOIDUNG", "DANHMUC", "TOUR", "HINHANH_TOUR", "LICH_TRINH_DETAIL",
  "CHUYENKHOIHANH", "DATTOUR", "CHITIET_HANHKHACH", "THANHTOAN",
  "DANHGIA", "BAIVIET_QUANGBA", "AUDITLOG", "TOUR_YEUTHICH",
  "LIENHE_TUVAN", "BANNER_QUANGCAO", "YEUCAU_HOANTIEN_DOILICH",
  "HOANTIEN", "API_PHIENDANGNHAP"
];
const REQUIRED_OBJECTS = [
  ["vw_TourCatalog", "V"], ["vw_TourSchedules", "V"],
  ["vw_BookingDetails", "V"], ["vw_RefundLedger", "V"],
  ["TRG_DATTOUR_CheckAndLockSeats", "TR"],
  ["TRG_DATTOUR_HandleCancellation", "TR"],
  ["TRG_DANHGIA_CheckCompletedTour", "TR"],
  ["sp_TaoDonDatTour", "P"], ["sp_XacNhanThanhToanDonTour", "P"],
  ["sp_HuyDonDatTour", "P"], ["sp_ExpireUnpaidBookings", "P"],
  ["sp_TaoYeuCauHoanTien", "P"],
  ["sp_DuyetHoanTien", "P"]
];

function setSqlServerTestConnection(pool, ready = false) {
  sqlServerPool = pool;
  sqlServerVoucherReady = Boolean(pool && ready);
  sqlServerService.setPool(pool);
}

function sqlServerUnavailableDetail(action) {
  const lastError = sqlServerService.getLastError();
  if (!SQL_SERVER_CONFIG.password) {
    return "SQL Server credentials are missing. Configure SQL_SERVER_USER, SQL_SERVER_PASS, SQL_SERVER_HOST and SQL_SERVER_DB.";
  }
  return `SQL Server is unavailable for ${action}${lastError ? `: ${lastError}` : "."}`;
}

function useSqlServerVouchers() {
  return Boolean(sqlServerPool && sqlServerVoucherReady);
}

async function ensureBookingSchema(pool) {
  if (!pool) throw new Error("SQL Server pool is not connected.");
  let migration = bookingSchemaMigrations.get(pool);
  if (!migration) {
    migration = pool.request().query(`
      IF OBJECT_ID(N'dbo.DATTOUR', N'U') IS NULL
        THROW 51030, N'SQL Server schema is missing dbo.DATTOUR; apply Backend/database/schema.sql first.', 1;
      IF COL_LENGTH(N'dbo.DATTOUR', N'PayloadFingerprint') IS NULL
        ALTER TABLE dbo.DATTOUR ADD PayloadFingerprint VARCHAR(64) NULL;
    `);
    bookingSchemaMigrations.set(pool, migration);
  }
  try {
    await migration;
  } catch (error) {
    bookingSchemaMigrations.delete(pool);
    throw error;
  }
  return true;
}

async function validateSqlServerSchema(pool) {
  if (!pool) throw new Error("SQL Server pool is not connected.");

  const tableNames = REQUIRED_TABLES.map(name => `N'${name}'`).join(", ");
  const objectNames = REQUIRED_OBJECTS.map(([name, type]) => `(N'${name}', N'${type}')`).join(", ");
  const result = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM sys.tables
       WHERE schema_id = SCHEMA_ID(N'dbo') AND name IN (${tableNames})) AS TableCount,
      (SELECT COUNT(*)
       FROM (VALUES ${objectNames}) AS required(Name, Type)
       JOIN sys.objects AS actual
         ON actual.schema_id = SCHEMA_ID(N'dbo')
        AND actual.name = required.Name
        AND actual.type = required.Type) AS ProgrammabilityCount
  `);
  const counts = result.recordset[0] || {};
  if (Number(counts.TableCount) !== REQUIRED_TABLES.length ||
      Number(counts.ProgrammabilityCount) !== REQUIRED_OBJECTS.length) {
    throw new Error(
      "SQL Server schema is incomplete. Deploy Backend/database/schema.sql, " +
      "Backend/database/queries.sql and Backend/database/programmability.sql first."
    );
  }
  return true;
}

async function ensureSqlServerVoucherSchema(pool) {
  if (!pool) throw new Error("SQL Server pool is not connected.");
  const result = await pool.request().query(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.AUDITLOG', N'U') IS NOT NULL THEN 1 ELSE 0 END AS Ready
  `);
  if (result.recordset[0]?.Ready !== 1) {
    throw new Error("SQL Server schema is missing dbo.AUDITLOG; apply Backend/database/schema.sql first.");
  }
  sqlServerVoucherReady = true;
  return true;
}

async function initDirectSqlServer() {
  if (!SQL_SERVER_CONFIG.user || !SQL_SERVER_CONFIG.server || !SQL_SERVER_CONFIG.database || !SQL_SERVER_CONFIG.password) {
    throw new Error(sqlServerUnavailableDetail("startup"));
  }

  const pool = await sqlServerService.getPool();
  if (!pool) throw new Error(sqlServerUnavailableDetail("startup"));

  const migrationResult = await applySqlServerMigrations(pool);
  console.log(`[SQL SERVER] Schema is current (${migrationResult.batchCount} migration batches checked).`);
  await ensureBookingSchema(pool);
  await validateSqlServerSchema(pool);
  await ensureSqlServerVoucherSchema(pool);
  sqlServerPool = pool;
  console.log(`[SQL SERVER] Connected to ${SQL_SERVER_CONFIG.server}:${SQL_SERVER_CONFIG.port}/${SQL_SERVER_CONFIG.database}.`);
  return true;
}

async function getSqlServerPool(maxRetries = 2) {
  if (sqlServerPool && sqlServerPool.connected !== false && typeof sqlServerPool.request === "function") {
    try {
      await sqlServerPool.request().query("SELECT 1");
      await ensureBookingSchema(sqlServerPool);
      return sqlServerPool;
    } catch (error) {
      sqlServerPool = null;
      sqlServerVoucherReady = false;
      console.warn("[SQL SERVER] Existing connection check failed:", error.message);
    }
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const pool = await sqlServerService.getPool(attempt > 0);
    if (pool && pool.connected !== false && typeof pool.request === "function") {
      await ensureBookingSchema(pool);
      await ensureSqlServerVoucherSchema(pool);
      sqlServerPool = pool;
      return pool;
    }
    if (attempt < maxRetries) await new Promise(resolve => setTimeout(resolve, 800));
  }
  return null;
}

module.exports = {
  sqlServerService,
  setSqlServerTestConnection,
  sqlServerUnavailableDetail,
  useSqlServerVouchers,
  ensureBookingSchema,
  validateSqlServerSchema,
  ensureSqlServerVoucherSchema,
  initDirectSqlServer,
  getSqlServerPool
};
