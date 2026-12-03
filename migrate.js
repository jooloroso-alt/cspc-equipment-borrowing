// migrate.js - safe, additive database changes.
// Runs automatically when the app starts, and can be run by hand with:  npm run migrate
// Nothing here drops data: it only adds missing columns and tables.
//
// If the database user is not allowed to ALTER tables (common with a restricted
// TiDB Cloud account), run the prepared migrate.sql ONCE as the cluster admin:
// TiDB Cloud console -> SQL Editor -> connect as the ".root" user -> run migrate.sql.

const { db } = require('./db');

async function hasColumn(table, column) {
  const [rows] = await db.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
  return rows.length > 0;
}

async function addColumn(table, column, definition) {
  if (!(await hasColumn(table, column))) {
    await db.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
    console.log(`[migrate] added ${table}.${column}`);
  }
}

// Same idea for indexes: only ALTER when the index is really missing, so a
// database that was already upgraded by hand (see migrate.sql) stays untouched.
async function addIndex(table, index, definition) {
  const [rows] = await db.query(
    `SELECT 1 FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`,
    [table, index]
  );
  if (rows.length) return;
  try {
    await db.query(`ALTER TABLE \`${table}\` ADD INDEX ${definition}`);
    console.log(`[migrate] added ${table}.${index}`);
  } catch (e) {
    if (e.code !== 'ER_DUP_KEYNAME') throw e;
  }
}

async function run() {
  // ---- Existing databases may predate the per-asset maintenance counter ----
  await addColumn('assets', 'maintenance_qty', 'maintenance_qty INT NOT NULL DEFAULT 0');

  // ---- Password reset + account page ----
  await addColumn('users', 'reset_token_hash', 'reset_token_hash CHAR(64) NULL');
  await addColumn('users', 'reset_expires', 'reset_expires DATETIME NULL');

  // ---- Reservation extras (reminders, condition report, recurring series) ----
  await addColumn('reservations', 'due_reminder_sent', 'due_reminder_sent TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('reservations', 'overdue_reminder_sent', 'overdue_reminder_sent TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('reservations', 'checked_out_at', 'checked_out_at DATETIME NULL');
  await addColumn('reservations', 'returned_at', 'returned_at DATETIME NULL');
  await addColumn('reservations', 'condition_out', 'condition_out VARCHAR(255) NULL');
  await addColumn('reservations', 'condition_in', 'condition_in VARCHAR(255) NULL');
  await addColumn('reservations', 'damage_notes', 'damage_notes VARCHAR(255) NULL');
  await addColumn('reservations', 'series_id', 'series_id CHAR(32) NULL');

  // ---- Materialised timestamps make reports and audit entries much easier ----
  await addIndex('reservations', 'idx_res_series', 'idx_res_series (series_id)');

  // ---- Audit trail ----
  await db.query(`
    CREATE TABLE IF NOT EXISTS activity_log (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      actor_id    INT NULL,
      actor_name  VARCHAR(120) NULL,
      actor_role  ENUM('user','admin') NULL,
      action      VARCHAR(40) NOT NULL,
      entity      VARCHAR(30) NULL,
      entity_id   INT NULL,
      detail      VARCHAR(255) NULL,
      created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_activity_created (created_at)
    )`);

  // ---- Waitlist ----
  await db.query(`
    CREATE TABLE IF NOT EXISTS waitlist (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      asset_id    INT NOT NULL,
      user_id     INT NOT NULL,
      qty         INT NOT NULL DEFAULT 1,
      start_date  DATETIME NULL,
      due_date    DATETIME NULL,
      notified    TINYINT(1) NOT NULL DEFAULT 0,
      created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_waitlist_asset (asset_id, notified)
    )`);

  // ---- Condition / repair history ----
  await db.query(`
    CREATE TABLE IF NOT EXISTS maintenance_log (
      id              INT AUTO_INCREMENT PRIMARY KEY,
      asset_id        INT NOT NULL,
      reservation_id  INT NULL,
      actor_id        INT NULL,
      actor_name      VARCHAR(120) NULL,
      condition_note  VARCHAR(255) NULL,
      damage_note     VARCHAR(255) NULL,
      created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_maintenance_asset (asset_id, created_at)
    )`);

  // ---- Tiny key/value table for scheduled jobs (e.g. the last digest date) ----
  await db.query(`
    CREATE TABLE IF NOT EXISTS app_meta (
      meta_key    VARCHAR(60) PRIMARY KEY,
      meta_value  VARCHAR(255) NULL,
      updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);

  console.log('[migrate] database is up to date');
}

module.exports = { run };

if (require.main === module) {
  run()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[migrate] failed:', err.message);
      if (/command denied|access denied/i.test(err.message)) {
        console.error('[migrate] The database user cannot change tables. Run migrate.sql once in the TiDB Cloud SQL Editor as the admin (.root) user.');
      }
      process.exit(1);
    });
}
