'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { HttpError, httpError } = require('../errors');
const { isSafeStorageId, isSafeStoredName, isInlineImageMime, formatDownloadName, inlineFileName } = require('../util');
const { applyBaseHeaders, FILE_CSP } = require('../http');
const { currentIdentity } = require('../identity');

function resolveStoredFile(ctx, submission, index) {
  if (!submission || !isSafeStorageId(submission.storageId)) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
  if (!Number.isSafeInteger(index) || index < 0 || index >= submission.files.length) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
  const file = submission.files[index];
  if (!file || !isSafeStoredName(file.stored)) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
  const root = path.resolve(ctx.store.uploadDir) + path.sep;
  const target = path.resolve(root, submission.storageId, file.stored);
  if (!target.startsWith(root)) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
  let stat;
  try { stat = fs.statSync(target); } catch (error) { throw httpError(404, 'FILE_NOT_FOUND', '文件不存在'); }
  if (!stat.isFile()) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
  if (typeof file.size === 'number' && stat.size !== file.size) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在或已损坏');
  return { file, target, stat };
}

async function sendFile(ctx, req, res, submissionId, index, allowInline) {
  const admin = ctx.adminSessions.authenticate(req);
  if (!admin) {
    const identity = currentIdentity(ctx, req);
    if (!identity) throw httpError(401, 'IDENTITY_REQUIRED', '请先验证身份后再查看文件');
    const sub = ctx.store.db.submissions.find((item) => item.id === submissionId);
    if (!sub) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
    if (!sub.ownerId || sub.ownerId !== identity.ownerId) throw httpError(403, 'FORBIDDEN', '你没有权限查看这个文件');
  }
  const submission = ctx.store.db.submissions.find((item) => item.id === submissionId);
  if (!submission) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
  const resolved = resolveStoredFile(ctx, submission, index);
  const inlineOk = Boolean(allowInline) && isInlineImageMime(resolved.file.mime) && isInlineImageMime(resolved.file.mime);
  const contentType = inlineOk ? resolved.file.mime : 'application/octet-stream';
  applyBaseHeaders(res);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': resolved.stat.size,
    'Content-Disposition': inlineOk ? inlineFileName(resolved.file.name) : formatDownloadName(resolved.file.name),
    'Content-Security-Policy': FILE_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store, max-age=0',
    'Cross-Origin-Resource-Policy': 'same-origin'
  });
  if (req.method === 'HEAD') { res.end(); return; }
  await pipeline(fs.createReadStream(resolved.target), res);
}

async function download(ctx, req, res, match, url) {
  const index = Number(match[2]);
  await sendFile(ctx, req, res, match[1], index, url.searchParams.get('inline') === '1');
}

async function legacyDownload(ctx, req, res, match, url) {
  const sid = String(url.searchParams.get('sid') || '');
  const index = Number(url.searchParams.get('i'));
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(sid) || !Number.isSafeInteger(index)) throw httpError(404, 'FILE_NOT_FOUND', '文件不存在');
  await sendFile(ctx, req, res, sid, index, url.searchParams.get('inline') === '1');
}

module.exports = { download, legacyDownload };
