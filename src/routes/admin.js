'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { HttpError, httpError } = require('../errors');
const {
  uid, sha256Hex, timingSafeEqualText, sanitizeText, normalizeSecret, parseRosterText,
  parseDeadline, isExpired, isInlineImageMime, isSafeStorageId, safeName
} = require('../util');
const { readJson, sendJSON, applyBaseHeaders, sendDownload, receiveToFile } = require('../http');
const { enforceRate, hashPassword, verifyPassword, validatePassword } = require('../security');
const { pruneSessions } = require('../identity');
const { createBackup, cleanupBackup, restoreBackup } = require('../backup');
const { writeZip, ZipError } = require('../zip');
const { removeStorageDir } = require('../storage');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateCode(groups, groupSize) {
  const chunks = [];
  for (let g = 0; g < groups; g++) {
    let chunk = '';
    for (let i = 0; i < groupSize; i++) chunk += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    chunks.push(chunk);
  }
  return chunks.join('-');
}

function generateJoinCode() { return generateCode(2, 5); }
function generateStudentCode() { return generateCode(3, 4); }
function joinHash(code) { return sha256Hex(normalizeSecret(code)); }

function requireAdmin(ctx, req) {
  const session = ctx.adminSessions.authenticate(req);
  if (!session) throw httpError(401, 'ADMIN_AUTH', '请先登录管理后台');
  return session;
}

function requireAdminWrite(ctx, req) {
  const session = requireAdmin(ctx, req);
  ctx.adminSessions.verifyCsrf(req, session);
  return session;
}

function adminSettings(settings) {
  return {
    className: settings.className,
    identityMode: settings.identityMode,
    allowOutside: Boolean(settings.allowOutside),
    hasAdminPassword: Boolean(settings.adminPasswordHash),
    hasJoinCode: Boolean(settings.joinCodeHash),
    adminPasswordUpdatedAt: settings.adminPasswordUpdatedAt || null
  };
}

function adminTask(task, now) {
  const expired = isExpired(task, now);
  return {
    id: task.id, title: task.title, desc: task.desc || '', deadline: task.deadline || '',
    allowResubmit: task.allowResubmit !== false, noteLabel: task.noteLabel || '',
    archived: Boolean(task.archived), expired,
    status: task.archived ? 'archived' : (expired ? 'closed' : 'open'),
    createdAt: task.createdAt, updatedAt: task.updatedAt || task.createdAt
  };
}

function adminSubmission(sub) {
  return {
    id: sub.id, taskId: sub.taskId, name: sub.name, note: sub.note || '',
    noteLabel: sub.noteLabel || '', noteValue: sub.noteValue || '',
    identityMode: sub.identityMode, createdAt: sub.createdAt, updatedAt: sub.updatedAt,
    resubmits: sub.resubmits || 0,
    files: sub.files.map((file, index) => ({
      index, name: file.name, size: file.size, mime: file.mime,
      inline: isInlineImageMime(file.mime),
      url: '/api/files/' + encodeURIComponent(sub.id) + '/' + index
    }))
  };
}

async function status(ctx, req, res) {
  const session = ctx.adminSessions.authenticate(req);
  sendJSON(res, 200, {
    ok: true,
    setupRequired: !ctx.store.db.settings.adminPasswordHash,
    authenticated: Boolean(session),
    csrfToken: session ? session.csrfToken : null,
    serverNow: Date.now()
  });
}

async function setup(ctx, req, res) {
  enforceRate(ctx, 'adminSetup', req);
  const body = await readJson(req, ctx.cfg);
  validatePassword(body.password);
  if (ctx.store.db.settings.adminPasswordHash) throw httpError(409, 'ADMIN_ALREADY_SETUP', '管理员口令已设置，请直接登录');
  const passwordHash = await hashPassword(body.password);
  const now = Date.now();
  ctx.store.transaction((draft) => {
    if (draft.settings.adminPasswordHash) throw httpError(409, 'ADMIN_ALREADY_SETUP', '管理员口令已设置，请直接登录');
    draft.settings.adminPasswordHash = passwordHash;
    draft.settings.adminPasswordUpdatedAt = now;
  });
  const session = ctx.adminSessions.create(res);
  sendJSON(res, 200, { ok: true, csrfToken: session.csrfToken, settings: adminSettings(ctx.store.db.settings) });
}

