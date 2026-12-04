const fs = require("node:fs");
const path = require("node:path");
const mssql = require("mssql");

const MIGRATION_FILES = ["schema.sql", "queries.sql", "programmability.sql"];

function splitSqlBatches(script) {
  return String(script)
    .split(/^\s*GO\s*(?:--.*)?$/gim)
    .map(batch => batch.trim())
    .filter(Boolean);
}

function sqlErrorSummary(error) {
  const errors = [error, ...(error.precedingErrors || [])];
  return errors
    .map(item => {
      const message = String(item.message || "")
        .replace(/The duplicate key value is \([^)]*\)/gi, "The duplicate key value is [redacted]");
      return `${item.number || "SQL"}: ${message}`;
    })
    .join(" | ");
}

async function applySqlServerMigrations(pool, options = {}) {
  if (!pool) throw new Error("SQL Server pool is not connected.");

  const readFile = options.readFile || (file => fs.readFileSync(file, "utf8"));
  const files = options.files || MIGRATION_FILES.map(file => path.join(__dirname, file));
  const transaction = new mssql.Transaction(pool);
  await transaction.begin(mssql.ISOLATION_LEVEL.READ_COMMITTED);

  try {
    const lockRequest = new mssql.Request(transaction);
    lockRequest.input("resource", mssql.NVarChar(255), "DeltaTravel:SqlServerSchemaMigrations");
    await lockRequest.query(`
      DECLARE @lockResult INT;
      EXEC @lockResult = sys.sp_getapplock
        @Resource = @resource,
        @LockMode = N'Exclusive',
        @LockOwner = N'Transaction',
        @LockTimeout = 60000;
      IF @lockResult < 0
        THROW 51070, N'Could not acquire the SQL Server migration lock.', 1;
    `);

    let batchCount = 0;
    for (const file of files) {
      const script = readFile(file);
      let fileBatchNumber = 0;
      for (const batch of splitSqlBatches(script)) {
        fileBatchNumber++;
        const request = new mssql.Request(transaction);
        request.timeout = 120000;
        try {
          await request.batch(batch);
        } catch (error) {
          throw new Error(
            `SQL Server migration failed in ${path.basename(file)} batch ${fileBatchNumber}: ${sqlErrorSummary(error)}`,
            { cause: error }
          );
        }
        batchCount++;
      }
    }

    await transaction.commit();
    return { batchCount };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = { MIGRATION_FILES, splitSqlBatches, sqlErrorSummary, applySqlServerMigrations };
