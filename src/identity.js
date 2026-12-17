'use strict';

const { httpError } = require('./errors');
const { uid, sha256Hex, parseCookies, appendSetCookie, serializeCookie } = require('./util');
const { makeOpaqueToken } = require('./security');

const STUDENT_COOKIE = 'cc_student';

function pruneSessions(draft, now) {
  const time = now || Date.now();
  draft.sessions = draft.sessions.filter((session) => !session.expiresAt || session.expiresAt > time);
}

function cookieOptions(cfg, maxAgeSeconds) {
  return { httpOnly: true, sameSite: 'Lax', secure: cfg.secureCookies, maxAge: maxAgeSeconds };
}

function currentIdentity(ctx, req) {
  const token = parseCookies(req.headers.cookie)[STUDENT_COOKIE];
  if (!token) return null;
  const db = ctx.store.db;
  const hash = sha256Hex(token);
  const session = db.sessions.find((item) => item.tokenHash === hash);
  if (!session) return null;
  if (session.expiresAt && session.expiresAt <= Date.now()) return null;
  if (session.mode !== db.settings.identityMode) return null;
  if (session.mode === 'open') {
    if (!session.name) return null;
    if (db.roster.length && !db.settings.allowOutside && !db.roster.some((st) => st.name.toLowerCase() === session.name.toLowerCase())) return null;
    return { session, ownerId: session.id, studentId: null, name: session.name, mode: 'open' };
  }
  const student = db.roster.find((item) => item.id === session.studentId);
  if (!student) return null;
  return { session, ownerId: student.id, studentId: student.id, name: student.name, mode: session.mode };
}

function requireIdentity(ctx, req) {
  const identity = currentIdentity(ctx, req);
  if (!identity) throw httpError(401, 'IDENTITY_REQUIRED', '请先验证身份');
  return identity;
}

function issueIdentity(ctx, req, res, options) {
  const ttl = options.mode === 'code' ? ctx.cfg.codeSessionTtlMs : ctx.cfg.lastingSessionTtlMs;
  const token = makeOpaqueToken();
  const now = Date.now();
  const record = {
    id: uid('ses', 12),
    tokenHash: sha256Hex(token),
    mode: options.mode,
    studentId: options.mode === 'open' ? null : options.studentId,
    name: options.mode === 'open' ? options.name : '',
    createdAt: now,
    expiresAt: now + ttl
  };
  ctx.store.transaction((draft) => {
    pruneSessions(draft, now);
    draft.sessions.push(record);
  });
  appendSetCookie(res, serializeCookie(STUDENT_COOKIE, token, cookieOptions(ctx.cfg, Math.floor(ttl / 1000))));
  return { session: record, mode: record.mode, studentId: record.studentId, name: options.mode === 'open' ? record.name : options.name, ownerId: options.mode === 'open' ? record.id : record.studentId };
}

function clearStudentCookie(res, cfg) {
  appendSetCookie(res, serializeCookie(STUDENT_COOKIE, '', cookieOptions(cfg, 0)));
}

function revokeCurrentIdentity(ctx, req) {
  const token = parseCookies(req.headers.cookie)[STUDENT_COOKIE];
  if (!token) return false;
  const hash = sha256Hex(token);
  let removed = false;
  ctx.store.transaction((draft) => {
    const before = draft.sessions.length;
    draft.sessions = draft.sessions.filter((item) => item.tokenHash !== hash);
    removed = draft.sessions.length !== before;
  });
  return removed;
}

function hasSubmissionForOwner(db, ownerId) {
  return db.submissions.some((sub) => sub.ownerId === ownerId);
}

module.exports = {
  STUDENT_COOKIE, pruneSessions, cookieOptions, currentIdentity, requireIdentity,
  issueIdentity, clearStudentCookie, revokeCurrentIdentity, hasSubmissionForOwner
};
