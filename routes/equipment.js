// routes/equipment.js - students can browse only their own college's equipment.
const express = require('express');
const A = require('../models/assetModel');
const { requireUser } = require('../middleware/auth');
const { COLLEGES } = require('../helpers');

const router = express.Router();

router.get('/equipment', requireUser, async (req, res, next) => {
  try {
    const college = COLLEGES.find((c) => c.code === req.session.user.college);
    if (!college) {
      return res.status(403).render('error', {
        title: 'No college',
        message: 'Your account has no college. Please contact the property office.'
      });
    }

    const filters = {
      q: String(req.query.q || '').trim().slice(0, 60),
      category: String(req.query.category || '').trim().slice(0, 60)
    };

    const allItems = await A.list(college.code);
    const categories = [...new Set(allItems.map((a) => a.category).filter(Boolean))].sort();
    const term = filters.q.toLowerCase();

    const items = allItems.filter((a) => {
      const matchesSearch = !term ||
        [a.name, a.asset_tag, a.category].some((v) => String(v || '').toLowerCase().includes(term));
      const matchesCategory = !filters.category || a.category === filters.category;
      return matchesSearch && matchesCategory;
    });

    res.render('equipment', { title: 'Equipment', college, items, categories, filters });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
