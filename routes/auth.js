// routes/auth.js - register (with email verification), login, resend link, logout.
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const users = require('../models/userModel');
const activity = require('../models/activityModel');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../mailer');
const { flash, requireLogin } = require('../middleware/auth');
const { COLLEGE_CODES, lettersOnly, expectedStudentEmail, STUDENT_EMAIL_DOMAIN } = require('../helpers');

const router = express.Router();
const COST = 12;                                   // bcrypt work factor (course minimum is 10)
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', COST);
// DUMMY_HASH: when the email does not exist we still run one bcrypt compare, so the
// response time does not reveal which emails are registered.
const BASE_URL = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');

// ----- Rate limits: slow down people who guess passwords or spam sign-ups -----
// Login and resend are counted per connection AND per email, so one student guessing a
// password is blocked without blocking a whole computer lab that shares one connection.
const tooMany = (req, res) => res.status(429).render('error', {
  title: 'Too many attempts', message: 'Too many attempts. Please wait a while and try again.' });
const perIpAndEmail = (req) => `${ipKeyGenerator(req.ip)}|${String((req.body && req.body.email) || '').trim().toLowerCase().slice(0, 160)}`;
const base = { standardHeaders: true, legacyHeaders: false, handler: tooMany };
const loginLimiter  = rateLimit({ ...base, windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: perIpAndEmail });
const resendLimiter = rateLimit({ ...base, windowMs: 60 * 60 * 1000, limit: 5,  keyGenerator: perIpAndEmail });
const resetLimiter  = rateLimit({ ...base, windowMs: 60 * 60 * 1000, limit: 5,  keyGenerator: perIpAndEmail });
const signupLimiter = rateLimit({ ...base, windowMs: 60 * 60 * 1000, limit: 30 });

// ----- Verification token: the email gets the token, the database keeps only its hash -----
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
const newToken = () => { const token = crypto.randomBytes(32).toString('hex'); return { token, hash: hashToken(token) }; };

const NAME_RE = /^\p{L}[\p{L} .'-]{0,59}$/u;        // letters, spaces, dot, apostrophe, hyphen
const clean = (v) => String(v || '').trim().replace(/\s+/g, ' ');

router.get('/', (req, res) => res.redirect(req.session.user ? '/dashboard' : '/login'));

// ----- LOGIN -----
router.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('login', { title: 'Log in' });
});

router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const user = await users.findByEmail(email);
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);

    if (!user || !ok) {                            // same message for both cases on purpose
      req.session.oldForm = { email };
      flash(req, 'error', 'Invalid email or password.');
      return res.redirect('/login');
    }
    // Only said AFTER the password was right, so strangers cannot probe which emails exist
    if (!user.email_verified) {
      req.session.oldForm = { email };
      flash(req, 'error', 'Please verify your email first. Open the link we sent you, or request a new one below.');
      return res.redirect('/login');
    }
    // regenerate() = brand-new session id after login (stops session fixation)
    req.session.regenerate((err) => {
      if (err) return next(err);

      req.session.user = {
        id: user.id,
        name: user.full_name,
        email: user.email,
        role: user.role,
        college: user.college
      };

      req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        activity.log({
          actor: { id: user.id, name: user.full_name, role: user.role },
          action: 'login', entity: 'user', entityId: user.id, detail: 'Signed in'
        });
        res.redirect('/dashboard');
      });
    });
  } catch (e) {
    next(e);
  }
});

// ----- REGISTER (students -> role "user") -----
router.get('/register', (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('register', { title: 'Create account' });
});

