// reminders.js - sends due-date, overdue and daily admin summary e-mails in the background.
// Every reminder is only sent once, because the two *_reminder_sent flags are stored in the
// database. The summary uses app_meta to remember the last date it was sent.
const R = require('./models/reservationModel');
const { db } = require('./db');
const { sendReservationNotice, sendAdminDigest } = require('./mailer');

let running = false;

async function sendReminders() {
  const { due, overdue } = await R.remindersDue();
  for (const id of due) {
    try {
      const details = await R.findDetails(id);
      await sendReservationNotice(details, 'reminder');
      await R.markReminder(id, 'due');
    } catch (e) {
      console.error(`Due reminder ${id} failed:`, e.message);
    }
  }
  for (const id of overdue) {
    try {
      const details = await R.findDetails(id);
      await sendReservationNotice(details, 'overdue');
      await R.markReminder(id, 'overdue');
    } catch (e) {
      console.error(`Overdue reminder ${id} failed:`, e.message);
    }
  }
}

async function sendDailyDigest() {
  const today = new Date().toISOString().slice(0, 10);
  const [[last]] = await db.query(
    "SELECT meta_value FROM app_meta WHERE meta_key = 'admin_digest_date'");
  if (last && last.meta_value === today) return;

  const [[counts]] = await db.query(`
    SELECT
      COALESCE(SUM(status = 'in_approval'), 0) AS pending,
      COALESCE(SUM(status = 'checked_out'
                   AND due_date IS NOT NULL AND due_date < NOW()), 0) AS overdue
    FROM reservations`);
  const [[users]] = await db.query(
    'SELECT COUNT(*) AS n FROM users WHERE email_verified = 0');

  await sendAdminDigest({
    pending: Number(counts.pending),
    overdue: Number(counts.overdue),
    unverified: Number(users.n)
  });

  // College staff get their own scoped summary.
  const [staffColleges] = await db.query(
    `SELECT DISTINCT college FROM users
     WHERE role = 'admin' AND college IS NOT NULL AND email_verified = 1`);
  for (const { college } of staffColleges) {
    const [[own]] = await db.query(`
      SELECT
        COALESCE(SUM(r.status = 'in_approval'), 0) AS pending,
        COALESCE(SUM(r.status = 'checked_out'
                     AND r.due_date IS NOT NULL AND r.due_date < NOW()), 0) AS overdue
      FROM reservations r JOIN assets a ON a.id = r.asset_id
      WHERE a.college = ?`, [college]);
    const [[ownUsers]] = await db.query(
      'SELECT COUNT(*) AS n FROM users WHERE email_verified = 0 AND college = ?', [college]);
    await sendAdminDigest({
      pending: Number(own.pending),
      overdue: Number(own.overdue),
      unverified: Number(ownUsers.n),
      college
    });
  }
  await db.query(
    `INSERT INTO app_meta (meta_key, meta_value) VALUES ('admin_digest_date', ?)
     ON DUPLICATE KEY UPDATE meta_value = VALUES(meta_value)`, [today]);
}

async function run() {
  if (running) return;
  running = true;
  try {
    await sendReminders();
    // A daily summary at 08:00 local time, checked every run.
    if (new Date().getHours() >= 8) await sendDailyDigest();
  } catch (e) {
    console.error('Reminder run failed:', e.message);
  } finally {
    running = false;
  }
}

function start() {
  // First run shortly after boot, then every 30 minutes.
  setTimeout(run, 10 * 1000).unref();
  setInterval(run, 30 * 60 * 1000).unref();
}

module.exports = { run, start };
