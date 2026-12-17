'use strict';

const http = require('node:http');
const path = require('node:path');
const { loadConfig } = require('./config');
const { JsonStore } = require('./store');
const { UploadManager } = require('./uploads');
const { RateLimiter, AdminSessions } = require('./security');
const { handleError, applyBaseHeaders, serveStatic } = require('./http');
const { httpError } = require('./errors');
const student = require('./routes/student');
const admin = require('./routes/admin');
const files = require('./routes/files');

const STATIC_ASSETS = {
  'app.css': 'text/css; charset=utf-8',
  'common.js': 'application/javascript; charset=utf-8',
  'student.js': 'application/javascript; charset=utf-8',
  'admin.js': 'application/javascript; charset=utf-8',
  'favicon.svg': 'image/svg+xml'
};

function buildRoutes() {
  return [
    ['GET', /^\/$/, (ctx, req, res) => serveStatic(req, res, path.join(ctx.cfg.publicDir, 'index.html'), 'text/html; charset=utf-8')],
    ['GET', /^\/index\.html$/, (ctx, req, res) => serveStatic(req, res, path.join(ctx.cfg.publicDir, 'index.html'), 'text/html; charset=utf-8')],
    ['GET', /^\/(?:admin|admin\.html)$/, (ctx, req, res) => serveStatic(req, res, path.join(ctx.cfg.publicDir, 'admin.html'), 'text/html; charset=utf-8')],
    ['GET', /^\/favicon\.ico$/, (ctx, req, res) => serveStatic(req, res, path.join(ctx.cfg.publicDir, 'favicon.svg'), 'image/svg+xml')],
    // 根路径是当前页面使用的地址；/assets/* 保留为兼容旧书签与 CDN 规则。
    ...Object.entries(STATIC_ASSETS).flatMap(([name, type]) => {
      const pattern = new RegExp('^/(?:assets/)?' + name.replace('.', '\\.') + '$');
      return [['GET', pattern, (ctx, req, res) => serveStatic(req, res, path.join(ctx.cfg.publicDir, name), type)]];
    }),

    ['GET', /^\/api\/public$/, student.publicInfo],
    ['GET', /^\/api\/student\/context$/, student.context],
    ['GET', /^\/api\/student\/open\/roster$/, student.openRoster],
    ['GET', /^\/api\/my$/, student.mySubmissions],
    ['POST', /^\/api\/student\/code-login$/, student.codeLogin],
    ['POST', /^\/api\/student\/class\/verify$/, student.classVerify],
    ['POST', /^\/api\/student\/class\/join$/, student.joinClass],
    ['POST', /^\/api\/student\/select$/, student.openSelect],
    ['POST', /^\/api\/student\/leave$/, student.leave],
    ['POST', /^\/api\/uploads$/, student.createUpload],
    ['PUT', /^\/api\/uploads\/([A-Za-z0-9_-]+)\/content$/, student.uploadContent],
    ['DELETE', /^\/api\/uploads\/([A-Za-z0-9_-]+)$/, student.deleteUpload],
    ['POST', /^\/api\/submissions$/, student.submit],
    ['POST', /^\/api\/submissions\/unsend$/, student.unsend],
    ['GET', /^\/api\/files\/([A-Za-z0-9_-]+)\/(\d+)$/, files.download],
    ['GET', /^\/file$/, files.legacyDownload],

    ['GET', /^\/api\/admin\/status$/, admin.status],
    ['POST', /^\/api\/admin\/setup$/, admin.setup],
    ['POST', /^\/api\/admin\/login$/, admin.login],
    ['POST', /^\/api\/admin\/logout$/, admin.logout],
    ['POST', /^\/api\/admin\/password$/, admin.changePassword],
    ['GET', /^\/api\/admin\/summary$/, admin.summary],
    ['POST', /^\/api\/admin\/settings$/, admin.updateSettings],
    ['POST', /^\/api\/admin\/join-code\/rotate$/, admin.rotateJoinCode],
    ['POST', /^\/api\/admin\/student-codes$/, admin.studentCodes],
    ['POST', /^\/api\/admin\/bindings\/reset$/, admin.resetBindings],
    ['POST', /^\/api\/admin\/roster$/, admin.saveRoster],
    ['POST', /^\/api\/admin\/task$/, admin.saveTask],
    ['POST', /^\/api\/admin\/task-delete$/, admin.deleteTask],
    ['POST', /^\/api\/admin\/submission-delete$/, admin.deleteSubmission],
    ['GET', /^\/api\/admin\/export\/csv$/, admin.exportCsv],
    ['GET', /^\/api\/admin\/export\/zip$/, admin.exportZip],
    ['GET', /^\/api\/admin\/backup$/, admin.downloadBackup],
    ['POST', /^\/api\/admin\/restore$/, admin.restore]
  ];
}

async function handleRequest(ctx, req, res) {
  applyBaseHeaders(res);
  let url;
  try { url = new URL(req.url || '/', 'http://localhost'); }
  catch (error) { throw httpError(400, 'BAD_URL', '请求地址无效'); }
  const pathname = url.pathname;
  if (!url.pathname.startsWith('/api/') && pathname.length > 1) {
    // Keep static paths literal; URL parsing normalizes dot segments before routing.
  }
  const isApi = pathname.startsWith('/api/') || pathname === '/file';
  if (isApi && !['GET', 'HEAD'].includes(req.method)) {
    if (String(req.headers['x-cc-request'] || '') !== '1') throw httpError(403, 'CSRF_REQUIRED', '缺少请求校验头，请刷新页面后重试');
  }
  let foundPath = false;
  for (const [method, pattern, handler] of ctx.routes) {
    const match = pattern.exec(pathname);
    if (!match) continue;
    foundPath = true;
    const methodOk = req.method === method || (req.method === 'HEAD' && method === 'GET');
    if (!methodOk) continue;
    await handler(ctx, req, res, match, url);
    return;
  }
  if (isApi) {
    if (foundPath) throw httpError(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    throw httpError(404, foundPath ? 'NOT_FOUND' : 'API_NOT_FOUND', '接口不存在');
  }
  if (pathname.startsWith('/assets/') && pathname.includes('..')) throw httpError(404, 'NOT_FOUND', '资源不存在');
  throw httpError(404, 'NOT_FOUND', '页面不存在');
}

function createService(overrides) {
  const cfg = loadConfig(overrides);
  const store = new JsonStore(cfg);
  store.init();
  const ctx = {
    cfg,
    store,
    uploads: new UploadManager(cfg, store),
    limiter: new RateLimiter(cfg.rateLimits),
    adminSessions: new AdminSessions({ ttlMs: cfg.adminSessionTtlMs, secure: cfg.secureCookies }),
    routes: buildRoutes()
  };
  const server = http.createServer((req, res) => {
    handleRequest(ctx, req, res).catch((error) => handleError(error, req, res, cfg));
  });
  server.on('clientError', (error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  const houseTimer = setInterval(() => {
    ctx.adminSessions.prune();
    ctx.limiter.prune();
  }, 60 * 1000);
  if (houseTimer.unref) houseTimer.unref();
  const service = {
    ctx, cfg, store, server, routes: ctx.routes,
    listen() {
      return new Promise((resolve, reject) => {
        const onError = (error) => { server.removeListener('listening', onListening); reject(error); };
        const onListening = () => { server.removeListener('error', onError); resolve(server.address()); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(cfg.port, cfg.host);
      });
    },
    async close() {
      clearInterval(houseTimer);
      ctx.uploads.close();
      if (!server.listening) return;
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      });
    }
  };
  return service;
}

module.exports = { createService };
