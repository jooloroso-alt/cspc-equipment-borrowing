// routes/staff.js - super-admin-only management of College Staff accounts.
// Staff are stored as admin accounts WITH a college; the super admin has no college.
const express = require('express');
const bcrypt = require('bcrypt');
const users = require('../models/userModel');
const activity = require('../models/activityModel');
const { requireSuperAdmin, flash } = require('../middleware/auth');
const { COLLEGE_CODES } = require('../helpers');

const router = express.Router();
const COST = 12;
const clean = (v) => String(v || '').trim().replace(/\s+/g, ' ');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_RE = /^\p{L}[\p{L} .'-]{1,119}$/u;

router.get('/staff', requireSuperAdmin, async (req, res, next) => {
  try {
    res.render('staff', { title: 'Staff Accounts', staff: await users.listStaff() });
  } catch (e) { next(e); }
});

router.post('/staff', requireSuperAdmin, async (req, res, next) => {
  try {
    const fullName = clean(req.body.full_name);
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 160);
    const college = String(req.body.college || '');
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');

    const fail = (message) => {
      req.session.oldForm = { full_name: fullName, email, college };
      flash(req, 'error', message);
      return res.redirect('/staff');
    };

    if (!NAME_RE.test(fullName)) return fail('Enter the staff member\'s full name (letters only).');
    if (!EMAIL_RE.test(email)) return fail('Enter a valid official email address.');
    if (!COLLEGE_CODES.includes(college)) return fail('Please choose the college this staff member handles.');
    if (Buffer.byteLength(password) < 10 || Buffer.byteLength(password) > 72) {
      return fail('Password must be 10 to 72 characters.');
    }
    if (password !== confirm) return fail('Passwords do not match.');
    if (await users.findByEmail(email)) return fail('That email already has an account.');

    const id = await users.createStaff({
      fullName, email, college, passwordHash: await bcrypt.hash(password, COST)
    });
    await activity.log({
      actor: req.session.user, action: 'staff_create', entity: 'user', entityId: id,
      detail: `${fullName} (${college} staff)`
    });
    flash(req, 'success', `${fullName} can now manage ${college} equipment and reservations.`);
    res.redirect('/staff');
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      flash(req, 'error', 'That email already has an account.');
      return res.redirect('/staff');
    }
    next(e);
  }
});

router.post('/staff/:id/password', requireSuperAdmin, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const staff = Number.isInteger(id) ? await users.findStaffById(id) : null;
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');

    if (!staff) {
      flash(req, 'error', 'That staff account was not found.');
      return res.redirect('/staff');
    }
    if (Buffer.byteLength(password) < 10 || Buffer.byteLength(password) > 72) {
      flash(req, 'error', 'Password must be 10 to 72 characters.');
      return res.redirect('/staff');
    }
    if (password !== confirm) {
      flash(req, 'error', 'Passwords do not match.');
      return res.redirect('/staff');
    }

    await users.updatePassword(id, await bcrypt.hash(password, COST));
    await activity.log({
      actor: req.session.user, action: 'staff_password_reset', entity: 'user', entityId: id,
      detail: `${staff.full_name} (${staff.college} staff)`
    });
    flash(req, 'success', `Password reset for ${staff.full_name}.`);
    res.redirect('/staff');
  } catch (e) { next(e); }
});

router.post('/staff/:id/delete', requireSuperAdmin, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const staff = Number.isInteger(id) ? await users.findStaffById(id) : null;
    if (!staff) {
      flash(req, 'error', 'That staff account was not found.');
      return res.redirect('/staff');
    }
    await users.deleteStaff(id);
    await activity.log({
      actor: req.session.user, action: 'staff_delete', entity: 'user', entityId: id,
      detail: `${staff.full_name} (${staff.college} staff)`
    });
    flash(req, 'success', `${staff.full_name}'s staff account was removed.`);
    res.redirect('/staff');
  } catch (e) { next(e); }
});

module.exports = router;
