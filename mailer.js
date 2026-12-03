// mailer.js - sends every e-mail of the system (verification links and request notices).
// Three modes, chosen by environment variables:
//   1. RESEND_API_KEY set -> Resend HTTPS API (use this on hosts that block SMTP, e.g. Railway Hobby)
//   2. SMTP_HOST set      -> SMTP through Nodemailer (local development, or hosts that allow SMTP)
//   3. neither            -> the message is printed in the terminal (development only)
const nodemailer = require('nodemailer');
require('dotenv').config();
const { fmtDateTime } = require('./helpers');
const { db } = require('./db');

const useApi = Boolean(process.env.RESEND_API_KEY);

let transport = null;
if (!useApi && process.env.SMTP_HOST) {
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE || 'true') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

// One place that really sends (or, in development, prints) a plain-text e-mail.
async function deliver({ to, subject, text }) {
  if (useApi) {
    // HTTPS (port 443) is open on every plan, unlike SMTP ports 465/587.
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.MAIL_FROM, to: [to], subject, text }),
      signal: AbortSignal.timeout(15000)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Resend API ${res.status}: ${body.message || 'request failed'}`);
    console.log(`E-mail "${subject}" sent to ${to} (Resend id: ${body.id || 'unknown'})`);
    return;
  }
  if (!transport) {
    // Printing messages is ONLY acceptable on your own computer
    if (process.env.NODE_ENV === 'production') throw new Error('No mail service configured (set RESEND_API_KEY or SMTP_HOST)');
    console.log(`[DEV MAIL - no SMTP set] To: ${to} | Subject: ${subject}\n${text}\n[END DEV MAIL]`);
    return;
  }
  const info = await transport.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text });
  // Shows in PowerShell, so you can tell "sent" from "never sent"
  console.log(`E-mail "${subject}" sent to ${to} (accepted by the mail server: ${info.accepted.join(', ') || 'nobody'})`);
}

async function sendVerificationEmail(to, name, link) {
  if (!useApi && !transport && process.env.NODE_ENV !== 'production') {
    console.log(`[DEV MAIL - no SMTP set] Verification link for ${to}: ${link}`);
    return;
  }
  await deliver({
    to,
    subject: 'Verify your CSPC Equipment Borrowing account',
    text: `Hi ${name},\n\nOpen this link to verify your email (valid for 24 hours):\n${link}\n\n` +
          `If you did not create this account, you can ignore this email.`
  });
}

// ---- Password reset link (valid for one hour) ----
async function sendPasswordResetEmail(to, name, link) {
  await deliver({
    to,
    subject: 'Reset your CSPC Equipment Borrowing password',
    text: `Hi ${name},\n\nOpen this link to choose a new password (valid for 1 hour):\n${link}\n\n` +
          `If you did not ask for this, you can ignore this email — your password stays the same.`
  });
}

// ---- Tell a student what the property office did with their request ----
const NOTICE = {
  approved:  { word: 'approved',  line: 'Good news! Your equipment request was APPROVED.',
               next: 'Please go to the property office at your start time to pick up the equipment.' },
  declined:  { word: 'declined',  line: 'Your equipment request was DECLINED by the property office.',
               next: 'You can send a new request for another time, or ask the property office why.' },
  cancelled: { word: 'cancelled', line: 'Your equipment request was CANCELLED by the property office.',
               next: 'You can send a new request if you still need the equipment.' },
  checked_out: { word: 'checked out', line: 'Your equipment has been CHECKED OUT to you.',
                 next: 'Please return it on or before the date shown above.', subject: 'Equipment checked out' },
  returned:  { word: 'returned',  line: 'Your equipment has been marked as RETURNED. Thank you!',
               next: 'You can send another request any time.', subject: 'Equipment returned' },
  reminder:  { word: 'due soon',  line: 'REMINDER: Your borrowed equipment is due soon.',
               next: 'Please return it on time to avoid an overdue record.', subject: 'Reminder: equipment due soon' },
  overdue:   { word: 'overdue',   line: 'Your borrowed equipment is now OVERDUE.',
               next: 'Please return it to the property office as soon as possible.', subject: 'Overdue: please return equipment' }
};



// ---- Notify the property office (super admins + that college's staff) ----
async function sendAdminNewReservationNotice(d) {
  if (!d) return;
  const [admins] = await db.query(
    `SELECT email FROM users
     WHERE role = 'admin' AND email_verified = 1
       AND (college IS NULL OR college = ?)`, [d.college || null]
  );
  if (!admins.length) return;

  const base = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
  const text = [
    'A new equipment borrowing request has been submitted.',
    '',
    `Student:   ${d.full_name}`,
    `Equipment: ${d.asset_name} (${d.asset_tag})`,
    `Quantity:  ${d.qty}`,
    `College:   ${d.college || 'Not specified'}`,
    `From:      ${fmtDateTime(d.start_date)}`,
    `Until:     ${fmtDateTime(d.due_date)}`,
    '',
    `Review this request: ${base}/reservations`,
    '',
    'CSPC Equipment Borrowing'
  ].join('\n');

  await Promise.all(admins.map((admin) => deliver({
    to: admin.email,
    subject: `New equipment request: ${d.asset_name}`,
    text
  })));
}

// d = the row from reservationModel.findDetails();  kind = 'approved' | 'declined' | 'cancelled'
async function sendReservationNotice(d, kind) {
  const n = NOTICE[kind];
  if (!n || !d || !d.email) return;
  const base = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
  const lines = [
    `Hi ${String(d.full_name).split(' ')[0]},`, '',
    n.line, '',
    `Equipment: ${d.asset_name} (${d.asset_tag})`,
    `Quantity:  ${d.qty}`,
    `From:      ${fmtDateTime(d.start_date)}`,
    `Until:     ${fmtDateTime(d.due_date)}`
  ];
  if (d.notes) lines.push(`Your note: ${d.notes}`);
  lines.push('', n.next, '', `See all your requests: ${base}/reservations`, '', 'CSPC Equipment Borrowing');
  const subject = n.subject || `Your request was ${n.word}`;
  await deliver({ to: d.email, subject: `${subject}: ${d.asset_name}`, text: lines.join('\n') });
}

// ---- Waitlist: equipment the student wanted is free again ----
async function sendWaitlistEmail(to, name, assetName) {
  const base = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
  await deliver({
    to,
    subject: `Equipment available again: ${assetName}`,
    text: `Hi ${name},\n\nGood news — ${assetName} is available again.\n` +
          `Send a new request before someone else books it:\n${base}/booking\n\n` +
          `CSPC Equipment Borrowing`
  });
}

// ---- Daily summary for super admins (all colleges) or one college's staff ----
async function sendAdminDigest({ pending, overdue, unverified, college = null }) {
  const [admins] = college
    ? await db.query(
        `SELECT email, full_name FROM users
         WHERE role = 'admin' AND college = ? AND email_verified = 1`, [college])
    : await db.query(
        `SELECT email, full_name FROM users
         WHERE role = 'admin' AND college IS NULL AND email_verified = 1`);
  if (!admins.length) return;
  const base = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
  const scope = college ? `${college} ` : '';
  const collegeQuery = college ? `&college=${encodeURIComponent(college)}` : '';
  const text = [
    `Daily ${scope}property office summary`, '',
    `Pending approvals:     ${pending}`,
    `Overdue reservations:  ${overdue}`,
    `Unverified accounts:   ${unverified}`, '',
    `Open the dashboard: ${base}/dashboard`,
    `Manage requests:    ${base}/reservations?status=in_approval${collegeQuery}`,
    `Overdue requests:   ${base}/reservations?status=overdue${collegeQuery}`, '',
    'CSPC Equipment Borrowing'
  ].join('\n');
  await Promise.all(admins.map((admin) => deliver({
    to: admin.email,
    subject: `Daily ${scope}summary: ${pending} pending, ${overdue} overdue`,
    text
  })));
}

module.exports = { sendVerificationEmail, sendPasswordResetEmail, sendReservationNotice,
                   sendAdminNewReservationNotice, sendWaitlistEmail, sendAdminDigest };
