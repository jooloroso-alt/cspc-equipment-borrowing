// routes/reservations.js - the main table, detail/slip pages, CSV export and all row actions.
const express = require('express');
const R = require('../models/reservationModel');
const activity = require('../models/activityModel');
const waitlist = require('../models/waitlistModel');
const { sendReservationNotice, sendWaitlistEmail } = require('../mailer');
const { requireLogin, flash } = require('../middleware/auth');
const { isSuperAdmin, isCollegeStaff, isManager } = require('../helpers');

const router = express.Router();

const ref = (id) => `RES-${String(id).padStart(6, '0')}`;
const canSee = (user, row) =>
  isSuperAdmin(user) ||
  (isCollegeStaff(user) && row.college === user.college) ||
  row.user_id === user.id;

// Server-side scope for the table, cards and CSV export.
function listScope(user) {
  return {
    userId: isManager(user) ? null : user.id,
    college: isCollegeStaff(user) ? user.college : ''
  };
}

// GET /reservations  - super admin sees everything, staff sees their college,
// a student sees only their own rows.
router.get('/reservations', requireLogin, async (req, res, next) => {
  try {
    const me = req.session.user;
    const superAdmin = isSuperAdmin(me);
    const scope = listScope(me);
    const filters = {
      status: String(req.query.status || ''),
      q: String(req.query.q || '').trim().slice(0, 60),
      period: String(req.query.period || 'all'),
      college: superAdmin ? String(req.query.college || '') : scope.college,
      sort: String(req.query.sort || 'start_date'),
      dir: String(req.query.dir || 'desc')
    };
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const [result, counts] = await Promise.all([
      R.listPaged({ ...scope, ...filters, page, perPage: 20 }),
      R.counts(scope)
    ]);
    const qs = (overrides = {}) => {
      const p = new URLSearchParams();
      Object.entries({ ...filters, page, ...overrides }).forEach(([k, v]) => {
        if (v !== '' && v != null) p.set(k, v);
      });
      return '?' + p.toString();
    };
    res.render('reservations', {
      title: 'Reservations', ...result, rows: result.rows, counts, filters, qs, ref
    });
  } catch (e) { next(e); }
});

// ----- CSV export (same filters as the table) -----
function csvCell(value) {
  let s = value == null ? '' : String(value);
  // Stop spreadsheet formula injection (=, +, -, @ at the start of a cell).
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

router.get('/reservations/export.csv', requireLogin, async (req, res, next) => {
  try {
    const me = req.session.user;
    const superAdmin = isSuperAdmin(me);
    const scope = listScope(me);
    const filters = {
      status: String(req.query.status || ''),
      q: String(req.query.q || '').trim().slice(0, 60),
      period: String(req.query.period || 'all'),
      college: superAdmin ? String(req.query.college || '') : scope.college,
      sort: String(req.query.sort || 'start_date'),
      dir: String(req.query.dir || 'desc')
    };
    const rows = await R.exportRows({ ...scope, ...filters });
    const csv = [
      ['Reference', 'Equipment', 'Asset tag', 'College', 'Quantity', 'Status',
       'Requested by', 'Start', 'Due', 'Notes'].map(csvCell).join(',')
    ].concat(rows.map((r) => [
      ref(r.id), r.asset_name, r.asset_tag, r.college, r.qty, r.status,
      r.requested_by, r.start_date, r.due_date || 'Indefinite', r.notes || ''
    ].map(csvCell).join(','))).join('\r\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename="reservations-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send('\uFEFF' + csv);            // BOM so Excel shows accents correctly
  } catch (e) { next(e); }
});

// ----- Detail / printable slip / calendar export -----
router.get('/reservations/:id', requireLogin, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const row = Number.isInteger(id) ? await R.findFull(id) : null;
    if (!row || !canSee(req.session.user, row)) {
      return res.status(404).render('error', { title: 'Not found', message: 'Reservation not found.' });
    }
    const maintenance = await R.maintenanceHistory(row.asset_id);
    res.render('reservation-detail', { title: `Reservation ${ref(row.id)}`, r: row, maintenance, ref });
  } catch (e) { next(e); }
});

