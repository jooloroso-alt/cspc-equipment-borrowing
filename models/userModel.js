// models/userModel.js - all SQL about users.
const { db } = require('../db');

async function findByEmail(email) {
  const [rows] = await db.query(
    `SELECT id, full_name, email, password_hash, role, college, email_verified
     FROM users WHERE email = ?`, [email]);
  return rows[0];
}

async function findById(id) {
  const [rows] = await db.query(
    `SELECT id, full_name, email, role, college, email_verified, created_at
     FROM users WHERE id = ?`, [id]);
  return rows[0];
}

// New student accounts are ALWAYS role "user" and NOT verified. Admin/staff accounts
// are created by the super admin in the Staff Accounts page.
// The expiry is computed by MySQL itself (24 hours from now).
async function create({ fullName, email, passwordHash, college, tokenHash }) {
  const [r] = await db.query(
    `INSERT INTO users (full_name, email, password_hash, role, college, email_verified,
                        verify_token_hash, verify_expires)
     VALUES (?, ?, ?, 'user', ?, 0, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))`,
    [fullName, email, passwordHash, college, tokenHash]);
  return r.insertId;
}

// A College Staff account is stored as role "admin" + one college. It is already verified.
async function createStaff({ fullName, email, passwordHash, college }) {
  const [r] = await db.query(
    `INSERT INTO users (full_name, email, password_hash, role, college, email_verified)
     VALUES (?, ?, ?, 'admin', ?, 1)`,
    [fullName, email, passwordHash, college]);
  return r.insertId;
}

async function listStaff() {
  const [rows] = await db.query(
    `SELECT id, full_name, email, role, college, email_verified, created_at
     FROM users
     WHERE role = 'admin' AND college IS NOT NULL
     ORDER BY college, full_name`);
  return rows;
}

async function findStaffById(id) {
  const [rows] = await db.query(
    `SELECT id, full_name, email, role, college, email_verified
     FROM users
     WHERE id = ? AND role = 'admin' AND college IS NOT NULL`, [id]);
  return rows[0];
}

async function deleteStaff(id) {
  const [r] = await db.query(
    `DELETE FROM users WHERE id = ? AND role = 'admin' AND college IS NOT NULL`, [id]);
  return r.affectedRows === 1;
}

// Registering again with an email that was NEVER verified: nobody has proven they own it yet,
// so the newest sign-up takes over the pending account (new name, college, password and link).
async function replaceUnverified({ id, fullName, passwordHash, college, tokenHash }) {
  const [r] = await db.query(
    `UPDATE users SET full_name = ?, password_hash = ?, college = ?, verify_token_hash = ?,
                      verify_expires = DATE_ADD(NOW(), INTERVAL 24 HOUR)
     WHERE id = ? AND email_verified = 0 AND role = 'user'`,
    [fullName, passwordHash, college, tokenHash, id]);
  return r.affectedRows === 1;
}

// A new link replaces the old one (used by "Resend verification email")
async function setVerifyToken(id, tokenHash) {
  await db.query(
    `UPDATE users SET verify_token_hash = ?, verify_expires = DATE_ADD(NOW(), INTERVAL 24 HOUR)
     WHERE id = ? AND email_verified = 0`, [tokenHash, id]);
}

// Works once: the token is erased as soon as it is used, and it expires after 24 hours.
async function verifyByTokenHash(tokenHash) {
  const [r] = await db.query(
    `UPDATE users SET email_verified = 1, verify_token_hash = NULL, verify_expires = NULL
     WHERE verify_token_hash = ? AND verify_expires > NOW() AND email_verified = 0`, [tokenHash]);
  return r.affectedRows === 1;
}

// ---- Password reset (the e-mail gets the token, the database keeps only its hash) ----
async function setResetToken(id, tokenHash) {
  await db.query(
    `UPDATE users SET reset_token_hash = ?, reset_expires = DATE_ADD(NOW(), INTERVAL 1 HOUR)
     WHERE id = ?`, [tokenHash, id]);
}

// Works once, within one hour. Sets the new password and clears the token.
async function resetByTokenHash(tokenHash, passwordHash) {
  const [r] = await db.query(
    `UPDATE users SET password_hash = ?, reset_token_hash = NULL, reset_expires = NULL
     WHERE reset_token_hash = ? AND reset_expires > NOW()`, [passwordHash, tokenHash]);
  return r.affectedRows === 1;
}

async function updatePassword(id, passwordHash) {
  const [r] = await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
  return r.affectedRows === 1;
}

module.exports = { findByEmail, findById, create, createStaff, listStaff, findStaffById, deleteStaff,
                   replaceUnverified, setVerifyToken, verifyByTokenHash,
                   setResetToken, resetByTokenHash, updatePassword };