async function login(ctx, req, res) {
  enforceRate(ctx, 'adminLogin', req);
  const body = await readJson(req, ctx.cfg);
  const stored = ctx.store.db.settings.adminPasswordHash;
  if (!stored) throw httpError(409, 'SETUP_REQUIRED', '还没有设置管理员口令，请先完成初始化');
  if (typeof body.password !== 'string' || !body.password || body.password.length > 128) throw httpError(401, 'BAD_ADMIN_PASSWORD', '口令不正确');
  const valid = await verifyPassword(body.password, stored);
  if (!valid) throw httpError(401, 'BAD_ADMIN_PASSWORD', '口令不正确');
  const session = ctx.adminSessions.create(res);
  sendJSON(res, 200, { ok: true, csrfToken: session.csrfToken, settings: adminSettings(ctx.store.db.settings) });
}

async function logout(ctx, req, res) {
  const session = ctx.adminSessions.authenticate(req);
  if (session) ctx.adminSessions.verifyCsrf(req, session);
  ctx.adminSessions.destroy(req);
  ctx.adminSessions.clearCookie(res);
  sendJSON(res, 200, { ok: true });
}

async function changePassword(ctx, req, res) {
  enforceRate(ctx, 'adminLogin', req);
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  if (typeof body.currentPassword !== 'string' || !body.currentPassword) throw httpError(400, 'BAD_PASSWORD', '请输入当前口令');
  validatePassword(body.newPassword);
  const currentHash = ctx.store.db.settings.adminPasswordHash;
  if (!await verifyPassword(body.currentPassword, currentHash)) throw httpError(403, 'BAD_CURRENT_PASSWORD', '当前口令不正确');
  const newHash = await hashPassword(body.newPassword);
  const now = Date.now();
  ctx.store.transaction((draft) => {
    if (draft.settings.adminPasswordHash !== currentHash) throw httpError(409, 'PASSWORD_CHANGED', '口令刚刚已被修改，请重新登录后再试');
    draft.settings.adminPasswordHash = newHash;
    draft.settings.adminPasswordUpdatedAt = now;
  });
  ctx.adminSessions.clearAll();
  ctx.adminSessions.clearCookie(res);
  const session = ctx.adminSessions.create(res);
  sendJSON(res, 200, { ok: true, csrfToken: session.csrfToken, reauthRequired: false });
}

async function summary(ctx, req, res) {
  requireAdmin(ctx, req);
  const db = ctx.store.db;
  const now = Date.now();
  const counts = {};
  for (const task of db.tasks) counts[task.id] = 0;
  for (const sub of db.submissions) if (Object.prototype.hasOwnProperty.call(counts, sub.taskId)) counts[sub.taskId] += 1;
  sendJSON(res, 200, {
    ok: true,
    serverNow: now,
    settings: adminSettings(db.settings),
    roster: db.roster.map((student) => ({
      id: student.id,
      name: student.name,
      hasCode: Boolean(student.codeHash),
      bound: db.sessions.some((session) => session.mode === 'class' && session.studentId === student.id && (!session.expiresAt || session.expiresAt > now))
    })),
    tasks: db.tasks.map((task) => Object.assign(adminTask(task, now), { submissionCount: counts[task.id] || 0 })),
    submissions: db.submissions.map(adminSubmission),
    limits: { maxFiles: ctx.cfg.maxFiles, maxFileBytes: ctx.cfg.maxFileBytes, maxSubmissionBytes: ctx.cfg.maxSubmissionBytes },
    serverNow: Date.now()
  });
}

