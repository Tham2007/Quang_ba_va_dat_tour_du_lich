const path = require("path");
const fs = require("fs");
const crypto = require("node:crypto");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const BACKEND_DIR = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.resolve(ROOT_DIR, "Frontend");
const THREE_D_DIR = path.resolve(ROOT_DIR, "3D Image data");

// Tự động tải biến môi trường từ .env ở thư mục gốc nếu có
const envPath = path.resolve(ROOT_DIR, ".env");
if (fs.existsSync(envPath)) {
  try {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !Object.hasOwn(process.env, key)) {
        process.env[key] = val;
      }
    }
  } catch (_) { }
}

const PORT = process.env.PORT || 8000;
const HOST = process.env.HOST || "0.0.0.0";
const mssqlPassword =
  process.env.SQL_SERVER_PASS ||
  process.env.SQL_SERVER_PASSWORD ||
  process.env.DELTA_MSSQL_PASSWORD ||
  process.env.MSSQL_PASSWORD;

const SQL_SERVER_CONFIG = {
  user: process.env.DELTA_MSSQL_USER || process.env.SQL_SERVER_USER || process.env.MSSQL_USER || "db_ad0b71_dattour_admin",
  password: mssqlPassword,
  server: process.env.DELTA_MSSQL_SERVER || process.env.SQL_SERVER_HOST || process.env.MSSQL_SERVER || "sql8020.site4now.net",
  port: Number.parseInt(process.env.DELTA_MSSQL_PORT || process.env.SQL_SERVER_PORT || process.env.MSSQL_PORT || "1433", 10),
  database: process.env.DELTA_MSSQL_DATABASE || process.env.SQL_SERVER_DB || process.env.MSSQL_DATABASE || "db_ad0b71_dattour",
  connectionTimeout: 20000,
  requestTimeout: 30000,
  pool: {
    max: 5,
    min: 0,
    idleTimeoutMillis: 30000
  },
  options: {
    encrypt: true,
    trustServerCertificate: true
  }
};

const configuredAuthSecret = process.env.DELTA_SESSION_SECRET || process.env.SESSION_SECRET;
const DELTA_AUTH_SECRET_IS_PERSISTENT =
  typeof configuredAuthSecret === "string" && configuredAuthSecret.length >= 32;
const DELTA_AUTH_SECRET = DELTA_AUTH_SECRET_IS_PERSISTENT
  ? configuredAuthSecret
  : crypto.randomBytes(32).toString("base64url");

module.exports = {
  ROOT_DIR,
  BACKEND_DIR,
  FRONTEND_DIR,
  THREE_D_DIR,
  PORT,
  HOST,
  SQL_SERVER_CONFIG,
  DELTA_AUTH_SECRET,
  DELTA_AUTH_SECRET_IS_PERSISTENT
};
