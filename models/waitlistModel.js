// models/waitlistModel.js - students waiting for equipment that is fully booked.
const { db } = require('../db');

async function add({ assetId, userId, qty, start, due }) {
  // Do not create the same request twice in a row.
  const [same] = await db.query(
    `SELECT id FROM waitlist
     WHERE asset_id = ? AND user_id = ? AND notified = 0
       AND qty = ? AND (start_date <=> ?) AND (due_date <=> ?) LIMIT 1`,
    [assetId, userId, qty, start || null, due || null]);
  if (same.length) return same[0].id;
  const [r] = await db.query(
    `INSERT INTO waitlist (asset_id, user_id, qty, start_date, due_date)
     VALUES (?, ?, ?, ?, ?)`, [assetId, userId, qty, start || null, due || null]);
  return r.insertId;
}

async function pendingForAsset(assetId) {
  const [rows] = await db.query(
    `SELECT w.id, w.qty, w.start_date, w.due_date, w.created_at,
            u.id AS user_id, u.full_name, u.email
     FROM waitlist w JOIN users u ON u.id = w.user_id
     WHERE w.asset_id = ? AND w.notified = 0
     ORDER BY w.id`, [assetId]);
  return rows;
}

async function markNotified(id) {
  await db.query('UPDATE waitlist SET notified = 1 WHERE id = ?', [id]);
}

async function countForAsset(assetId) {
  const [[row]] = await db.query(
    'SELECT COUNT(*) AS n FROM waitlist WHERE asset_id = ? AND notified = 0', [assetId]);
  return Number(row.n);
}

async function listForUser(userId) {
  const [rows] = await db.query(
    `SELECT w.*, a.name AS asset_name, a.asset_tag, a.college
     FROM waitlist w JOIN assets a ON a.id = w.asset_id
     WHERE w.user_id = ? ORDER BY w.id DESC LIMIT 50`, [userId]);
  return rows;
}

// Managers see the pending waitlist for all colleges (super admin) or their own.
async function listForCollege(college = null, limit = 8) {
  const size = Math.max(1, Math.min(50, Number(limit) || 8));
  const params = [];
  let where = 'WHERE w.notified = 0';
  if (college) { where += ' AND a.college = ?'; params.push(college); }
  const [rows] = await db.query(
    `SELECT w.*, a.name AS asset_name, a.asset_tag, a.college,
            u.full_name AS requested_by
     FROM waitlist w
     JOIN assets a ON a.id = w.asset_id
     JOIN users u ON u.id = w.user_id
     ${where} ORDER BY w.id ASC LIMIT ?`, params.concat(size));
  return rows;
}

module.exports = { add, pendingForAsset, markNotified, countForAsset, listForUser, listForCollege };