async function updateSettings(ctx, req, res) {
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  let className;
  if (body.className !== undefined) {
    if (typeof body.className !== 'string') throw httpError(400, 'BAD_CLASS_NAME', '班级名称无效');
    className = sanitizeText(body.className, 40);
    if (!className) throw httpError(400, 'BAD_CLASS_NAME', '班级名称不能为空');
  }
  let identityMode;
  if (body.identityMode !== undefined) {
    if (!['code', 'class', 'open'].includes(body.identityMode)) throw httpError(400, 'BAD_MODE', '身份模式无效');
    identityMode = body.identityMode;
  }
  let allowOutside;
  if (body.allowOutside !== undefined) {
    if (typeof body.allowOutside !== 'boolean') throw httpError(400, 'BAD_SETTING', 'allowOutside 必须是布尔值');
    allowOutside = body.allowOutside;
  }
  let generatedJoinCode = null;
  const updated = ctx.store.transaction((draft) => {
    const s = draft.settings;
    if (className !== undefined) s.className = className;
    if (identityMode !== undefined && identityMode !== s.identityMode) {
      s.identityMode = identityMode;
      draft.sessions = [];
      s.joinCodeHash = null;
    }
    if (allowOutside !== undefined) s.allowOutside = allowOutside;
    if (s.identityMode === 'class' && !s.joinCodeHash) {
      generatedJoinCode = generateJoinCode();
      s.joinCodeHash = joinHash(generatedJoinCode);
    }
    if (s.identityMode === 'open' && !s.allowOutside) {
      const names = new Set(draft.roster.map((student) => student.name.toLowerCase()));
      draft.sessions = draft.sessions.filter((session) => session.mode !== 'open' || names.has(String(session.name || '').toLowerCase()));
    }
    pruneSessions(draft, Date.now());
    return s;
  });
  sendJSON(res, 200, { ok: true, settings: adminSettings(updated), joinCode: generatedJoinCode });
}

async function rotateJoinCode(ctx, req, res) {
  requireAdminWrite(ctx, req);
  await readJson(req, ctx.cfg);
  let joinCode = null;
  ctx.store.transaction((draft) => {
    if (draft.settings.identityMode !== 'class') throw httpError(409, 'MODE_MISMATCH', '当前未启用班级邀请码模式');
    joinCode = generateJoinCode();
    draft.settings.joinCodeHash = joinHash(joinCode);
    draft.sessions = draft.sessions.filter((session) => session.mode !== 'class');
  });
  sendJSON(res, 200, { ok: true, joinCode });
}

async function studentCodes(ctx, req, res) {
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const resetAll = body.action === 'resetAll';
  if (body.action !== undefined && !resetAll && body.action !== 'generateMissing') throw httpError(400, 'BAD_ACTION', '操作类型无效');
  const codes = [];
  ctx.store.transaction((draft) => {
    if (resetAll) draft.sessions = draft.sessions.filter((session) => session.mode !== 'code');
    const used = new Set(draft.roster.filter((student) => student.codeHash).map((student) => student.codeHash));
    for (const student of draft.roster) {
      if (student.codeHash && !resetAll) continue;
      let code;
      let hash;
      do { code = generateStudentCode(); hash = sha256Hex(normalizeSecret(code)); } while (used.has(hash));
      used.add(hash);
      student.codeHash = hash;
      codes.push({ studentId: student.id, name: student.name, code });
    }
  });
  sendJSON(res, 200, { ok: true, codes, revoked: resetAll });
}

async function resetBindings(ctx, req, res) {
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const studentId = body.studentId === undefined || body.studentId === null || body.studentId === '' ? null : String(body.studentId);
  if (studentId && !ctx.store.db.roster.some((student) => student.id === studentId)) throw httpError(404, 'STUDENT_NOT_FOUND', '没有找到这位同学');
  let removed = 0;
  ctx.store.transaction((draft) => {
    const before = draft.sessions.length;
    draft.sessions = draft.sessions.filter((session) => !(session.mode === 'class' && (!studentId || session.studentId === studentId)));
    removed = before - draft.sessions.length;
  });
  sendJSON(res, 200, { ok: true, removed });
}

