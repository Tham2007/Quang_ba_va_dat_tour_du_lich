const sqlServerService = require("./sqlserver_sync_service");
const { applySqlServerMigrations } = require("./sqlserver_migrations");

async function main() {
  try {
    const pool = await sqlServerService.getPool();
    if (!pool) throw new Error(sqlServerService.getLastError() || "SQL Server is unavailable.");
    const result = await applySqlServerMigrations(pool);
    console.log(`[SQL SERVER] Applied schema migrations (${result.batchCount} batches).`);
  } finally {
    await sqlServerService.closePool();
  }
}

main().catch(error => {
  console.error("[SQL SERVER] Migration failed:", error.message);
  process.exitCode = 1;
});
