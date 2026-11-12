'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.CC_DATA_DIR || path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT) || 3000;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* ---------------------------------- 数据层 --------------------------------- */

let db = null;

function loadDB() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    db = null;
  }
  if (!db || typeof db !== 'object' || Array.isArray(db)) db = {};
  db.settings = Object.assign(
    { className: '我的班级', adminCode: '1234', allowOutside: true },
    db.settings || {}
  );
  if (!Array.isArray(db.roster)) db.roster = [];
  if (!Array.isArray(db.tasks)) db.tasks = [];
  if (!Array.isArray(db.submissions)) db.submissions = [];
}
let saveTimer = null;
function saveDB() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
      fs.renameSync(tmp, DB_FILE);
    } catch (e) {
      console.error('save db failed', e);
    }
  }, 150);
}

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(6).toString('hex');
}

loadDB();

/* --------------------------------- 工具函数 -------------------------------- */

function sendJSON(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function serveFile(res, filePath, downloadName) {
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': buf.length,
  };
  if (downloadName) {
    headers['Content-Disposition'] =
      "attachment; filename*=UTF-8''" + encodeURIComponent(downloadName);
  } else if (ext === '.html') {
    headers['Cache-Control'] = 'no-cache';
  }
  res.writeHead(200, headers);
  res.end(buf);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const cap = limit || 90 * 1024 * 1024;
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > cap) {
        reject(new Error('TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJSON(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (e) {
    throw new Error('BAD_JSON');
  }
}

function safeName(name) {
  return String(name || 'file')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .slice(-80);
}

function guessExt(mime) {
  const map = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };
  return map[mime] || '';
}

