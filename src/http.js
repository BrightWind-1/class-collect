'use strict';

const fs = require('node:fs');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { HttpError, httpError } = require('./errors');
const { formatDownloadName } = require('./util');
const { ZipError } = require('./zip');

const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const API_CSP = "default-src 'none'; frame-ancestors 'none'";
const FILE_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'";

function applyBaseHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}

function sendJSON(res, status, payload, extraHeaders) {
  if (res.headersSent) return;
  applyBaseHeaders(res);
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': API_CSP
  }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(body);
}

function sendEmpty(res, status, extraHeaders) {
  if (res.headersSent) return;
  applyBaseHeaders(res);
  res.writeHead(status || 204, Object.assign({ 'Cache-Control': 'no-store' }, extraHeaders || {}));
  res.end();
}

function handleError(error, req, res, cfg) {
  if (res.writableEnded) return;
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = '服务器内部错误，请稍后重试';
  let headers = {};
  if (error instanceof HttpError) {
    status = error.status;
    code = error.code;
    message = error.message;
    headers = error.headers || {};
  } else if (error instanceof ZipError) {
    status = 400;
    code = 'BAD_BACKUP';
    message = error.message;
  }
  if (res.headersSent) {
    if (!(error instanceof HttpError) && !(error instanceof ZipError)) {
      const ignorable = ['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'EPIPE'].includes(error && error.code);
      if (!ignorable) console.error('[class-collect] response interrupted:', error);
    }
    if (!res.destroyed) res.destroy();
    return;
  }
  if (!(error instanceof HttpError) && !(error instanceof ZipError)) {
    console.error('[class-collect] request failed:', error);
  }
  try {
    sendJSON(res, status, { ok: false, code, error: message }, headers);
  } catch (sendError) {
    if (cfg && cfg.debug) console.error(sendError);
    if (!res.destroyed) res.destroy();
  }
}

async function readJson(req, cfg) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) throw httpError(415, 'JSON_REQUIRED', '请求必须使用 application/json');
  const maxBytes = cfg.maxJsonBytes;
  const header = req.headers['content-length'];
  if (header !== undefined && Number(header) > maxBytes) throw httpError(413, 'BODY_TOO_LARGE', '请求内容过大');
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) throw httpError(413, 'BODY_TOO_LARGE', '请求内容过大');
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error && (error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_PREMATURE_CLOSE')) throw httpError(400, 'REQUEST_ABORTED', '请求已中断');
    throw error;
  }
  if (!size) return {};
  let parsed;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (error) { throw httpError(400, 'BAD_JSON', '请求 JSON 格式不正确'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw httpError(400, 'BAD_JSON', '请求体必须是 JSON 对象');
  return parsed;
}

async function receiveToFile(req, filePath, maxBytes) {
  const header = req.headers['content-length'];
  if (header !== undefined) {
    if (!/^\d+$/.test(String(header))) throw httpError(400, 'BAD_CONTENT_LENGTH', 'Content-Length 无效');
    if (Number(header) > maxBytes) throw httpError(413, 'FILE_TOO_LARGE', '上传内容超过大小限制');
  }
  let received = 0;
  const out = fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) callback(new HttpError(413, 'FILE_TOO_LARGE', '上传内容超过大小限制'));
      else callback(null, chunk);
    }
  });
  try {
    await pipeline(req, limiter, out);
    return received;
  } catch (error) {
    try { fs.unlinkSync(filePath); } catch (unlinkError) { /* ignore */ }
    if (error && error.code === 'ECONNRESET') throw httpError(400, 'UPLOAD_ABORTED', '上传中断，请重试');
    throw error;
  }
}

function serveStatic(req, res, filePath, contentType) {
  let body;
  try { body = fs.readFileSync(filePath); }
  catch (error) { throw httpError(404, 'NOT_FOUND', '页面不存在'); }
  applyBaseHeaders(res);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': PAGE_CSP
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function sendDownload(res, filePath, fileName, contentType) {
  const stat = fs.statSync(filePath);
  applyBaseHeaders(res);
  res.writeHead(200, {
    'Content-Type': contentType || 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': formatDownloadName(fileName),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': FILE_CSP
  });
  await pipeline(fs.createReadStream(filePath), res);
}

module.exports = {
  PAGE_CSP, API_CSP, FILE_CSP, applyBaseHeaders, sendJSON, sendEmpty, handleError,
  readJson, receiveToFile, serveStatic, sendDownload
};
