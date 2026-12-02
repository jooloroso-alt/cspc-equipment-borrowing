// routes/dashboard.js - role-aware dashboard summary.
const express = require('express');
const router = express.Router();
const { db } = require('../db');
const { requireLogin } = require('../middleware/auth');

router.get('/dashboard', requireLogin, async (req, res, next) => {
  try {
    const user = req.session.user;
    const isAdmin = user.role === 'admin';

    const [[assets]] = await db.query(`
      SELECT COUNT(*) AS total_assets,
             COALESCE(SUM(quantity), 0) AS total_units
      FROM assets
    `);

    const sql = `
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(status = 'in_approval'), 0) AS pending,
        COALESCE(SUM(status = 'checked_out'), 0) AS checked_out,
        COALESCE(SUM(status = 'returned'), 0) AS returned,
        COALESCE(SUM(CASE WHEN status = 'checked_out' THEN qty ELSE 0 END), 0) AS borrowed_units,
        COALESCE(SUM(
          status IN ('in_approval', 'approved', 'checked_out')
          AND due_date IS NOT NULL AND due_date < NOW()
        ), 0) AS overdue
      FROM reservations
      ${isAdmin ? '' : 'WHERE user_id = ?'}
    `;

    const [reservationRows] = isAdmin
      ? await db.query(sql)
      : await db.query(sql, [user.id]);

    res.render('dashboard', {
      title: 'Dashboard',
      assets,
      reservationStats: reservationRows[0]
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
