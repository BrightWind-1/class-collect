'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { httpError, HttpError } = require('./errors');
const { sha256Hex, timingSafeEqualText, parseCookies, appendSetCookie, serializeCookie } = require('./util');

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const ADMIN_COOKIE = 'cc_admin';

const COMMON_PASSWORDS = new Set([
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000', '88888888',
  'password', 'password1', 'passw0rd', 'qwerty123', 'qwertyui', 'admin123', 'admin1234',
  '12341234', '123123123', 'abc12345', 'abcd1234', 'iloveyou', 'letmein1', 'welcome1',
  'p@ssw0rd', 'class123', 'banzhang', 'woaiwojia', '5201314520'
]);

function base64url(buffer) { return Buffer.from(buffer).toString('base64url'); }

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 128 * 1024 * 1024 });
  return 'scrypt$' + SCRYPT_N + '$' + SCRYPT_R + '$' + SCRYPT_P + '$' + base64url(salt) + '$' + base64url(derived);
}

async function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || typeof password !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (![N, r, p].every(Number.isSafeInteger) || N < 2 || N > 131072 || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 8) return false;
  try {
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    if (!salt.length || expected.length < 16 || expected.length > 128) return false;
    const actual = await scryptAsync(password, salt, expected.length, { N, r, p, maxmem: 256 * 1024 * 1024 });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (error) {
    return false;
  }
}

function validatePassword(password) {
  if (typeof password !== 'string') throw httpError(400, 'BAD_PASSWORD', '口令必须是字符串');
  if (password.length < 8 || password.length > 128) throw httpError(400, 'BAD_PASSWORD', '口令长度需为 8–128 位');
  if (COMMON_PASSWORDS.has(password.toLowerCase()) || /^(.)\1+$/.test(password)) {
    throw httpError(400, 'BAD_PASSWORD', '口令过于简单，请换一个更难猜测的口令');
  }
}

function makeOpaqueToken() { return crypto.randomBytes(32).toString('base64url'); }

function clientIp(req, cfg) {
  if (cfg.trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return String((req.socket && req.socket.remoteAddress) || 'unknown');
}

class RateLimiter {
  constructor(rules) {
    this.rules = Object.assign({}, rules || {});
    this.buckets = new Map();
  }
  consume(action, key) {
    const rule = this.rules[action];
    if (!rule) throw new Error('Unknown rate-limit action: ' + action);
    const now = Date.now();
    const bucketKey = action + '\0' + String(key);
    let bucket = this.buckets.get(bucketKey);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + rule.windowMs };
      this.buckets.set(bucketKey, bucket);
    }
    bucket.count += 1;
    if (this.buckets.size > 10000) this.prune(now);
    if (bucket.count > rule.limit) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
    }
    return { allowed: true, remaining: rule.limit - bucket.count };
  }
  prune(now) {
    const time = now || Date.now();
    for (const [key, bucket] of this.buckets) if (bucket.resetAt <= time) this.buckets.delete(key);
  }
  reset() { this.buckets.clear(); }
}

function enforceRate(ctx, action, req) {
  const result = ctx.limiter.consume(action, clientIp(req, ctx.cfg));
  if (!result.allowed) {
    throw httpError(429, 'RATE_LIMITED', '操作太频繁，请稍后再试', { 'Retry-After': String(result.retryAfterSeconds) });
  }
}

class AdminSessions {
  constructor(options) {
    this.ttlMs = options.ttlMs;
    this.secure = Boolean(options.secure);
    this.sessions = new Map();
  }
  create(res) {
    const token = makeOpaqueToken();
    const session = { tokenHash: sha256Hex(token), csrfToken: makeOpaqueToken(), createdAt: Date.now(), expiresAt: Date.now() + this.ttlMs };
    this.sessions.set(session.tokenHash, session);
    appendSetCookie(res, serializeCookie(ADMIN_COOKIE, token, { httpOnly: true, sameSite: 'Strict', secure: this.secure, maxAge: Math.floor(this.ttlMs / 1000) }));
    return { csrfToken: session.csrfToken, expiresAt: session.expiresAt };
  }
  authenticate(req) {
    const token = parseCookies(req.headers.cookie)[ADMIN_COOKIE];
    if (!token) return null;
    const hash = sha256Hex(token);
    const session = this.sessions.get(hash);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(hash);
      return null;
    }
    return session;
  }
  verifyCsrf(req, session) {
    const supplied = String(req.headers['x-csrf-token'] || '');
    if (!session || !supplied || !timingSafeEqualText(supplied, session.csrfToken)) {
      throw new HttpError(403, 'BAD_CSRF', '安全校验失败，请刷新页面后重试');
    }
  }
  destroy(req) {
    const token = parseCookies(req.headers.cookie)[ADMIN_COOKIE];
    if (token) this.sessions.delete(sha256Hex(token));
  }
  clearCookie(res) {
    appendSetCookie(res, serializeCookie(ADMIN_COOKIE, '', { httpOnly: true, sameSite: 'Strict', secure: this.secure, maxAge: 0 }));
  }
  clearAll() { this.sessions.clear(); }
  prune(now) {
    const time = now || Date.now();
    for (const [hash, session] of this.sessions) if (session.expiresAt <= time) this.sessions.delete(hash);
  }
}

module.exports = {
  ADMIN_COOKIE, hashPassword, verifyPassword, validatePassword, makeOpaqueToken,
  clientIp, RateLimiter, enforceRate, AdminSessions
};