/* ---------------------------------- ZIP ---------------------------------- */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime =
    ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate =
    (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(e.data.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    parts.push(lh, nameBuf, e.data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(e.data.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);

    offset += 30 + nameBuf.length + e.data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

/* -------------------------------- 业务逻辑 -------------------------------- */

function isAdmin(url, body) {
  const code = String(url.searchParams.get('code') || (body && body.code) || '');
  return code === String(db.settings.adminCode);
}

function publicTask(t) {
  return {
    id: t.id,
    title: t.title,
    desc: t.desc || '',
    deadline: t.deadline || '',
    allowResubmit: t.allowResubmit !== false,
    noteLabel: t.noteLabel || '',
    archived: !!t.archived,
    createdAt: t.createdAt,
  };
}

function normalizeTask(input, base) {
  const t = base || { id: uid('t'), createdAt: Date.now() };
  if (typeof input.title === 'string') t.title = input.title.trim().slice(0, 80) || '未命名收集';
  if (typeof input.desc === 'string') t.desc = input.desc.trim().slice(0, 500);
  if (typeof input.deadline === 'string') t.deadline = input.deadline.trim().slice(0, 30);
  if (typeof input.allowResubmit === 'boolean') t.allowResubmit = input.allowResubmit;
  if (typeof input.noteLabel === 'string') t.noteLabel = input.noteLabel.trim().slice(0, 20);
  if (typeof input.archived === 'boolean') t.archived = input.archived;
  return t;
}

async function handleApi(req, res, url) {
  const p = url.pathname;

  /* ---------- 学生端 ---------- */

  if (p === '/api/public' && req.method === 'GET') {
    return sendJSON(res, 200, {
      ok: true,
      className: db.settings.className,
      allowOutside: !!db.settings.allowOutside,
      roster: db.roster,
      tasks: db.tasks.filter((t) => !t.archived).map(publicTask),
      stats: db.tasks.reduce((acc, t) => {
        acc[t.id] = db.submissions.filter((s) => s.taskId === t.id).length;
        return acc;
      }, {}),
    });
  }

  if (p === '/api/my' && req.method === 'GET') {
    const name = String(url.searchParams.get('name') || '').trim();
    const mine = db.submissions
      .filter((s) => s.name === name)
      .map((s) => ({
        id: s.id,
        taskId: s.taskId,
        note: s.note || '',
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        files: (s.files || []).map((f) => ({ name: f.name, size: f.size, mime: f.mime })),
      }));
    return sendJSON(res, 200, { ok: true, mine });
  }

  if (p === '/api/submit' && req.method === 'POST') {
    const body = await readJSON(req);
    const taskId = String(body.taskId || '');
    const name = String(body.name || '').trim();
    const note = String(body.note || '').trim().slice(0, 300);
    const task = db.tasks.find((t) => t.id === taskId);

    if (!task) return sendJSON(res, 400, { ok: false, error: '这个收集任务不存在了' });
    if (task.archived) return sendJSON(res, 400, { ok: false, error: '这个收集任务已结束' });
    if (!name) return sendJSON(res, 400, { ok: false, error: '请先选择你的名字' });
    if (db.roster.length && !db.roster.includes(name) && !db.settings.allowOutside) {
      return sendJSON(res, 400, { ok: false, error: '你的名字不在名单里，请联系班长' });
    }

    const files = Array.isArray(body.files) ? body.files : [];
    if (!files.length && !note) {
      return sendJSON(res, 400, { ok: false, error: '请至少上传一个文件' });
    }
    if (files.length > 12) {
      return sendJSON(res, 400, { ok: false, error: '一次最多上传 12 个文件' });
    }

    const existing = db.submissions.find((s) => s.taskId === taskId && s.name === name);
    if (existing && task.allowResubmit === false) {
      return sendJSON(res, 400, { ok: false, error: '你已经交过了，这项不允许重复提交' });
    }

    // 先落盘文件
    const subId = existing ? existing.id : uid('s');
    const dir = path.join(UPLOAD_DIR, subId);
    fs.mkdirSync(dir, { recursive: true });
    if (existing) {
      for (const f of existing.files || []) {
        try {
          fs.unlinkSync(path.join(dir, f.stored));
        } catch (e) {}
      }
    }

    const savedFiles = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i] || {};
      let data;
      try {
        data = Buffer.from(String(f.data || ''), 'base64');
      } catch (e) {
        continue;
      }
      if (!data.length) continue;
      if (data.length > 25 * 1024 * 1024) {
        return sendJSON(res, 400, { ok: false, error: '有文件超过 25MB，请压缩后再传' });
      }
      let base = safeName(f.name || 'file');
      if (!path.extname(base)) base += guessExt(f.mime);
      const stored = i + '_' + base;
      fs.writeFileSync(path.join(dir, stored), data);
      savedFiles.push({
        name: base,
        size: data.length,
        mime: String(f.mime || 'application/octet-stream'),
        stored,
      });
    }

    if (!savedFiles.length && !note) {
      return sendJSON(res, 400, { ok: false, error: '文件上传失败，请重试' });
    }

    const now = Date.now();
    if (existing) {
      existing.note = note;
      existing.files = savedFiles;
      existing.updatedAt = now;
      existing.resubmits = (existing.resubmits || 0) + 1;
      existing.ua = String(req.headers['user-agent'] || '').slice(0, 200);
    } else {
      db.submissions.push({
        id: subId,
        taskId,
        name,
        note,
        files: savedFiles,
        createdAt: now,
        updatedAt: now,
        resubmits: 0,
        ua: String(req.headers['user-agent'] || '').slice(0, 200),
      });
    }
    saveDB();
    return sendJSON(res, 200, { ok: true, updated: !!existing });
  }

  if (p === '/api/unsend' && req.method === 'POST') {
    const body = await readJSON(req);
    const id = String(body.id || '');
    const name = String(body.name || '').trim();
    const idx = db.submissions.findIndex((s) => s.id === id && s.name === name);
    if (idx < 0) return sendJSON(res, 404, { ok: false, error: '没找到你的提交记录' });
    const sub = db.submissions[idx];
    const task = db.tasks.find((t) => t.id === sub.taskId);
    if (task && task.allowResubmit === false) {
      return sendJSON(res, 400, { ok: false, error: '这项不允许撤销，请联系班长' });
    }
    db.submissions.splice(idx, 1);
    try {
      fs.rmSync(path.join(UPLOAD_DIR, sub.id), { recursive: true, force: true });
    } catch (e) {}
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  /* ---------- 文件下载 ---------- */

  if (p === '/file' && req.method === 'GET') {
    const sid = String(url.searchParams.get('sid') || '');
    const i = Number(url.searchParams.get('i') || 0);
    const sub = db.submissions.find((s) => s.id === sid);
    if (!sub) return sendJSON(res, 404, { ok: false, error: '文件不存在' });
    const f = (sub.files || [])[i];
    if (!f) return sendJSON(res, 404, { ok: false, error: '文件不存在' });
    const fp = path.join(UPLOAD_DIR, sub.id, f.stored);
    const inline = url.searchParams.get('inline') === '1';
    return serveFile(res, fp, inline ? null : sub.name + '_' + f.name);
  }

  /* ---------- 班长后台 ---------- */

  if (p === '/api/admin/verify' && req.method === 'POST') {
    const body = await readJSON(req);
    if (!isAdmin(url, body)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/admin/summary' && req.method === 'GET') {
    if (!isAdmin(url)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    return sendJSON(res, 200, {
      ok: true,
      settings: {
        className: db.settings.className,
        allowOutside: !!db.settings.allowOutside,
        adminCode: "",
      },
      roster: db.roster,
      tasks: db.tasks.map(publicTask),
      submissions: db.submissions.map((s) => ({
        id: s.id,
        taskId: s.taskId,
        name: s.name,
        note: s.note || '',
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        resubmits: s.resubmits || 0,
        files: (s.files || []).map((f) => ({ name: f.name, size: f.size, mime: f.mime })),
      })),
    });
  }

  if (p === '/api/admin/task' && req.method === 'POST') {
    const body = await readJSON(req);
    if (!isAdmin(url, body)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    const input = body.task || {};
    if (input.id) {
      const t = db.tasks.find((x) => x.id === input.id);
      if (!t) return sendJSON(res, 404, { ok: false, error: '任务不存在' });
      normalizeTask(input, t);
    } else {
      db.tasks.unshift(normalizeTask(input, null));
    }
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/admin/task/delete' && req.method === 'POST') {
    const body = await readJSON(req);
    if (!isAdmin(url, body)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    const id = String(body.id || '');
    const subs = db.submissions.filter((s) => s.taskId === id);
    for (const s of subs) {
      try {
        fs.rmSync(path.join(UPLOAD_DIR, s.id), { recursive: true, force: true });
      } catch (e) {}
    }
    db.submissions = db.submissions.filter((s) => s.taskId !== id);
    db.tasks = db.tasks.filter((t) => t.id !== id);
    saveDB();
    return sendJSON(res, 200, { ok: true, removed: subs.length });
  }

  if (p === '/api/admin/roster' && req.method === 'POST') {
    const body = await readJSON(req);
    if (!isAdmin(url, body)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    const raw = String(body.text || '');
    const names = [];
    for (const line of raw.split(/[\n\r]+/)) {
      // 先去掉行首序号："1. " "2、" "3) " "4．"
      const cleaned = line.replace(/^\s*\d+\s*[、.．)）\]]\s*/, '');
      for (const part of cleaned.split(/[,，;；、\t]+/)) {
        const n = part.trim();
        if (n) names.push(n);
      }
    }
    const seen = new Set();
    const list = [];
    for (const n of names) {
      const k = n.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      list.push(n.slice(0, 30));
    }
    db.roster = list;
    saveDB();
    return sendJSON(res, 200, { ok: true, count: list.length });
  }

  if (p === '/api/admin/settings' && req.method === 'POST') {
    const body = await readJSON(req);
    if (!isAdmin(url, body)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    if (typeof body.className === 'string') {
      db.settings.className = body.className.trim().slice(0, 40) || '我的班级';
    }
    if (typeof body.allowOutside === 'boolean') db.settings.allowOutside = body.allowOutside;
    if (typeof body.newCode === 'string' && body.newCode.trim()) {
      db.settings.adminCode = body.newCode.trim().slice(0, 30);
    }
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/admin/submission/delete' && req.method === 'POST') {
    const body = await readJSON(req);
    if (!isAdmin(url, body)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    const id = String(body.id || '');
    const idx = db.submissions.findIndex((s) => s.id === id);
    if (idx < 0) return sendJSON(res, 404, { ok: false, error: '记录不存在' });
    try {
      fs.rmSync(path.join(UPLOAD_DIR, id), { recursive: true, force: true });
    } catch (e) {}
    db.submissions.splice(idx, 1);
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/admin/csv' && req.method === 'GET') {
    if (!isAdmin(url)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    const taskId = String(url.searchParams.get('taskId') || '');
    const task = db.tasks.find((t) => t.id === taskId);
    if (!task) return sendJSON(res, 404, { ok: false, error: '任务不存在' });
    const subs = db.submissions.filter((s) => s.taskId === taskId);
    const byName = new Map(subs.map((s) => [s.name, s]));
    const roster = db.roster.length ? db.roster.slice() : subs.map((s) => s.name);
    for (const s of subs) if (!roster.includes(s.name)) roster.push(s.name);

    const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const fmt = (ts) =>
      new Date(ts).toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-');
    const lines = [['姓名', '是否已交', '提交时间', '文件数', '备注'].map(esc).join(',')];
    for (const name of roster) {
      const s = byName.get(name);
      lines.push(
        [
          esc(name),
          esc(s ? '已交' : '未交'),
          esc(s ? fmt(s.updatedAt || s.createdAt) : ''),
          esc(s ? (s.files || []).length : 0),
          esc(s ? s.note || '' : ''),
        ].join(',')
      );
    }
    const csv = '\ufeff' + lines.join('\r\n');
    const buf = Buffer.from(csv, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Length': buf.length,
      'Content-Disposition':
        "attachment; filename*=UTF-8''" + encodeURIComponent(task.title + '_提交情况.csv'),
    });
    return res.end(buf);
  }

  if (p === '/api/admin/zip' && req.method === 'GET') {
    if (!isAdmin(url)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    const taskId = String(url.searchParams.get('taskId') || '');
    const task = db.tasks.find((t) => t.id === taskId);
    if (!task) return sendJSON(res, 404, { ok: false, error: '任务不存在' });
    const subs = db.submissions.filter((s) => s.taskId === taskId);
    const entries = [];
    for (const s of subs) {
      const files = s.files || [];
      if (!files.length) {
        entries.push({ name: s.name + '/_无文件.txt', data: Buffer.from('该同学未上传文件。备注：' + (s.note || ''), 'utf8') });
      }
      files.forEach((f, i) => {
        try {
          const data = fs.readFileSync(path.join(UPLOAD_DIR, s.id, f.stored));
          entries.push({ name: s.name + '/' + (files.length > 1 ? i + 1 + '_' : '') + f.name, data });
        } catch (e) {}
      });
    }
    if (!entries.length) {
      return sendJSON(res, 400, { ok: false, error: '这项还没有人交东西' });
    }
    const zip = makeZip(entries);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': zip.length,
      'Content-Disposition':
        "attachment; filename*=UTF-8''" + encodeURIComponent(task.title + '_全部文件.zip'),
    });
    return res.end(zip);
  }

  if (p === '/api/admin/backup' && req.method === 'GET') {
    if (!isAdmin(url)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    const buf = Buffer.from(JSON.stringify(db, null, 2), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': buf.length,
      'Content-Disposition':
        "attachment; filename*=UTF-8''" + encodeURIComponent('收集数据备份.json'),
    });
    return res.end(buf);
  }

  if (p === '/api/admin/restore' && req.method === 'POST') {
    const body = await readJSON(req);
    if (!isAdmin(url, body)) return sendJSON(res, 401, { ok: false, error: '口令不对' });
    return sendJSON(res, 400, {
      ok: false,
      error: '备份文件仅用于留档查看，暂不支持一键恢复。',
    });
  }

  return sendJSON(res, 404, { ok: false, error: '接口不存在' });
}

/* --------------------------------- 服务器 --------------------------------- */

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    const p = url.pathname;

    if (p === '/' || p === '/index.html') {
      return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (p === '/admin' || p === '/admin.html') {
      return serveFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    }
    if (p.startsWith('/api/') || p === '/file') {
      return await handleApi(req, res, url);
    }
    if (p.startsWith('/assets/')) {
      return serveFile(res, path.join(PUBLIC_DIR, p));
    }
    // 兜底静态资源
    const candidate = path.join(PUBLIC_DIR, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (candidate.startsWith(PUBLIC_DIR) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return serveFile(res, candidate);
    }
    return sendJSON(res, 404, { ok: false, error: '页面不存在' });
  } catch (e) {
    console.error('request error', e);
    if (res.headersSent) return res.end();
    if (e && e.message === 'TOO_LARGE') {
      return sendJSON(res, 413, { ok: false, error: '上传内容太大了，请减少文件或压缩后再试' });
    }
    if (e && e.message === 'BAD_JSON') {
      return sendJSON(res, 400, { ok: false, error: '请求格式有误' });
    }
    return sendJSON(res, 500, { ok: false, error: '服务器出错了，请稍后再试' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('class-collect running at http://0.0.0.0:' + PORT);
});