async function saveRoster(ctx, req, res) {
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const names = parseRosterText(body.text);
  if (!names.length) throw httpError(400, 'BAD_ROSTER', '名单不能为空，请至少输入一个姓名');
  const now = Date.now();
  let count = 0;
  ctx.store.transaction((draft) => {
    const oldByName = new Map(draft.roster.map((student) => [student.name.toLowerCase(), student]));
    const roster = names.map((name) => {
      const existing = oldByName.get(name.toLowerCase());
      if (existing) return { id: existing.id, name, codeHash: existing.codeHash, createdAt: existing.createdAt };
      return { id: uid('st', 8), name, codeHash: null, createdAt: now };
    });
    const ids = new Set(roster.map((student) => student.id));
    const keptNames = new Set(roster.map((student) => student.name.toLowerCase()));
    draft.roster = roster;
    draft.sessions = draft.sessions.filter((session) => {
      if (session.mode === 'code' || session.mode === 'class') return ids.has(session.studentId);
      if (session.mode === 'open') return draft.settings.allowOutside || keptNames.has(String(session.name || '').toLowerCase());
      return false;
    });
    count = roster.length;
  });
  sendJSON(res, 200, { ok: true, count });
}

async function saveTask(ctx, req, res) {
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const input = body.task;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'BAD_TASK', '任务数据无效');
  const changes = {};
  if (input.title !== undefined) {
    if (typeof input.title !== 'string') throw httpError(400, 'BAD_TITLE', '任务标题无效');
    changes.title = sanitizeText(input.title, 80);
    if (!changes.title) throw httpError(400, 'BAD_TITLE', '任务标题不能为空');
  }
  if (input.desc !== undefined) {
    if (typeof input.desc !== 'string') throw httpError(400, 'BAD_DESC', '任务说明无效');
    changes.desc = sanitizeText(input.desc, 500, true);
  }
  if (input.deadline !== undefined) {
    const parsed = parseDeadline(input.deadline);
    if (parsed === null) throw httpError(400, 'BAD_DEADLINE', '截止时间格式不正确');
    changes.deadline = parsed;
  }
  if (input.allowResubmit !== undefined) {
    if (typeof input.allowResubmit !== 'boolean') throw httpError(400, 'BAD_TASK', 'allowResubmit 必须是布尔值');
    changes.allowResubmit = input.allowResubmit;
  }
  if (input.noteLabel !== undefined) {
    if (typeof input.noteLabel !== 'string') throw httpError(400, 'BAD_TASK', '备注标签无效');
    changes.noteLabel = sanitizeText(input.noteLabel, 20);
  }
  if (input.archived !== undefined) {
    if (typeof input.archived !== 'boolean') throw httpError(400, 'BAD_TASK', 'archived 必须是布尔值');
    changes.archived = input.archived;
  }
  const taskId = input.id === undefined || input.id === null || input.id === '' ? null : String(input.id);
  if (taskId && !ctx.store.db.tasks.some((task) => task.id === taskId)) throw httpError(404, 'TASK_NOT_FOUND', '没有找到这个收集任务');
  if (!taskId && !changes.title) throw httpError(400, 'BAD_TITLE', '请填写任务标题');
  const now = Date.now();
  let savedId;
  ctx.store.transaction((draft) => {
    let task;
    if (taskId) {
      task = draft.tasks.find((item) => item.id === taskId);
      if (!task) throw httpError(404, 'TASK_NOT_FOUND', '没有找到这个收集任务');
    } else {
      task = {
        id: uid('t', 8), title: changes.title, desc: changes.desc || '', deadline: changes.deadline || '',
        allowResubmit: changes.allowResubmit !== undefined ? changes.allowResubmit : true,
        noteLabel: changes.noteLabel || '', archived: Boolean(changes.archived), createdAt: now, updatedAt: now
      };
      draft.tasks.push(task);
    }
    if (taskId) {
      for (const key of ['title', 'desc', 'deadline', 'allowResubmit', 'noteLabel', 'archived']) {
        if (changes[key] !== undefined) task[key] = changes[key];
      }
      task.updatedAt = now;
    }
    savedId = task.id;
  });
  const saved = ctx.store.db.tasks.find((task) => task.id === savedId);
  sendJSON(res, 200, { ok: true, task: adminTask(saved, now) });
}

