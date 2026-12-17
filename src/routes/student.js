'use strict';

const { httpError } = require('../errors');
const { uid, sha256Hex, timingSafeEqualText, normalizeSecret, normalizeName, sanitizeText, isExpired, isInlineImageMime } = require('../util');
const { readJson, sendJSON } = require('../http');
const { enforceRate } = require('../security');
const { currentIdentity, requireIdentity, issueIdentity, clearStudentCookie, revokeCurrentIdentity, hasSubmissionForOwner } = require('../identity');
const { removeStorageDir } = require('../storage');

function publicTask(task, now) {
  const expired = isExpired(task, now);
  return {
    id: task.id,
    title: task.title,
    desc: task.desc || '',
    deadline: task.deadline || '',
    allowResubmit: task.allowResubmit !== false,
    noteLabel: task.noteLabel || '',
    expired,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt || task.createdAt
  };
}

function mySubmission(sub) {
  return {
    id: sub.id,
    taskId: sub.taskId,
    name: sub.name,
    note: sub.note || '',
    noteLabel: sub.noteLabel || '',
    noteValue: sub.noteValue || '',
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt,
    resubmits: sub.resubmits || 0,
    files: sub.files.map((file, index) => ({
      index,
      name: file.name,
      size: file.size,
      mime: file.mime,
      inline: isInlineImageMime(file.mime),
      url: '/api/files/' + encodeURIComponent(sub.id) + '/' + index
    }))
  };
}

function hasActiveBinding(db, studentId, now) {
  return db.sessions.some((session) => session.mode === 'class'
    && session.studentId === studentId
    && (!session.expiresAt || session.expiresAt > now));
}

function checkClassCode(db, supplied) {
  if (!db.settings.joinCodeHash) throw httpError(409, 'CLASS_CODE_NOT_SET', '班长还没有生成班级码');
  const hash = sha256Hex(normalizeSecret(supplied));
  return timingSafeEqualText(hash, db.settings.joinCodeHash);
}

async function publicInfo(ctx, req, res) {
  const db = ctx.store.db;
  const now = Date.now();
  const stats = {};
  for (const task of db.tasks) stats[task.id] = 0;
  for (const sub of db.submissions) if (Object.prototype.hasOwnProperty.call(stats, sub.taskId)) stats[sub.taskId] += 1;
  sendJSON(res, 200, {
    ok: true,
    className: db.settings.className,
    identityMode: db.settings.identityMode,
    allowOutside: Boolean(db.settings.allowOutside),
    hasRoster: db.roster.length > 0,
    rosterCount: db.roster.length,
    tasks: db.tasks.filter((task) => !task.archived).map((task) => publicTask(task, now)),
    stats,
    limits: { maxFiles: ctx.cfg.maxFiles, maxFileBytes: ctx.cfg.maxFileBytes, maxSubmissionBytes: ctx.cfg.maxSubmissionBytes },
    serverNow: now
  });
}

async function context(ctx, req, res) {
  const identity = currentIdentity(ctx, req);
  let canRename = false;
  if (identity && identity.mode === 'open') canRename = !hasSubmissionForOwner(ctx.store.db, identity.ownerId);
  sendJSON(res, 200, {
    ok: true,
    authenticated: Boolean(identity),
    mode: ctx.store.db.settings.identityMode,
    name: identity ? identity.name : '',
    canRename,
    serverNow: Date.now()
  });
}

async function codeLogin(ctx, req, res) {
  enforceRate(ctx, 'codeLogin', req);
  const body = await readJson(req, ctx.cfg);
  const db = ctx.store.db;
  if (db.settings.identityMode !== 'code') throw httpError(409, 'MODE_MISMATCH', '当前未启用每人专属码模式');
  const hash = sha256Hex(normalizeSecret(body.code));
  const student = db.roster.find((item) => item.codeHash && timingSafeEqualText(hash, item.codeHash));
  if (!student) throw httpError(401, 'BAD_CODE', '专属码不正确，请检查后重试');
  const issued = issueIdentity(ctx, req, res, { mode: 'code', studentId: student.id, name: student.name });
  sendJSON(res, 200, { ok: true, mode: 'code', studentId: issued.studentId, name: issued.name });
}