router.post('/register', signupLimiter, async (req, res, next) => {
  try {
    const first = clean(req.body.first_name);
    const middle = clean(req.body.middle_name);
    const last = clean(req.body.last_name);
    const college = String(req.body.college || '');
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const fullName = [first, middle, last].filter(Boolean).join(' ');

    let problem = null;

    if (!NAME_RE.test(first) || !NAME_RE.test(last) ||
        (middle && !NAME_RE.test(middle)) ||
        !lettersOnly(first) || !lettersOnly(last) ||
        fullName.length > 120) {
      problem = 'Please enter your first and last name using letters only (middle name is optional).';
    } else if (!COLLEGE_CODES.includes(college)) {
      problem = 'Please choose your college.';
    } else if (email !== expectedStudentEmail(first, last)) {
      problem = 'Only CSPC student emails in the right format are accepted';
    } else if (Buffer.byteLength(password) < 10 ||
               Buffer.byteLength(password) > 72) {
      problem = 'Password must be 10 to 72 characters.';
    } else if (password !== String(req.body.confirm || '')) {
      problem = 'Passwords do not match.';
    }

    if (problem) {
      req.session.oldForm = { first_name: first, middle_name: middle, last_name: last, college, email };
      flash(req, 'error', problem);
      return res.redirect('/register');
    }

    const inUse = () => {
      req.session.oldForm = { first_name: first, middle_name: middle, last_name: last, college, email };
      flash(req, 'error', 'This CSPC email is already in use, so you cannot create another account with it. Please log in instead.');
      return res.redirect('/register');
    };

    const existing = await users.findByEmail(email);

    if (existing && existing.email_verified) return inUse();

    const hash = await bcrypt.hash(password, COST);
    const { token, hash: tokenHash } = newToken();
    let sent = true;

    try {
      if (existing) {
        if (!(await users.replaceUnverified({
          id: existing.id,
          fullName,
          passwordHash: hash,
          college,
          tokenHash
        }))) return inUse();
      } else {
        await users.create({
          fullName,
          email,
          passwordHash: hash,
          college,
          tokenHash
        });
      }

      await sendVerificationEmail(
        email,
        first,
        `${BASE_URL}/verify/${token}`
      );
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return inUse();

      console.error('Sign-up error:', e.message);
      sent = false;
    }

    if (sent) {
      flash(req, 'success', `A verification link was sent to ${email}. Open it within 24 hours, then log in.`);
    } else {
      flash(req, 'error', 'Your account was created, but we could not send the email. Use "Resend verification email" in a few minutes.');
    }

    res.redirect('/login');
  } catch (e) {
    next(e);
  }
});
// ----- VERIFY (the link in the email) -----
router.get('/verify/:token', async (req, res, next) => {
  try {
    const token = String(req.params.token || '');
    const ok = /^[0-9a-f]{64}$/.test(token) && (await users.verifyByTokenHash(hashToken(token)));
    flash(req, ok ? 'success' : 'error',
      ok ? 'Email verified! You can log in now.'
         : 'This verification link is invalid or has expired. Request a new one below.');
    res.redirect(ok ? '/login' : '/resend-verification');
  } catch (e) { next(e); }
});

// ----- RESEND the verification email -----
router.get('/resend-verification', (req, res) => res.render('resend', { title: 'Resend verification' }));

router.post('/resend-verification', resendLimiter, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const user = email ? await users.findByEmail(email) : null;
    if (user && user.role === 'user' && !user.email_verified) {
      const { token, hash } = newToken();
      await users.setVerifyToken(user.id, hash);
      try { await sendVerificationEmail(user.email, user.full_name.split(' ')[0], `${BASE_URL}/verify/${token}`); }
      catch (e) { console.error('Mail error:', e.message); }
    }
    flash(req, 'success', 'If that email has an unverified account, a new verification link was sent.');
    res.redirect('/login');
  } catch (e) { next(e); }
});

// ----- FORGOT PASSWORD -----
router.get('/forgot-password', (req, res) => {
  if (req.session.user) return res.redirect('/account');
  res.render('forgot', { title: 'Forgot password' });
});

