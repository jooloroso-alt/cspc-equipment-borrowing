// routes/activity.js - the super admin's full audit log.
const express = require('express');
const activity = require('../models/activityModel');
const { requireSuperAdmin } = require('../middleware/auth');

const router = express.Router();

router.get('/activity', requireSuperAdmin, async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const result = await activity.list({ page, perPage: 50 });
    res.render('activity', { title: 'Activity Log', ...result });
  } catch (e) { next(e); }
});

module.exports = router;