async function classVerify(ctx, req, res) {
  enforceRate(ctx, 'classVerify', req);
  const body = await readJson(req, ctx.cfg);
  const db = ctx.store.db;
  if (db.settings.identityMode !== 'class') throw httpError(409, 'MODE_MISMATCH', '当前未启用班级邀请码模式');
  if (!checkClassCode(db, body.code)) throw httpError(401, 'BAD_CLASS_CODE', '班级码不正确，请检查后重试');
  const now = Date.now();
  sendJSON(res, 200, {
    ok: true,
    students: db.roster.map((student) => ({ id: student.id, name: student.name, bound: hasActiveBinding(db, student.id, now) }))
  });
}

async function joinClass(ctx, req, res) {
  enforceRate(ctx, 'classJoin', req);
  const body = await readJson(req, ctx.cfg);
  const db = ctx.store.db;
  if (db.settings.identityMode !== 'class') throw httpError(409, 'MODE_MISMATCH', '当前未启用班级邀请码模式');
  if (!checkClassCode(db, body.code)) throw httpError(401, 'BAD_CLASS_CODE', '班级码不正确，请检查后重试');
  const student = db.roster.find((item) => item.id === String(body.studentId || ''));
  if (!student) throw httpError(404, 'STUDENT_NOT_FOUND', '没有找到这位同学，请刷新名单');
  const existing = currentIdentity(ctx, req);
  if (existing) {
    if (existing.studentId === student.id) {
      sendJSON(res, 200, { ok: true, alreadyBound: true, mode: 'class', studentId: student.id, name: student.name });
      return;
    }
    throw httpError(409, 'DEVICE_ALREADY_BOUND', '本机已经绑定其他同学；如需更换，请先由班长重置绑定');
  }
  if (hasActiveBinding(db, student.id, Date.now())) throw httpError(409, 'NAME_BOUND', '该同学已绑定其他设备；如更换了设备，请联系班长重置绑定');
  const issued = issueIdentity(ctx, req, res, { mode: 'class', studentId: student.id, name: student.name });
  sendJSON(res, 200, { ok: true, mode: 'class', studentId: issued.studentId, name: issued.name });
}

async function openRoster(ctx, req, res) {
  const db = ctx.store.db;
  if (db.settings.identityMode !== 'open') throw httpError(409, 'MODE_MISMATCH', '当前未启用直接选名模式');
  sendJSON(res, 200, { ok: true, names: db.roster.map((student) => student.name), allowOutside: Boolean(db.settings.allowOutside) });
}

async function openSelect(ctx, req, res) {
  enforceRate(ctx, 'nameSelect', req);
  const body = await readJson(req, ctx.cfg);
  const db = ctx.store.db;
  if (db.settings.identityMode !== 'open') throw httpError(409, 'MODE_MISMATCH', '当前未启用直接选名模式');
  const requested = normalizeName(body.name);
  if (!requested) throw httpError(400, 'BAD_NAME', '请先选择或输入姓名');
  const rosterStudent = db.roster.find((item) => item.name === requested);
  if (!rosterStudent && !db.settings.allowOutside) {
    throw httpError(403, 'NOT_IN_ROSTER', db.roster.length ? '你的姓名不在班级名单内，请联系班长' : '班级名单为空，请联系班长');
  }
  const canonicalName = rosterStudent ? rosterStudent.name : requested;
  const existing = currentIdentity(ctx, req);
  if (existing) {
    if (existing.mode !== 'open') throw httpError(409, 'MODE_MISMATCH', '当前身份模式已变化，请刷新页面');
    if (existing.name === canonicalName) {
      sendJSON(res, 200, { ok: true, mode: 'open', name: existing.name, canRename: !hasSubmissionForOwner(db, existing.ownerId), unchanged: true });
      return;
    }
    if (hasSubmissionForOwner(db, existing.ownerId)) throw httpError(409, 'NAME_LOCKED', '已有提交记录，不能直接更改称呼；请联系班长处理');
    ctx.store.transaction((draft) => {
      const session = draft.sessions.find((item) => item.id === existing.session.id);
      if (!session) throw httpError(401, 'IDENTITY_REQUIRED', '请先验证身份');
      session.name = canonicalName;
    });
    sendJSON(res, 200, { ok: true, mode: 'open', name: canonicalName, canRename: true, renamed: true });
    return;
  }
  issueIdentity(ctx, req, res, { mode: 'open', name: canonicalName });
  sendJSON(res, 200, { ok: true, mode: 'open', name: canonicalName, canRename: true });
}