router.get('/reservations/:id/slip', requireLogin, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const row = Number.isInteger(id) ? await R.findFull(id) : null;
    if (!row || !canSee(req.session.user, row)) {
      return res.status(404).render('error', { title: 'Not found', message: 'Reservation not found.' });
    }
    res.render('reservation-slip', { title: `Slip ${ref(row.id)}`, r: row, ref, layout: false });
  } catch (e) { next(e); }
});

function icsDate(value) {
  const d = new Date(value);
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

router.get('/reservations/:id/calendar.ics', requireLogin, async (req, res, next) => {
  try {
    // Calendar export is a student feature; managers use the dashboard and slip instead.
    if (isManager(req.session.user)) {
      return res.status(403).render('error', {
        title: 'Forbidden', message: 'Calendar export is only available to students.'
      });
    }
    const id = Number.parseInt(req.params.id, 10);
    const row = Number.isInteger(id) ? await R.findFull(id) : null;
    if (!row || !canSee(req.session.user, row)) {
      return res.status(404).render('error', { title: 'Not found', message: 'Reservation not found.' });
    }
    const end = row.due_date ? new Date(row.due_date) : new Date(new Date(row.start_date).getTime() + 86400000);
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CSPC//Equipment Borrowing//EN',
      'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
      `UID:${ref(row.id)}@cspc-equipment`,
      `DTSTAMP:${icsDate(new Date())}`,
      `DTSTART:${icsDate(row.start_date)}`,
      `DTEND:${icsDate(end)}`,
      `SUMMARY:${row.asset_name} (${row.asset_tag}) - ${row.status.replace('_', ' ')}`,
      `DESCRIPTION:Reservation ${ref(row.id)} for ${row.full_name}. Quantity ${row.qty}.`,
      'END:VEVENT', 'END:VCALENDAR', ''
    ].join('\r\n');
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${ref(row.id)}.ics"`);
    res.send(ics);
  } catch (e) { next(e); }
});

// Every button on the table is one entry here. "from" = statuses it may start from.
const ACTIONS = {
  approve:  { to: 'approved',    from: ['in_approval'],             managerOnly: true,  msg: 'Reservation approved.' },
  decline:  { to: 'declined',    from: ['in_approval'],             managerOnly: true,  msg: 'Reservation declined.' },
  checkout: { to: 'checked_out', from: ['in_approval', 'approved'], managerOnly: true,  msg: 'Asset checked out.' },
  return:   { to: 'returned',    from: ['checked_out'],             managerOnly: true,  msg: 'Asset marked as returned.' },
  cancel:   { to: 'cancelled',   from: ['in_approval', 'approved'], managerOnly: false, msg: 'Reservation cancelled.' },
  delete:   { managerOnly: true, superOnly: true, msg: 'Reservation deleted.' }
};

function safeBack(req) {
  const back = String(req.body.back || '');
  return back.startsWith('/reservations') ? back : '/reservations';
}

// Tell everyone on the waitlist that units may be free again (in the background).
async function notifyWaitlistForAsset(assetId, assetName) {
  try {
    const waiting = await waitlist.pendingForAsset(assetId);
    for (const w of waiting) {
      try {
        await sendWaitlistEmail(w.email, w.full_name.split(' ')[0], assetName);
        await waitlist.markNotified(w.id);
      } catch (e) {
        console.error('Waitlist e-mail failed:', e.message);
      }
    }
  } catch (e) {
    console.error('Waitlist lookup failed:', e.message);
  }
}

