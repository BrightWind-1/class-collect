'use strict';

const crypto = require('node:crypto');

function uid(prefix, bytes) {
  return prefix + '_' + crypto.randomBytes(bytes || 8).toString('hex');
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function timingSafeEqualText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function sanitizeText(value, maxLength, keepNewlines) {
  let text = String(value == null ? '' : value);
  if (keepNewlines) text = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  else text = text.replace(/[\u0000-\u001F\u007F]/g, ' ');
  return text.trim().slice(0, maxLength);
}

function normalizeName(value) {
  return sanitizeText(value, 60, false).replace(/\s+/g, ' ').slice(0, 30);
}

function normalizeSecret(value) {
  return String(value == null ? '' : value).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function safeName(name, fallback) {
  let value = String(name == null ? '' : name)
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  if (!value) value = fallback || 'file';
  return value.slice(-100);
}

function isSafeStoredName(name) {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= 200
    && name !== '.'
    && name !== '..'
    && name.indexOf('/') < 0
    && name.indexOf('\\') < 0
    && name.indexOf('\0') < 0
    && name === name.trim();
}

function isSafeStorageId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(id);
}

function parseRosterText(raw) {
  const names = [];
  const seen = new Set();
  for (const line of String(raw == null ? '' : raw).split(/[\n\r]+/)) {
    const cleaned = line.replace(/^\s*\d+\s*[\u3001.\uFF0E)\uFF09\]\u3011]?\s*/, '');
    for (const part of cleaned.split(/[,，;；、\t]+/)) {
      const name = normalizeName(part);
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
      if (names.length >= 1000) return names;
    }
  }
  return names;
}

function parseDeadline(value) {
  if (value === undefined || value === null || value === '') return '';
  let date;
  if (typeof value === 'number') date = new Date(value);
  else {
    const text = String(value).trim();
    if (!text) return '';
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) ? text.replace(' ', 'T') : text;
    date = new Date(normalized);
  }
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 2000 || year > 2100) return null;
  return date.toISOString();
}

function isExpired(task, now) {
  return Boolean(task && task.deadline && Date.parse(task.deadline) < (now || Date.now()));
}

function formatDownloadName(name) {
  const encoded = encodeURIComponent(String(name || 'download'));
  return 'attachment; filename="download"; filename*=UTF-8\'\'' + encoded;
}

function inlineFileName(name) {
  return 'inline; filename="file"; filename*=UTF-8\'\'' + encodeURIComponent(String(name || 'file'));
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const segment of String(header).split(';')) {
    const idx = segment.indexOf('=');
    if (idx < 0) continue;
    const key = segment.slice(0, idx).trim();
    if (!key || Object.prototype.hasOwnProperty.call(out, key)) continue;
    let value = segment.slice(idx + 1).trim();
    try { value = decodeURIComponent(value); } catch (error) { /* keep raw */ }
    out[key] = value;
  }
  return out;
}

function appendSetCookie(res, cookie) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) res.setHeader('Set-Cookie', [cookie]);
  else res.setHeader('Set-Cookie', Array.isArray(existing) ? existing.concat(cookie) : [existing, cookie]);
}

function serializeCookie(name, value, options) {
  const opts = options || {};
  let out = name + '=' + encodeURIComponent(value);
  out += '; Path=' + (opts.path || '/');
  if (opts.maxAge !== undefined) out += '; Max-Age=' + Math.floor(opts.maxAge);
  if (opts.httpOnly !== false) out += '; HttpOnly';
  if (opts.sameSite) out += '; SameSite=' + opts.sameSite;
  if (opts.secure) out += '; Secure';
  return out;
}

const INLINE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif']);

function isInlineImageMime(mime) {
  return INLINE_IMAGE_MIMES.has(String(mime || '').toLowerCase());
}

module.exports = {
  isInlineImageMime,
  uid, sha256Hex, timingSafeEqualText, escapeHtml, sanitizeText, normalizeName, normalizeSecret,
  safeName, isSafeStoredName, isSafeStorageId, parseRosterText, parseDeadline, isExpired,
  formatDownloadName, inlineFileName, parseCookies, appendSetCookie, serializeCookie
};
