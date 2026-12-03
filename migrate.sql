-- =====================================================================
-- migrate.sql  -  ONE-TIME upgrade for existing TiDB / MySQL databases
--
-- The app's normal database user only has SELECT/INSERT/UPDATE/DELETE/CREATE,
-- so it cannot ALTER tables. Run this file ONCE in the TiDB Cloud console:
--   1. Open your cluster  ->  SQL Editor
--   2. Connect as the cluster ADMIN user (the one ending in ".root")
--   3. Select database "equipment_borrowing"
--   4. Paste this whole file and run it
--
-- After that, `node migrate.js` (and `npm start`) will see that everything
-- already exists and change nothing. No data is dropped.
--
-- If a statement says "Duplicate column name" / "Duplicate key name",
-- that item was already applied - just skip it and continue.
-- =====================================================================
USE equipment_borrowing;

-- ---- Password reset + account page ---------------------------------
ALTER TABLE users ADD COLUMN reset_token_hash CHAR(64) NULL;
ALTER TABLE users ADD COLUMN reset_expires DATETIME NULL;

-- ---- Reservations: reminders, check-in/out times, condition, series --
ALTER TABLE reservations ADD COLUMN due_reminder_sent     TINYINT(1) NOT NULL DEFAULT 0;
ALTER TABLE reservations ADD COLUMN overdue_reminder_sent  TINYINT(1) NOT NULL DEFAULT 0;
ALTER TABLE reservations ADD COLUMN checked_out_at          DATETIME NULL;
ALTER TABLE reservations ADD COLUMN returned_at             DATETIME NULL;
ALTER TABLE reservations ADD COLUMN condition_out           VARCHAR(255) NULL;
ALTER TABLE reservations ADD COLUMN condition_in            VARCHAR(255) NULL;
ALTER TABLE reservations ADD COLUMN damage_notes            VARCHAR(255) NULL;
ALTER TABLE reservations ADD COLUMN series_id               CHAR(32) NULL;
ALTER TABLE reservations ADD INDEX idx_res_series (series_id);

-- ---- Audit trail ----------------------------------------------------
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
);

-- ---- Waitlist -------------------------------------------------------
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
);

-- ---- Condition / repair history ------------------------------------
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
);

-- ---- Tiny key/value table for scheduled jobs ------------------------
CREATE TABLE IF NOT EXISTS app_meta (
  meta_key    VARCHAR(60) PRIMARY KEY,
  meta_value  VARCHAR(255) NULL,
  updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