async function deleteTask(ctx, req, res) {
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const id = String(body.id || '');
  const storageIds = [];
  ctx.store.transaction((draft) => {
    const index = draft.tasks.findIndex((task) => task.id === id);
    if (index < 0) throw httpError(404, 'TASK_NOT_FOUND', '没有找到这个收集任务');
    const removed = draft.submissions.filter((sub) => sub.taskId === id);
    for (const sub of removed) storageIds.push(sub.storageId);
    draft.submissions = draft.submissions.filter((sub) => sub.taskId !== id);
    draft.tasks.splice(index, 1);
  });
  for (const storageId of new Set(storageIds)) removeStorageDir(ctx.store, storageId);
  sendJSON(res, 200, { ok: true, removedSubmissions: storageIds.length });
}

async function deleteSubmission(ctx, req, res) {
  requireAdminWrite(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const id = String(body.id || '');
  let storageId = null;
  ctx.store.transaction((draft) => {
    const index = draft.submissions.findIndex((sub) => sub.id === id);
    if (index < 0) throw httpError(404, 'SUBMISSION_NOT_FOUND', '没有找到这条提交记录');
    storageId = draft.submissions[index].storageId;
    draft.submissions.splice(index, 1);
  });
  removeStorageDir(ctx.store, storageId);
  sendJSON(res, 200, { ok: true });
}

function csvCell(value) {
  let text = String(value == null ? '' : value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (/[",\r\n]/.test(text)) text = '"' + text.replace(/"/g, '""') + '"';
  return text;
}

async function exportCsv(ctx, req, res, match, url) {
  requireAdmin(ctx, req);
  const taskId = String(url.searchParams.get('taskId') || '');
  const onlyMissing = url.searchParams.get('onlyMissing') === '1';
  const db = ctx.store.db;
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw httpError(404, 'TASK_NOT_FOUND', '没有找到这个收集任务');
  const subs = db.submissions.filter((sub) => sub.taskId === taskId).sort((a, b) => a.createdAt - b.createdAt);
  const submittedKeys = new Set(subs.map((sub) => sub.name.toLowerCase()));
  const rosterKeys = new Set(db.roster.map((student) => student.name.toLowerCase()));
  const rows = [];
  if (!onlyMissing) {
    for (const sub of subs) {
      const noteText = sub.note ? (sub.noteLabel ? sub.noteLabel + '：' + sub.note : sub.note) : '';
      const status = sub.resubmits > 0 ? '已提交（重交 ' + sub.resubmits + ' 次）' : '已提交';
      rows.push([sub.name, status, new Date(sub.createdAt).toISOString(), new Date(sub.updatedAt).toISOString(), sub.files.length, noteText]);
    }
  }
  for (const student of db.roster) {
    if (!submittedKeys.has(student.name.toLowerCase())) rows.push([student.name, '未提交', '', '', '', '']);
  }
  let csv = '\uFEFF姓名,状态,首次提交时间,最后更新时间,文件数,备注\r\n';
  for (const row of rows) csv += row.map(csvCell).join(',') + '\r\n';
  const filename = task.title + (onlyMissing ? '_未交名单.csv' : '_提交统计.csv');
  applyBaseHeaders(res);
  const body = Buffer.from(csv, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': body.length,
    'Content-Disposition': 'attachment; filename="export.csv"; filename*=UTF-8\'\'' + encodeURIComponent(filename),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function exportZip(ctx, req, res, match, url) {
  requireAdmin(ctx, req);
  const taskId = String(url.searchParams.get('taskId') || '');
  const task = ctx.store.db.tasks.find((item) => item.id === taskId);
  if (!task) throw httpError(404, 'TASK_NOT_FOUND', '没有找到这个收集任务');
  const subs = ctx.store.db.submissions.filter((sub) => sub.taskId === taskId).sort((a, b) => a.createdAt - b.createdAt);
  if (!subs.length) throw httpError(400, 'NO_SUBMISSIONS', '这项任务还没有任何提交');
  const entries = [];
  const folderCounts = new Map();
  const uploadRoot = path.resolve(ctx.store.uploadDir) + path.sep;
  for (const sub of subs) {
    const base = safeName(sub.name || '未署名', '未署名').replace(/\.+$/, '') || '未署名';
    const baseKey = base.toLowerCase();
    const count = (folderCounts.get(baseKey) || 0) + 1;
    folderCounts.set(baseKey, count);
    const folder = count > 1 ? base + '(' + count + ')' : base;
    for (let i = 0; i < sub.files.length; i++) {
      const file = sub.files[i];
      if (!isSafeStorageId(sub.storageId)) throw httpError(500, 'FILE_MISSING', '提交记录中的文件路径无效');
      const filePath = path.resolve(ctx.store.uploadDir, sub.storageId, file.stored);
      if (!filePath.startsWith(uploadRoot)) throw httpError(500, 'FILE_MISSING', '提交记录中的文件路径无效');
      let stat;
      try { stat = fs.statSync(filePath); } catch (error) { throw httpError(500, 'FILE_MISSING', '服务器上缺少提交文件：' + sub.name + ' / ' + file.name); }
      if (!stat.isFile() || stat.size !== file.size) throw httpError(500, 'FILE_MISSING', '服务器上的提交文件不完整：' + sub.name + ' / ' + file.name);
      const entryName = folder + '/' + (sub.files.length > 1 ? String(i + 1) + '_' : '') + safeName(file.name, 'file');
      entries.push({ name: entryName, filePath });
    }
  }
  if (!entries.length) throw httpError(400, 'NO_FILES', '这项任务没有任何可打包的文件');
  const zipPath = path.join(ctx.store.tmpDir, uid('pack', 12) + '.zip');
  try {
    try { await writeZip(zipPath, entries); }
    catch (error) {
      if (error instanceof ZipError) throw httpError(500, 'PACK_FAILED', '打包失败：' + error.message);
      throw error;
    }
    await sendDownload(res, zipPath, task.title + '_全部文件.zip', 'application/zip');
  } finally {
    try { fs.unlinkSync(zipPath); } catch (error) { /* ignore */ }
  }
}

async function downloadBackup(ctx, req, res) {
  requireAdmin(ctx, req);
  const backup = await createBackup(ctx);
  try { await sendDownload(res, backup.zipPath, ctx.store.db.settings.className + '_备份.zip', 'application/zip'); }
  finally { cleanupBackup(backup); }
}

async function restore(ctx, req, res) {
  requireAdminWrite(ctx, req);
  enforceRate(ctx, 'restore', req);
  const tmpPath = path.join(ctx.store.tmpDir, uid('incoming', 12) + '.zip');
  try {
    await receiveToFile(req, tmpPath, ctx.cfg.maxRestoreBytes);
    const restored = await restoreBackup(ctx, tmpPath);
    ctx.store.transaction((draft) => { draft.sessions = []; });
    ctx.uploads.clear();
    ctx.adminSessions.clearAll();
    ctx.adminSessions.clearCookie(res);
    sendJSON(res, 200, { ok: true, restored, reauthRequired: true });
  } finally {
    try { fs.unlinkSync(tmpPath); } catch (error) { /* ignore */ }
  }
}

module.exports = {
  status, setup, login, logout, changePassword, summary, updateSettings, rotateJoinCode,
  studentCodes, resetBindings, saveRoster, saveTask, deleteTask, deleteSubmission,
  exportCsv, exportZip, downloadBackup, restore
};