router.post('/forgot-password', resetLimiter, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const user = email ? await users.findByEmail(email) : null;
    if (user && user.email_verified) {
      const { token, hash } = newToken();
      await users.setResetToken(user.id, hash);
      try {
        await sendPasswordResetEmail(user.email, user.full_name.split(' ')[0], `${BASE_URL}/reset-password/${token}`);
      } catch (e) {
        console.error('Password reset mail error:', e.message);
      }
    }
    // Same message whether the address exists or not (no account probing).
    flash(req, 'success', 'If that email has an account, a password reset link was sent. Check your inbox within the next hour.');
    res.redirect('/login');
  } catch (e) { next(e); }
});

// ----- RESET PASSWORD (the link in the email) -----
router.get('/reset-password/:token', (req, res) => {
  if (req.session.user) return res.redirect('/account');
  const token = String(req.params.token || '');
  if (!/^[0-9a-f]{64}$/.test(token)) {
    flash(req, 'error', 'That password reset link is invalid or has expired.');
    return res.redirect('/forgot-password');
  }
  res.render('reset', { title: 'Reset password', token });
});

router.post('/reset-password/:token', async (req, res, next) => {
  try {
    const token = String(req.params.token || '');
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');
    if (!/^[0-9a-f]{64}$/.test(token)) {
      flash(req, 'error', 'That password reset link is invalid or has expired.');
      return res.redirect('/forgot-password');
    }
    if (Buffer.byteLength(password) < 10 || Buffer.byteLength(password) > 72) {
      flash(req, 'error', 'Password must be 10 to 72 characters.');
      return res.redirect(`/reset-password/${token}`);
    }
    if (password !== confirm) {
      flash(req, 'error', 'Passwords do not match.');
      return res.redirect(`/reset-password/${token}`);
    }
    const hash = await bcrypt.hash(password, COST);
    if (!(await users.resetByTokenHash(hashToken(token), hash))) {
      flash(req, 'error', 'That password reset link is invalid or has expired.');
      return res.redirect('/forgot-password');
    }
    activity.log({ actor: null, action: 'password_reset', entity: 'user', detail: 'Password reset via e-mail link' });
    flash(req, 'success', 'Your password has been changed. You can log in now.');
    res.redirect('/login');
  } catch (e) { next(e); }
});

// ----- ACCOUNT (profile + change password) -----
router.get('/account', requireLogin, async (req, res, next) => {
  try {
    const me = await users.findById(req.session.user.id);
    res.render('account', { title: 'My Account', me });
  } catch (e) { next(e); }
});

router.post('/account/password', requireLogin, async (req, res, next) => {
  try {
    const user = await users.findByEmail(req.session.user.email);
    const current = String(req.body.current_password || '');
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');

    if (!user || !(await bcrypt.compare(current, user.password_hash))) {
      flash(req, 'error', 'Your current password is not correct.');
      return res.redirect('/account');
    }
    if (Buffer.byteLength(password) < 10 || Buffer.byteLength(password) > 72) {
      flash(req, 'error', 'New password must be 10 to 72 characters.');
      return res.redirect('/account');
    }
    if (password !== confirm) {
      flash(req, 'error', 'New passwords do not match.');
      return res.redirect('/account');
    }
    await users.updatePassword(user.id, await bcrypt.hash(password, COST));
    activity.log({ actor: req.session.user, action: 'password_change', entity: 'user',
                   entityId: user.id, detail: 'Changed own password' });
    flash(req, 'success', 'Your password has been updated.');
    res.redirect('/account');
  } catch (e) { next(e); }
});

// ----- LOGOUT (POST + CSRF token, so another site cannot log you out) -----
router.post('/logout', (req, res) => {
  const actor = req.session.user || null;
  req.session.destroy(() => {
    res.clearCookie('sid');
    if (actor) {
      activity.log({ actor, action: 'logout', entity: 'user', entityId: actor.id, detail: 'Signed out' });
    }
    res.redirect('/login');
  });
});

module.exports = router;