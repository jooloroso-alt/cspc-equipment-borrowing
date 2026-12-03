// routes/dashboard.js - role-aware dashboard summary.
// Super admin: all colleges. College staff: their college only. Student: own activity.
const express = require('express');
const router = express.Router();
const { db } = require('../db');
const activity = require('../models/activityModel');
const waitlist = require('../models/waitlistModel');
const { requireLogin } = require('../middleware/auth');
const { isSuperAdmin, isCollegeStaff, isManager } = require('../helpers');

router.get('/dashboard', requireLogin, async (req, res, next) => {
  try {
    const user = req.session.user;
    const superAdmin = isSuperAdmin(user);
    const staff = isCollegeStaff(user);
    const manager = isManager(user);
    const college = staff ? user.college : null;         // null = all colleges for the super admin
    const assetCollege = manager ? college : user.college; // students also see only their college

    // Equipment totals: all colleges for the super admin, own college for staff and students.
    const [assetRows] = assetCollege
      ? await db.query(`
          SELECT COUNT(*) AS total_assets,
                 COALESCE(SUM(quantity), 0) AS total_units
          FROM assets
          WHERE college = ?
        `, [assetCollege])
      : await db.query(`
          SELECT COUNT(*) AS total_assets,
                 COALESCE(SUM(quantity), 0) AS total_units
          FROM assets
        `);
    const assets = assetRows[0];

    const statSql = `
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(r.status = 'in_approval'), 0) AS pending,
        COALESCE(SUM(r.status = 'checked_out'), 0) AS checked_out,
        COALESCE(SUM(r.status = 'returned'), 0) AS returned,
        COALESCE(SUM(CASE WHEN r.status = 'checked_out' THEN r.qty ELSE 0 END), 0) AS borrowed_units,
        COALESCE(SUM(
          r.status = 'checked_out'
          AND r.due_date IS NOT NULL AND r.due_date < NOW()
        ), 0) AS overdue
      FROM reservations r`;

    let reservationRows;
    if (superAdmin) {
      [reservationRows] = await db.query(statSql);
    } else if (staff) {
      [reservationRows] = await db.query(
        `${statSql} JOIN assets a ON a.id = r.asset_id WHERE a.college = ?`, [college]);
    } else {
      [reservationRows] = await db.query(`${statSql} WHERE r.user_id = ?`, [user.id]);
    }

    const view = {
      title: 'Dashboard',
      assets,
      reservationStats: reservationRows[0],
      pendingList: [], overdueList: [], colleges: [], trend: [], recentActivity: [],
      upcoming: [], waitlist: []
    };

    if (manager) {
      const collegeClause = college ? ' AND a.college = ?' : '';
      const params = college ? [college] : [];

      const [[pending], [overdue], [colleges], [trend], recent, waiting] = await Promise.all([
        db.query(`
          SELECT r.id, r.qty, r.start_date, r.due_date, r.status,
                 a.name AS asset_name, a.asset_tag, u.full_name AS requested_by
          FROM reservations r JOIN assets a ON a.id = r.asset_id
          JOIN users u ON u.id = r.user_id
          WHERE r.status = 'in_approval'${collegeClause}
          ORDER BY r.start_date ASC LIMIT 6`, params),
        db.query(`
          SELECT r.id, r.qty, r.start_date, r.due_date,
                 a.name AS asset_name, a.asset_tag, u.full_name AS requested_by
          FROM reservations r JOIN assets a ON a.id = r.asset_id
          JOIN users u ON u.id = r.user_id
          WHERE r.status = 'checked_out'
            AND r.due_date IS NOT NULL AND r.due_date < NOW()${collegeClause}
          ORDER BY r.due_date ASC LIMIT 6`, params),
        db.query(`
          SELECT a.college,
                 COUNT(*) AS item_types,
                 COALESCE(SUM(a.quantity), 0) AS units,
                 COALESCE(SUM(a.maintenance_qty), 0) AS maintenance,
                 COALESCE((SELECT SUM(r.qty)
                           FROM reservations r JOIN assets x ON x.id = r.asset_id
                           WHERE x.college = a.college AND r.status = 'checked_out'), 0) AS borrowed
          FROM assets a
          ${college ? 'WHERE a.college = ?' : ''}
          GROUP BY a.college ORDER BY a.college`, params),
        db.query(`
          SELECT DATE_FORMAT(r.start_date, '%Y-%m') AS ym,
                 COUNT(*) AS total,
                 COALESCE(SUM(r.status = 'returned'), 0) AS returned
          FROM reservations r
          ${college ? 'JOIN assets a ON a.id = r.asset_id' : ''}
          WHERE r.start_date >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 5 MONTH), '%Y-%m-01')
            ${college ? 'AND a.college = ?' : ''}
          GROUP BY ym ORDER BY ym`, params),
        superAdmin ? activity.recent(8) : [],
        waitlist.listForCollege(college, 8)
      ]);
      view.pendingList = pending;
      view.overdueList = overdue;
      view.colleges = colleges;
      view.recentActivity = recent;
      view.waitlist = waiting;

      // Fill missing months so the chart always shows six bars.
      const byMonth = new Map(trend.map((t) => [t.ym, t]));
      const now = new Date();
      for (let i = 5; i >= 0; i -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const row = byMonth.get(key) || { total: 0, returned: 0 };
        view.trend.push({
          key,
          label: d.toLocaleDateString('en-US', { month: 'short' }),
          total: Number(row.total),
          returned: Number(row.returned)
        });
      }
      view.trendMax = Math.max(1, ...view.trend.map((t) => t.total));
    } else {
      const [[upcoming], waitRows] = await Promise.all([
        db.query(`
          SELECT r.id, r.status, r.qty, r.start_date, r.due_date,
                 a.name AS asset_name, a.asset_tag
          FROM reservations r JOIN assets a ON a.id = r.asset_id
          WHERE r.user_id = ? AND r.status IN ('in_approval', 'approved', 'checked_out')
          ORDER BY r.start_date ASC LIMIT 5`, [user.id]),
        waitlist.listForUser(user.id)
      ]);
      view.upcoming = upcoming;
      view.waitlist = waitRows;
    }

    res.render('dashboard', view);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
