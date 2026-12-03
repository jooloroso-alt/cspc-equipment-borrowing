// models/activityModel.js - who did what, when (manager accountability).
const { db } = require('../db');

// actor = req.session.user ({ id, name, role, college })
async function log({ actor, action, entity, entityId, detail }) {
  try {
    await db.query(
      `INSERT INTO activity_log (actor_id, actor_name, actor_role, action, entity, entity_id, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [actor && actor.id || null, actor && actor.name || null, actor && actor.role || null,
       String(action).slice(0, 40), entity ? String(entity).slice(0, 30) : null,
       Number.isInteger(entityId) ? entityId : null, detail ? String(detail).slice(0, 255) : null]);
  } catch (e) {
    // Never let an audit write break the real action.
    console.error('Activity log failed:', e.message);
  }
}

// College staff may only read actions that touch their own college. An action
// belongs to a college when the actor belongs to it, or when its entity is an
// asset / reservation that belongs to it.
function collegeClause(college) {
  if (!college) return { clause: '', params: [] };
  return {
    clause: `WHERE (u.college = ?
              OR (al.entity = 'asset' AND EXISTS (
                    SELECT 1 FROM assets x WHERE x.id = al.entity_id AND x.college = ?))
              OR (al.entity = 'reservation' AND EXISTS (
                    SELECT 1 FROM reservations r JOIN assets x ON x.id = r.asset_id
                    WHERE r.id = al.entity_id AND x.college = ?)))`,
    params: [college, college, college]
  };
}

async function recent(limit = 10, college = null) {
  const n = Math.max(1, Math.min(50, Number(limit) || 10));
  const { clause, params } = collegeClause(college);
  const [rows] = await db.query(
    `SELECT al.*, u.college AS actor_college
     FROM activity_log al LEFT JOIN users u ON u.id = al.actor_id
     ${clause} ORDER BY al.id DESC LIMIT ?`, params.concat(n));
  return rows;
}

async function list({ page = 1, perPage = 50, college = null } = {}) {
  const size = Math.max(10, Math.min(100, Number(perPage) || 50));
  const p = Math.max(1, Number(page) || 1);
  const { clause, params } = collegeClause(college);
  const [[countRow]] = await db.query(
    `SELECT COUNT(*) AS total FROM activity_log al LEFT JOIN users u ON u.id = al.actor_id ${clause}`,
    params);
  const [rows] = await db.query(
    `SELECT al.*, u.college AS actor_college
     FROM activity_log al LEFT JOIN users u ON u.id = al.actor_id
     ${clause} ORDER BY al.id DESC LIMIT ? OFFSET ?`,
    params.concat([size, (p - 1) * size]));
  return { rows, total: Number(countRow.total), page: p, perPage: size,
           pages: Math.max(1, Math.ceil(Number(countRow.total) / size)) };
}

module.exports = { log, recent, list };
