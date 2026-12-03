// routes/booking.js - calendar (month/week) + booking form, for students only.
// Everything is limited to the college saved on the student's account.
const crypto = require('crypto');
const express = require('express');
const R = require('../models/reservationModel');
const A = require('../models/assetModel');
const activity = require('../models/activityModel');
const waitlist = require('../models/waitlistModel');
const { requireUser, flash } = require('../middleware/auth');
const { ymd, fmtTime, toInputValue, toSqlDateTime } = require('../helpers');
const { sendAdminNewReservationNotice } = require('../mailer');

const router = express.Router();

const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date();
  d.setHours(0, 0, 0, 0);
  return isNaN(d) ? new Date(new Date().setHours(0, 0, 0, 0)) : d;
}

// GET /booking?view=month|week&date=YYYY-MM-DD
router.get('/booking', requireUser, async (req, res, next) => {
  try {
    const me = req.session.user;
    if (!me.college) {
      return res.status(403).render('error', { title: 'No college', message: 'Your account has no college. Please contact the property office.' });
    }
    const view = req.query.view === 'week' ? 'week' : 'month';
    const anchor = parseYmd(req.query.date);

    // 1. Work out which days to draw, the title, and the prev/next targets
    let first, last, title, prev, next;
    if (view === 'month') {
      const som = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
      const eom = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
      first = addDays(som, -som.getDay());              // back up to Sunday
      last = addDays(eom, 6 - eom.getDay());            // forward to Saturday
      title = som.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      prev = new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1);
      next = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1);
    } else {
      first = addDays(anchor, -anchor.getDay());
      last = addDays(first, 6);
      const f = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      title = `${f(first)} - ${f(last)}, ${last.getFullYear()}`;
      prev = addDays(anchor, -7);
      next = addDays(anchor, 7);
    }
    const rangeEnd = addDays(last, 1);

    // 2. Bookings of the student's college in that range, then drop them into day cells
    const bookings = await R.forRange(first, rangeEnd, me.college);
    const todayKey = ymd(new Date());
    const days = [];
    for (let d = new Date(first); d < rangeEnd; d = addDays(d, 1)) {
      const dayStart = new Date(d), dayEnd = addDays(d, 1);
      const events = bookings
        .filter((b) => new Date(b.start_date) < dayEnd && (!b.due_date || new Date(b.due_date) >= dayStart))
        .map((b) => {
          const mine = b.user_id === me.id;
          const startsToday = new Date(b.start_date) >= dayStart;
          return {
            status: b.status, mine,
            // Other students' bookings only show the asset, never who booked it (privacy)
            label: (startsToday ? fmtTime(b.start_date) + ' ' : '') + b.asset_name +
                   (mine ? ' - ' + b.requested_by : ' (booked)')
          };
        });
      days.push({ ymd: ymd(d), num: d.getDate(), events, isToday: ymd(d) === todayKey,
                  inMonth: view === 'week' || d.getMonth() === anchor.getMonth() });
    }

    // 3. Form data (default: next full hour, for two hours). After a failed POST,
    //    the values the student just typed are restored instead.
    const old = res.locals.oldForm || {};
    const startDefault = new Date(); startDefault.setHours(startDefault.getHours() + 1, 0, 0, 0);
    const dueDefault = new Date(startDefault.getTime() + 2 * 60 * 60 * 1000);
    const defaults = {
      start: old.start || toInputValue(startDefault),
      due: old.due || toInputValue(dueDefault)
    };

    res.render('booking', {
      title: 'Asset Booking', defaults,
      selectedAsset: Number.parseInt(old.asset_id || req.query.asset, 10) || 0,   // set by the Book button on /equipment
      assets: await A.listBookable(me.college),                  // only this college's equipment
      myWaitlist: await waitlist.listForUser(me.id),
      cal: { view, title, days, todayYmd: todayKey, anchorYmd: ymd(anchor), prevYmd: ymd(prev), nextYmd: ymd(next) }
    });
  } catch (e) { next(e); }
});

