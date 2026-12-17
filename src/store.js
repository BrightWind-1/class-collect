'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { uid, normalizeName, isSafeStoredName } = require('./util');

const ID_RE = /^(?:st|t|s|ses|u)_[a-f0-9]{12,32}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const PASSWORD_RE = /^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/;
const MODES = new Set(['code', 'class', 'open']);

function invalid(message) {
  return new Error('数据库校验失败：' + message);
}

function ensure(condition, message) {
  if (!condition) throw invalid(message);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function validIsoOrEmpty(value) {
  if (value === '') return true;
  if (typeof value !== 'string') return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function createDefaultDb(now) {
  return {
    version: 2,
    settings: {
      className: '我的班级',
      identityMode: 'open',
      allowOutside: true,
      adminPasswordHash: null,
      adminPasswordUpdatedAt: null,
      joinCodeHash: null,
      createdAt: now
    },
    roster: [],
    tasks: [],
    submissions: [],
    sessions: []
  };
}

function migrateLegacy(raw) {
  const now = Date.now();
  const oldSettings = isPlainObject(raw.settings) ? raw.settings : {};
  const settings = {
    className: String(oldSettings.className || '我的班级').trim().slice(0, 40) || '我的班级',
    identityMode: 'open',
    allowOutside: oldSettings.allowOutside !== false,
    adminPasswordHash: null,
    adminPasswordUpdatedAt: null,
    joinCodeHash: null,
    createdAt: now
  };
  const roster = [];
  const seenRoster = new Set();
  if (Array.isArray(raw.roster)) {
    for (const entry of raw.roster) {
      const name = normalizeName(entry);
      if (!name || seenRoster.has(name.toLowerCase())) continue;
      seenRoster.add(name.toLowerCase());
      roster.push({ id: uid('st'), name, codeHash: null, createdAt: now });
      if (roster.length >= 1000) break;
    }
  }
  const tasks = [];
  if (Array.isArray(raw.tasks)) {
    for (const input of raw.tasks) {
      if (!isPlainObject(input)) continue;
      const deadline = input.deadline ? require('./util').parseDeadline(input.deadline) : '';
      tasks.push({
        id: typeof input.id === 'string' && ID_RE.test(input.id) && input.id.startsWith('t_') ? input.id : uid('t'),
        title: String(input.title || '未命名收集').trim().slice(0, 80) || '未命名收集',
        desc: String(input.desc || '').trim().slice(0, 500),
        deadline: deadline || '',
        allowResubmit: input.allowResubmit !== false,
        noteLabel: String(input.noteLabel || '').trim().slice(0, 20),
        archived: Boolean(input.archived),
        createdAt: finiteNumber(input.createdAt) ? input.createdAt : now,
        updatedAt: finiteNumber(input.updatedAt) ? input.updatedAt : (finiteNumber(input.createdAt) ? input.createdAt : now)
      });
    }
  }
  const taskIds = new Set(tasks.map((t) => t.id));
  const submissions = [];
  if (Array.isArray(raw.submissions)) {
    for (const input of raw.submissions) {
      if (!isPlainObject(input) || !taskIds.has(input.taskId)) continue;
      const id = typeof input.id === 'string' && ID_RE.test(input.id) && input.id.startsWith('s_') ? input.id : uid('s');
      const files = [];
      if (Array.isArray(input.files)) {
        for (const file of input.files) {
          if (!isPlainObject(file) || typeof file.stored !== 'string') continue;
          if (file.stored.includes('/') || file.stored.includes('\\') || file.stored === '..' || file.stored === '.') continue;
          files.push({
            name: String(file.name || 'file').slice(0, 200),
            size: Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : 0,
            mime: String(file.mime || 'application/octet-stream').slice(0, 200),
            stored: file.stored
          });
          if (files.length >= 1000) break;
        }
      }
      const createdAt = finiteNumber(input.createdAt) ? input.createdAt : now;
      submissions.push({
        id,
        taskId: input.taskId,
        ownerId: null,
        identityMode: 'legacy',
        storageId: id,
        name: String(input.name || '未署名').trim().slice(0, 100) || '未署名',
        note: String(input.note || '').trim().slice(0, 300),
        noteLabel: '',
        noteValue: '',
        files,
        createdAt,
        updatedAt: finiteNumber(input.updatedAt) ? input.updatedAt : createdAt,
        resubmits: Number.isSafeInteger(input.resubmits) && input.resubmits >= 0 ? input.resubmits : 0
      });
    }
  }
  return { version: 2, settings, roster, tasks, submissions, sessions: [] };
}

function validateV2Db(raw) {
  ensure(isPlainObject(raw), '根节点必须是对象');
  ensure(raw.version === 2, '仅支持 version=2 的数据库');
  ensure(isPlainObject(raw.settings), 'settings 缺失');
  const s = raw.settings;
  ensure(typeof s.className === 'string' && s.className.trim().length > 0 && s.className.length <= 80, '班级名称无效');
  ensure(MODES.has(s.identityMode), 'identityMode 无效');
  ensure(typeof s.allowOutside === 'boolean', 'allowOutside 无效');
  ensure(s.adminPasswordHash === null || (typeof s.adminPasswordHash === 'string' && PASSWORD_RE.test(s.adminPasswordHash)), '管理员口令哈希无效');
  ensure(s.adminPasswordUpdatedAt === null || finiteNumber(s.adminPasswordUpdatedAt), '口令更新时间无效');
  ensure(s.joinCodeHash === null || (typeof s.joinCodeHash === 'string' && HASH_RE.test(s.joinCodeHash)), '班级码哈希无效');
  ensure(finiteNumber(s.createdAt), 'settings.createdAt 无效');

  ensure(Array.isArray(raw.roster) && raw.roster.length <= 10000, 'roster 无效');
  const studentIds = new Set();
  const studentNames = new Set();
  const codeHashes = new Set();
  for (const st of raw.roster) {
    ensure(isPlainObject(st), 'roster 条目无效');
    ensure(typeof st.id === 'string' && /^st_[a-f0-9]{12,32}$/.test(st.id) && !studentIds.has(st.id), '学生 id 无效或重复');
    ensure(typeof st.name === 'string' && st.name.trim().length > 0 && st.name.length <= 100, '学生姓名无效');
    ensure(st.codeHash === null || (typeof st.codeHash === 'string' && HASH_RE.test(st.codeHash)), '学生码哈希无效');
    if (st.codeHash !== null) ensure(!codeHashes.has(st.codeHash), '学生码哈希重复');
    ensure(finiteNumber(st.createdAt), '学生 createdAt 无效');
    studentIds.add(st.id);
    studentNames.add(st.name.toLowerCase());
    if (st.codeHash !== null) codeHashes.add(st.codeHash);
  }
  ensure(studentNames.size === raw.roster.length, '学生姓名重复');

  ensure(Array.isArray(raw.tasks) && raw.tasks.length <= 100000, 'tasks 无效');
  const taskIds = new Set();
  for (const t of raw.tasks) {
    ensure(isPlainObject(t), 'task 条目无效');
    ensure(typeof t.id === 'string' && /^t_[a-f0-9]{12,32}$/.test(t.id) && !taskIds.has(t.id), '任务 id 无效或重复');
    ensure(typeof t.title === 'string' && t.title.trim().length > 0 && t.title.length <= 80, '任务标题无效');
    ensure(typeof t.desc === 'string' && t.desc.length <= 500, '任务说明无效');
    ensure(validIsoOrEmpty(t.deadline), '任务截止时间无效');
    ensure(typeof t.allowResubmit === 'boolean' && typeof t.archived === 'boolean', '任务开关无效');
    ensure(typeof t.noteLabel === 'string' && t.noteLabel.length <= 20, '备注标签无效');
    ensure(finiteNumber(t.createdAt) && finiteNumber(t.updatedAt), '任务时间戳无效');
    taskIds.add(t.id);
  }

  ensure(Array.isArray(raw.submissions) && raw.submissions.length <= 500000, 'submissions 无效');
  const submissionIds = new Set();
  for (const sub of raw.submissions) {
    ensure(isPlainObject(sub), 'submission 条目无效');
    ensure(typeof sub.id === 'string' && /^s_[a-f0-9]{12,32}$/.test(sub.id) && !submissionIds.has(sub.id), '提交 id 无效或重复');
    ensure(typeof sub.storageId === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(sub.storageId), 'storageId 无效');
    ensure(taskIds.has(sub.taskId), '提交引用了不存在的任务');
    ensure(sub.ownerId === null || (typeof sub.ownerId === 'string' && ID_RE.test(sub.ownerId)), 'ownerId 无效');
    ensure(['code', 'class', 'open', 'legacy'].includes(sub.identityMode), '提交身份模式无效');
    ensure(typeof sub.name === 'string' && sub.name.trim().length > 0 && sub.name.length <= 100, '提交姓名无效');
    ensure(typeof sub.note === 'string' && sub.note.length <= 300, '提交备注无效');
    ensure(typeof sub.noteLabel === 'string' && sub.noteLabel.length <= 20, '提交备注标签无效');
    ensure(typeof sub.noteValue === 'string' && sub.noteValue.length <= 300, '提交备注值无效');
    ensure(Array.isArray(sub.files) && sub.files.length <= 1000, '提交文件列表无效');
    ensure(Number.isSafeInteger(sub.resubmits) && sub.resubmits >= 0, '重交次数无效');
    ensure(finiteNumber(sub.createdAt) && finiteNumber(sub.updatedAt), '提交时间戳无效');
    const storedNames = new Set();
    for (const f of sub.files) {
      ensure(isPlainObject(f), '文件条目无效');
      ensure(typeof f.name === 'string' && f.name.length > 0 && f.name.length <= 200, '文件名无效');
      ensure(Number.isSafeInteger(f.size) && f.size > 0, '文件大小无效');
      ensure(typeof f.mime === 'string' && f.mime.length > 0 && f.mime.length <= 200, '文件 MIME 无效');
      ensure(isSafeStoredName(f.stored) && !storedNames.has(f.stored), '存储文件名无效');
      storedNames.add(f.stored);
    }
    submissionIds.add(sub.id);
  }

  ensure(Array.isArray(raw.sessions) && raw.sessions.length <= 1000000, 'sessions 无效');
  const sessionIds = new Set();
  const sessionHashes = new Set();
  for (const ses of raw.sessions) {
    ensure(isPlainObject(ses), 'session 条目无效');
    ensure(typeof ses.id === 'string' && ID_RE.test(ses.id) && ses.id.startsWith('ses_') && !sessionIds.has(ses.id), 'session id 无效或重复');
    ensure(typeof ses.tokenHash === 'string' && HASH_RE.test(ses.tokenHash) && !sessionHashes.has(ses.tokenHash), 'session tokenHash 无效或重复');
    ensure(MODES.has(ses.mode), 'session mode 无效');
    ensure(finiteNumber(ses.createdAt), 'session createdAt 无效');
    ensure(ses.expiresAt === null || finiteNumber(ses.expiresAt), 'session expiresAt 无效');
    if (ses.mode === 'open') {
      ensure(ses.studentId === null || ses.studentId === undefined, 'open session 不应有 studentId');
      ensure(typeof ses.name === 'string' && ses.name.trim().length > 0 && ses.name.length <= 100, 'open session 姓名无效');
    } else {
      ensure(typeof ses.studentId === 'string' && studentIds.has(ses.studentId), 'session 引用了不存在的学生');
      ensure(typeof ses.name === 'string' && ses.name.length <= 100, 'session 姓名无效');
    }
    sessionIds.add(ses.id);
    sessionHashes.add(ses.tokenHash);
  }
  return raw;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

class JsonStore {
  constructor(cfg) {
    this.cfg = cfg;
    this.dataDir = cfg.dataDir;
    this.dbFile = path.join(this.dataDir, 'db.json');
    this.uploadDir = path.join(this.dataDir, 'uploads');
    this.tmpDir = path.join(this.dataDir, 'tmp');
    this.db = null;
    this.revision = 0;
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.uploadDir, { recursive: true });
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
    if (fs.existsSync(this.dbFile)) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(this.dbFile, 'utf8'));
      } catch (error) {
        throw new Error('无法读取 db.json：' + error.message);
      }
      if (!isPlainObject(parsed)) throw invalid('根节点必须是对象');
      if (parsed.version === undefined) {
        const legacyCopy = path.join(this.dataDir, 'db.v1.backup.json');
        if (!fs.existsSync(legacyCopy)) fs.copyFileSync(this.dbFile, legacyCopy);
        const migrated = migrateLegacy(parsed);
        validateV2Db(migrated);
        this._writeAtomic(migrated);
        this.db = migrated;
      } else {
        validateV2Db(parsed);
        this.db = parsed;
      }
    } else {
      this.db = createDefaultDb(Date.now());
      this._writeAtomic(this.db);
    }
    return this;
  }

  _writeAtomic(data) {
    const tmp = path.join(this.dataDir, '.db-' + process.pid + '-' + uid('tmp', 6) + '.json');
    const json = JSON.stringify(data, null, 2);
    let fd;
    try {
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeFileSync(fd, json, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          fs.renameSync(tmp, this.dbFile);
          break;
        } catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt === 5) throw error;
          sleepSync(25 * (attempt + 1));
        }
      }
    } catch (error) {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch (closeError) { /* ignore */ } }
      try { fs.unlinkSync(tmp); } catch (unlinkError) { /* ignore */ }
      throw error;
    }
  }

  transaction(mutator) {
    const draft = structuredClone(this.db);
    const result = mutator(draft);
    this._writeAtomic(draft);
    this.db = draft;
    this.revision += 1;
    return result;
  }

  replaceDb(newDb) {
    validateV2Db(newDb);
    const copy = structuredClone(newDb);
    this._writeAtomic(copy);
    this.db = copy;
    this.revision += 1;
    return copy;
  }
}

module.exports = { JsonStore, createDefaultDb, migrateLegacy, validateV2Db };