async function leave(ctx, req, res) {
  enforceRate(ctx, 'stateChange', req);
  revokeCurrentIdentity(ctx, req);
  clearStudentCookie(res, ctx.cfg);
  sendJSON(res, 200, { ok: true });
}

async function mySubmissions(ctx, req, res) {
  const identity = requireIdentity(ctx, req);
  const mine = ctx.store.db.submissions
    .filter((sub) => sub.ownerId === identity.ownerId)
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
    .map(mySubmission);
  sendJSON(res, 200, { ok: true, mine });
}

async function createUpload(ctx, req, res) {
  enforceRate(ctx, 'uploadCreate', req);
  const identity = requireIdentity(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const db = ctx.store.db;
  const task = db.tasks.find((item) => item.id === String(body.taskId || ''));
  if (!task || task.archived) throw httpError(409, 'TASK_CLOSED', '这个收集任务不存在或已结束');
  if (isExpired(task, Date.now())) throw httpError(409, 'DEADLINE_PASSED', '已过截止时间，无法提交');
  const existing = db.submissions.find((sub) => sub.taskId === task.id && sub.ownerId === identity.ownerId);
  if (existing && task.allowResubmit === false) throw httpError(409, 'RESUBMIT_NOT_ALLOWED', '这项任务不允许重复提交');
  if (existing && existing.files.length > 0 && ctx.cfg.maxFiles < 1) throw httpError(413, 'TOO_MANY_FILES', '无法继续上传');
  const upload = ctx.uploads.create({ name: body.name, size: body.size, mime: body.mime, taskId: task.id, mode: identity.mode }, identity.ownerId);
  sendJSON(res, 201, { ok: true, upload });
}

async function uploadContent(ctx, req, res, match) {
  const identity = requireIdentity(ctx, req);
  const rec = await ctx.uploads.receive(req, match[1], identity.ownerId);
  sendJSON(res, 200, { ok: true, upload: { id: rec.id, name: rec.name, size: rec.actualSize, mime: rec.mime, status: rec.status } });
}

async function deleteUpload(ctx, req, res, match) {
  const identity = requireIdentity(ctx, req);
  ctx.uploads.discard(match[1], identity.ownerId);
  sendJSON(res, 200, { ok: true });
}

async function submit(ctx, req, res) {
  enforceRate(ctx, 'submit', req);
  const identity = requireIdentity(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const store = ctx.store;
  const db = store.db;
  const taskId = String(body.taskId || '');
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw httpError(404, 'TASK_NOT_FOUND', '这个收集任务不存在了');
  if (task.archived) throw httpError(409, 'TASK_CLOSED', '这个收集任务已结束');
  if (isExpired(task, Date.now())) throw httpError(409, 'DEADLINE_PASSED', '已过截止时间，无法提交');
  const existing = db.submissions.find((sub) => sub.taskId === taskId && sub.ownerId === identity.ownerId);
  if (existing && task.allowResubmit === false) throw httpError(409, 'RESUBMIT_NOT_ALLOWED', '你已经交过了，这项任务不允许重复提交');
  const rawNote = body.note !== undefined ? body.note : body.noteValue;
  const note = sanitizeText(rawNote, 300, true);
  const uploadIds = body.uploadIds === undefined ? [] : body.uploadIds;
  if (!Array.isArray(uploadIds)) throw httpError(400, 'BAD_UPLOADS', 'uploadIds 格式无效');
  if (!uploadIds.length && !note) throw httpError(400, 'EMPTY_SUBMISSION', '请至少上传一个文件或填写备注');
  const records = uploadIds.length ? ctx.uploads.ready(uploadIds, identity.ownerId) : [];
  for (const rec of records) if (rec.taskId && rec.taskId !== taskId) throw httpError(400, 'UPLOAD_TASK_MISMATCH', '上传文件与当前任务不匹配');
  const subId = existing ? existing.id : uid('s', 8);
  const oldStorageId = existing ? existing.storageId : null;
  let prepared = null;
  let newStorageId = oldStorageId || subId;
  if (records.length) {
    newStorageId = uid('u', 12);
    prepared = ctx.uploads.prepareCommit(records, newStorageId);
  }
  const now = Date.now();
  let result;
  try {
    result = store.transaction((draft) => {
      const freshTask = draft.tasks.find((item) => item.id === taskId);
      if (!freshTask || freshTask.archived) throw httpError(409, 'TASK_CLOSED', '这个收集任务已结束');
      if (isExpired(freshTask, now)) throw httpError(409, 'DEADLINE_PASSED', '已过截止时间，无法提交');
      const current = draft.submissions.find((sub) => sub.id === subId && sub.ownerId === identity.ownerId);
      if (current && freshTask.allowResubmit === false) throw httpError(409, 'RESUBMIT_NOT_ALLOWED', '这项任务不允许重复提交');
      const storedFiles = prepared ? prepared.files : [];
      if (current) {
        current.name = identity.name;
        current.identityMode = identity.mode;
        current.storageId = newStorageId;
        current.note = note;
        current.noteLabel = freshTask.noteLabel || '';
        current.noteValue = note;
        current.files = storedFiles;
        current.updatedAt = now;
        current.resubmits = (current.resubmits || 0) + 1;
      } else {
        draft.submissions.push({
          id: subId, taskId, ownerId: identity.ownerId, identityMode: identity.mode, storageId: newStorageId,
          name: identity.name, note, noteLabel: freshTask.noteLabel || '', noteValue: note,
          files: storedFiles, createdAt: now, updatedAt: now, resubmits: 0
        });
      }
      return { updated: Boolean(current) };
    });
  } catch (error) {
    if (prepared) {
      try { ctx.uploads.rollbackCommit(prepared); } catch (rollbackError) { console.error('[class-collect] upload rollback failed:', rollbackError); }
    }
    throw error;
  }
  if (prepared) ctx.uploads.finalizeCommit(prepared);
  if (oldStorageId && (!prepared || oldStorageId !== newStorageId)) removeStorageDir(store, oldStorageId);
  sendJSON(res, 200, { ok: true, updated: result.updated, id: subId });
}

async function unsend(ctx, req, res) {
  enforceRate(ctx, 'stateChange', req);
  const identity = requireIdentity(ctx, req);
  const body = await readJson(req, ctx.cfg);
  const id = String(body.id || '');
  const db = ctx.store.db;
  const existing = db.submissions.find((sub) => sub.id === id && sub.ownerId === identity.ownerId);
  if (!existing) throw httpError(404, 'SUBMISSION_NOT_FOUND', '没找到你的提交记录');
  const task = db.tasks.find((item) => item.id === existing.taskId);
  if (!task || task.archived) throw httpError(409, 'TASK_CLOSED', '这个收集任务已结束，不能撤回');
  if (isExpired(task, Date.now())) throw httpError(409, 'DEADLINE_PASSED', '已过截止时间，无法撤回提交');
  if (task.allowResubmit === false) throw httpError(409, 'UNSEND_NOT_ALLOWED', '这项任务仅允许提交一次，提交后不能撤回');
  const storageId = existing.storageId;
  const now = Date.now();
  ctx.store.transaction((draft) => {
    const freshTask = draft.tasks.find((item) => item.id === existing.taskId);
    if (!freshTask || freshTask.archived) throw httpError(409, 'TASK_CLOSED', '这个收集任务已结束，不能撤回');
    if (isExpired(freshTask, now)) throw httpError(409, 'DEADLINE_PASSED', '已过截止时间，无法撤回提交');
    if (freshTask.allowResubmit === false) throw httpError(409, 'UNSEND_NOT_ALLOWED', '这项任务仅允许提交一次，提交后不能撤回');
    const index = draft.submissions.findIndex((sub) => sub.id === id && sub.ownerId === identity.ownerId);
    if (index < 0) throw httpError(404, 'SUBMISSION_NOT_FOUND', '没找到你的提交记录');
    draft.submissions.splice(index, 1);
  });
  removeStorageDir(ctx.store, storageId);
  sendJSON(res, 200, { ok: true });
}

module.exports = {
  publicTask, mySubmission, publicInfo, context, codeLogin, classVerify, joinClass, openRoster, openSelect, leave,
  mySubmissions, createUpload, uploadContent, deleteUpload, submit, unsend
};