async function applyAction({ action, id, rule, manager, me, req }) {
  let ok = false;
  let problem = 'That action is not possible for this reservation.';
  const before = await R.findDetails(id);           // also needed after delete
  if (!before) return { ok: false, problem: 'Reservation not found.' };

  // A student may only cancel their own row. Staff may only touch their college.
  if (!manager && before.user_id !== me.id) {
    return { ok: false, problem: 'That reservation is not yours.' };
  }
  if (isCollegeStaff(me) && before.college !== me.college) {
    return { ok: false, problem: 'That reservation belongs to another college.' };
  }

  if (action === 'delete') ok = await R.remove(id);
  else if (action === 'return') {
    ok = await R.markReturned(id, {
      conditionIn: String(req.body.condition_in || '').trim().slice(0, 255),
      damageNotes: String(req.body.damage_notes || '').trim().slice(0, 255),
      actorId: me.id, actorName: me.name
    });
  } else if (action === 'checkout') {
    // Checking out hands units over, so it also checks that enough units are back in the office
    const out = await R.checkout(id);
    ok = out.ok;
    if (out.reason === 'stock') {
      problem = `Not enough units in stock: only ${out.available} available right now (the rest are still borrowed).`;
    }
  } else ok = await R.transition(id, rule.to, rule.from, manager ? null : me.id);

  if (ok) {
    await activity.log({
      actor: me, action, entity: 'reservation', entityId: id,
      detail: `${before.asset_name} (${before.asset_tag}) x${before.qty} -> ${rule.to || 'deleted'}`
    });
    // When a manager approves, declines or cancels, the student is told by e-mail.
    const KIND = { approve: 'approved', decline: 'declined', cancel: 'cancelled' };
    if (manager && KIND[action]) {
      sendReservationNotice(before, KIND[action])
        .catch((e) => console.error('Notification e-mail failed:', e.message));
    }
    // A unit may have become free again.
    if (['return', 'cancel', 'decline'].includes(action)) {
      notifyWaitlistForAsset(before.asset_id, before.asset_name);
    }
  }
  return { ok, problem };
}

// POST /reservations/:id/:action
router.post('/reservations/:id/:action', requireLogin, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const me = req.session.user;
    const manager = isManager(me);
    const rule = Object.prototype.hasOwnProperty.call(ACTIONS, req.params.action)
      ? ACTIONS[req.params.action] : null;

    if (!Number.isInteger(id) || !rule) {
      return res.status(404).render('error', { title: 'Not found', message: 'That action does not exist.' });
    }
    if (rule.managerOnly && !manager) {
      return res.status(403).render('error', { title: 'Forbidden', message: 'Property office staff only.' });
    }
    if (rule.superOnly && !isSuperAdmin(me)) {
      return res.status(403).render('error', { title: 'Forbidden', message: 'Only the super admin can delete reservations.' });
    }

    const result = await applyAction({
      action: req.params.action, id, rule, manager, me, req
    });
    flash(req, result.ok ? 'success' : 'error', result.ok ? rule.msg : result.problem);
    res.redirect(safeBack(req));
  } catch (e) { next(e); }
});

// POST /reservations/bulk  - approve / decline / return / delete several rows at once
router.post('/reservations/bulk', requireLogin, async (req, res, next) => {
  try {
    const me = req.session.user;
    const manager = isManager(me);
    const action = String(req.body.action || '');
    const rule = ACTIONS[action];
    if (!rule || !rule.managerOnly || !manager ||
        (rule.superOnly && !isSuperAdmin(me))) {
      flash(req, 'error', 'That bulk action is not allowed.');
      return res.redirect(safeBack(req));
    }
    const ids = String(req.body.ids || '').split(',')
      .map((n) => Number.parseInt(n, 10)).filter(Number.isInteger).slice(0, 200);
    if (!ids.length) {
      flash(req, 'error', 'Select at least one reservation first.');
      return res.redirect(safeBack(req));
    }
    let done = 0;
    for (const id of ids) {
      const result = await applyAction({ action, id, rule, manager, me, req });
      if (result.ok) done += 1;
    }
    flash(req, done ? 'success' : 'error',
      done ? `${done} reservation${done === 1 ? '' : 's'} updated.` : 'No selected reservation could be updated.');
    res.redirect(safeBack(req));
  } catch (e) { next(e); }
});

module.exports = router;
