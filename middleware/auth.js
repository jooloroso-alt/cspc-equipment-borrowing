// middleware/auth.js - route guards.
const crypto = require('crypto');
const { isManager, isSuperAdmin } = require('../helpers');

// requireLogin: any signed-in person.
function requireLogin(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  next();
}

// Super admin only: every college, every action.
function requireSuperAdmin(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  if (!isSuperAdmin(req.session.user)) {
    return res.status(403).render('error', { title: 'Forbidden', message: 'This page is for the property office super admin only.' });
  }
  next();
}

// Managers: the super admin OR a College Staff account (scoped by college in the route).
function requireManager(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  if (!isManager(req.session.user)) {
    return res.status(403).render('error', { title: 'Forbidden', message: 'This page is for property office staff only.' });
  }
  next();
}

// Kept as an alias for older code; new code should use requireSuperAdmin/requireManager.
const requireAdmin = requireSuperAdmin;

// Borrowing pages are for students. Managers handle requests instead of making them.
function requireUser(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  if (isManager(req.session.user)) return res.redirect('/reservations');
  next();
}

// Is the CSRF token sent with a form the same as the one saved in this session?
function csrfValid(req, sent) {
  const a = Buffer.from(String(sent || ''));
  const b = Buffer.from(String(req.session.csrf || ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// One-time message shown after a redirect (e.g. "Reservation approved.")
function flash(req, type, text) {
  req.session.flash = { type, text };
}

module.exports = { requireLogin, requireSuperAdmin, requireAdmin, requireManager, requireUser, csrfValid, flash };