// POST /booking - validate everything on the SERVER (never trust the browser)
router.post('/booking', requireUser, async (req, res, next) => {
  try {
    const me = req.session.user;
    const fail = (text) => {
      // Keep the values the student typed so the form can be refilled after the redirect.
      req.session.oldForm = {
        asset_id: req.body.asset_id, qty: req.body.qty, start: req.body.start,
        due: req.body.due, notes: req.body.notes,
        repeat_weeks: req.body.repeat_weeks,
        indefinite: req.body.indefinite === 'on',
        auto_checkout: req.body.auto_checkout === 'on'
      };
      flash(req, 'error', text);
      const date = String(req.body.start || '').slice(0, 10);
      return res.redirect('/booking' + (/^\d{4}-\d{2}-\d{2}$/.test(date) ? '?date=' + date : ''));
    };

    const assetId = Number.parseInt(req.body.asset_id, 10);
    const rawQty = String(req.body.qty === undefined ? '' : req.body.qty).trim();
    const qty = rawQty === '' ? 1 : Number(rawQty);              // blank = 1 unit
    const indefinite = req.body.indefinite === 'on';
    const notes = String(req.body.notes || '').trim().slice(0, 255);
    const repeatWeeks = Math.max(1, Math.min(12, Number.parseInt(req.body.repeat_weeks, 10) || 1));

    const start = toSqlDateTime(String(req.body.start || ''));
    const due = indefinite ? null : toSqlDateTime(String(req.body.due || ''));

    if (!Number.isInteger(assetId)) return fail('Please choose an asset.');
    if (rawQty !== '' && !/^\d{1,4}$/.test(rawQty) || qty < 1) return fail('Please enter a quantity of 1 or more.');
    if (!start) return fail('Please enter a valid start time.');
    if (!indefinite && !due) return fail('Please enter a valid return time, or tick "Indefinite return".');
    if (due && new Date(due.replace(' ', 'T')) <= new Date(start.replace(' ', 'T'))) {
      return fail('The return time must be after the start time.');
    }
    if (new Date(start.replace(' ', 'T')) < Date.now() - 5 * 60 * 1000) {
      return fail('The start time cannot be in the past.');
    }

    // The asset must exist, be available, AND belong to the student's own college.
    // This check is on the server, so editing the page in the browser cannot bypass it.
    const asset = await A.findById(assetId);
    if (!asset) return fail('That asset is not available for booking.');
    if (asset.college !== me.college) return fail('That equipment belongs to another college.');
    const usable = asset.quantity - asset.maintenance_qty;       // units under maintenance cannot be booked
    if (usable < 1) return fail('All units of that equipment are under maintenance right now.');
    if (qty > usable) {
      return fail(`Only ${usable} unit${usable === 1 ? '' : 's'} can be booked` +
                  (asset.maintenance_qty ? ` (${asset.maintenance_qty} under maintenance).` : '.'));
    }

    // A weekly series creates one independent reservation per week.
    // Every week is stock-checked, so later weeks cannot silently overbook the equipment.
    const seriesId = repeatWeeks > 1 ? crypto.randomBytes(16).toString('hex') : null;
    const createdIds = [];
    for (let week = 0; week < repeatWeeks; week += 1) {
      const shift = week * 7 * 24 * 60 * 60 * 1000;
      const weekStart = new Date(new Date(start.replace(' ', 'T')).getTime() + shift);
      const weekDue = due ? new Date(new Date(due.replace(' ', 'T')).getTime() + shift) : null;
      const result = await R.createIfAvailable({
        assetId, userId: me.id, qty,
        start: toSqlDateTime(toInputValue(weekStart)),
        due: weekDue ? toSqlDateTime(toInputValue(weekDue)) : null,
        notes, status: 'in_approval',                        // the admin approves it later
        autoCheckout: req.body.auto_checkout === 'on',
        seriesId
      });
      if (!result.ok) {
        const prefix = week === 0 ? '' : `Week ${week + 1} could not be booked. `;
        if (createdIds.length) {
          flash(req, 'error', `${prefix}The first ${createdIds.length} week${createdIds.length === 1 ? ' was' : 's were'} booked, ` +
            `but the rest were not. Check the calendar and send the remaining week(s) separately.`);
          return res.redirect('/booking?date=' + start.slice(0, 10));
        }
        return fail(prefix + (result.free === 0
          ? 'All units of that equipment are already booked for part of the time you chose.'
          : `Only ${result.free} unit${result.free === 1 ? ' is' : 's are'} free for part of that time. Lower the quantity or choose another time.`));
      }
      createdIds.push(result.id);
    }

    await activity.log({
      actor: me, action: 'booking_create', entity: 'reservation', entityId: createdIds[0],
      detail: `${asset.name} x${qty} - ${repeatWeeks} week${repeatWeeks === 1 ? '' : 's'}`
    });

    // Notify the property office in the background; email failure must not undo a booking.
    Promise.all(createdIds.map((id) => R.findDetails(id)))
      .then((rows) => Promise.all(rows.map((details) => sendAdminNewReservationNotice(details))))
      .catch((err) => console.error('Admin notification email failed:', err.message));

    flash(req, 'success', repeatWeeks === 1
      ? 'Request sent. Waiting for admin approval.'
      : `${repeatWeeks} weekly requests sent. Waiting for admin approval.`);
    res.redirect('/booking?date=' + start.slice(0, 10));
  } catch (e) { next(e); }
});

// POST /booking/waitlist - remember a student who could not get the units they wanted.
router.post('/booking/waitlist', requireUser, async (req, res, next) => {
  try {
    const me = req.session.user;
    const assetId = Number.parseInt(req.body.asset_id, 10);
    const qty = Math.max(1, Math.min(999, Number.parseInt(req.body.qty, 10) || 1));
    const start = toSqlDateTime(String(req.body.start || ''));
    const due = req.body.indefinite === 'on' ? null : toSqlDateTime(String(req.body.due || ''));
    const asset = Number.isInteger(assetId) ? await A.findById(assetId) : null;

    if (!asset || asset.college !== me.college) {
      flash(req, 'error', 'Choose one of your college equipment items first.');
      return res.redirect('/booking');
    }
    if (!start || (!due && req.body.indefinite !== 'on')) {
      flash(req, 'error', 'Enter a valid start and return time before joining the waitlist.');
      return res.redirect('/booking');
    }

    await waitlist.add({ assetId, userId: me.id, qty, start, due });
    await activity.log({
      actor: me, action: 'waitlist_join', entity: 'asset', entityId: assetId,
      detail: `${asset.name} x${qty}`
    });
    flash(req, 'success', 'You are on the waitlist. We will e-mail you when that equipment is free again.');
    res.redirect('/booking');
  } catch (e) { next(e); }
});

// GET /api/availability - used by the booking form to preview free units.
router.get('/api/availability', requireUser, async (req, res, next) => {
  try {
    const assetId = Number.parseInt(req.query.asset_id, 10);
    const start = toSqlDateTime(String(req.query.start || ''));
    const due = toSqlDateTime(String(req.query.due || ''));
    const asset = Number.isInteger(assetId) ? await A.findById(assetId) : null;
    if (!asset || asset.college !== req.session.user.college || !start) {
      return res.status(400).json({ ok: false, error: 'Choose equipment and a valid start time.' });
    }
    const result = await R.availability(assetId, start, due);
    res.json({ ok: true, ...result });
  } catch (e) { next(e); }
});

module.exports = router;