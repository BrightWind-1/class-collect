'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { HttpError, httpError } = require('./errors');
const { uid, safeName, sanitizeText } = require('./util');

class UploadManager {
  constructor(cfg, store) {
    this.cfg = cfg;
    this.store = store;
    this.stageDir = path.join(store.tmpDir, 'uploads');
    this.records = new Map();
    fs.mkdirSync(this.stageDir, { recursive: true });
    this.timer = setInterval(() => this.gc(), 60 * 1000);
    if (this.timer.unref) this.timer.unref();
  }

  sanitizeMime(value) {
    const mime = String(value == null ? '' : value).trim().toLowerCase();
    return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime) && mime.length <= 120 ? mime : 'application/octet-stream';
  }

  create(input, ownerId) {
    this.gc();
    const size = input && input.size;
    if (!Number.isSafeInteger(size) || size <= 0) throw httpError(400, 'EMPTY_FILE', '文件不能为空');
    if (size > this.cfg.maxFileBytes) throw httpError(413, 'FILE_TOO_LARGE', '单个文件不能超过 ' + Math.floor(this.cfg.maxFileBytes / 1024 / 1024) + ' MB');
    let pending = 0;
    for (const rec of this.records.values()) if (rec.ownerId === ownerId) pending += 1;
    if (pending >= this.cfg.maxPendingUploads) throw httpError(429, 'TOO_MANY_PENDING_UPLOADS', '待上传文件过多，请先完成或取消当前上传');
    const name = safeName(input.name || 'file');
    const mime = this.sanitizeMime(input.mime);
    const id = uid('u', 12);
    const rec = {
      id, ownerId, mode: input.mode || '', taskId: String(input.taskId || ''), name, mime,
      size, received: 0, actualSize: 0, status: 'pending', writing: false,
      partPath: path.join(this.stageDir, id + '.part'), createdAt: Date.now(), completedAt: null
    };
    this.records.set(id, rec);
    return { id, name, mime, size, status: rec.status };
  }

  owned(id, ownerId) {
    const rec = this.records.get(String(id || ''));
    if (!rec || rec.ownerId !== ownerId) throw httpError(404, 'UPLOAD_NOT_FOUND', '上传任务不存在或已失效');
    return rec;
  }

  async receive(req, id, ownerId) {
    const rec = this.owned(id, ownerId);
    if (rec.status !== 'pending') throw httpError(409, 'UPLOAD_ALREADY_COMPLETE', '这个上传已经完成');
    if (rec.writing) throw httpError(409, 'UPLOAD_IN_PROGRESS', '这个上传正在进行中');
    const header = req.headers['content-length'];
    if (header !== undefined) {
      if (!/^\d+$/.test(String(header))) throw httpError(400, 'BAD_CONTENT_LENGTH', 'Content-Length 无效');
      const declared = Number(header);
      if (declared > rec.size || declared > this.cfg.maxFileBytes) throw httpError(413, 'FILE_TOO_LARGE', '文件大小超过声明值或上限');
    }
    rec.writing = true;
    let received = 0;
    const out = fs.createWriteStream(rec.partPath, { flags: 'wx', mode: 0o600 });
    const maxFileBytes = this.cfg.maxFileBytes;
    const limit = new Transform({
      transform(chunk, encoding, callback) {
        received += chunk.length;
        if (received > rec.size || received > maxFileBytes) {
          callback(new HttpError(413, 'FILE_TOO_LARGE', '文件大小超过声明值或上限'));
          return;
        }
        callback(null, chunk);
      }
    });
    try {
      await pipeline(req, limit, out);
      if (received !== rec.size) throw httpError(400, 'SIZE_MISMATCH', '上传字节数与声明的文件大小不一致');
      rec.received = received;
      rec.actualSize = received;
      rec.status = 'ready';
      rec.completedAt = Date.now();
      return rec;
    } catch (error) {
      if (error && (error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_PREMATURE_CLOSE')) {
        throw httpError(400, 'UPLOAD_ABORTED', '上传中断，请重试');
      }
      throw error;
    } finally {
      if (rec.status !== 'ready') {
        try { fs.unlinkSync(rec.partPath); } catch (error) { /* ignore */ }
        rec.received = 0;
      }
      rec.writing = false;
    }
  }

  ready(ids, ownerId) {
    if (!Array.isArray(ids) || ids.length === 0) throw httpError(400, 'NO_FILES', '请至少上传一个文件');
    if (ids.length > this.cfg.maxFiles) throw httpError(413, 'TOO_MANY_FILES', '一次最多提交 ' + this.cfg.maxFiles + ' 个文件');
    if (new Set(ids).size !== ids.length) throw httpError(400, 'BAD_UPLOADS', '上传文件列表包含重复项');
    const records = ids.map((id) => this.owned(id, ownerId));
    let total = 0;
    for (const rec of records) {
      if (rec.status !== 'ready') throw httpError(409, 'UPLOAD_INCOMPLETE', '还有文件没有上传完成');
      total += rec.actualSize;
    }
    if (total > this.cfg.maxSubmissionBytes) throw httpError(413, 'SUBMISSION_TOO_LARGE', '本次提交文件总大小超过 ' + Math.floor(this.cfg.maxSubmissionBytes / 1024 / 1024) + ' MB 上限');
    return records;
  }

  prepareCommit(records, storageId) {
    const newDir = path.join(this.store.uploadDir, storageId);
    fs.mkdirSync(newDir);
    const prepared = { storageId, newDir, ids: records.map((r) => r.id), files: [], moved: [] };
    try {
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec.status !== 'ready') throw httpError(409, 'UPLOAD_INCOMPLETE', '还有文件没有上传完成');
        const stored = String(i) + '.bin';
        const dest = path.join(newDir, stored);
        fs.renameSync(rec.partPath, dest);
        prepared.moved.push({ rec, dest });
        prepared.files.push({ name: rec.name, size: rec.actualSize, mime: rec.mime, stored });
      }
      return prepared;
    } catch (error) {
      this.rollbackCommit(prepared);
      throw error;
    }
  }

  finalizeCommit(prepared) {
    for (const id of prepared.ids) this.records.delete(id);
  }

  rollbackCommit(prepared) {
    let failed = null;
    for (let i = prepared.moved.length - 1; i >= 0; i--) {
      const item = prepared.moved[i];
      try { fs.renameSync(item.dest, item.rec.partPath); } catch (error) { failed = failed || error; }
    }
    if (!failed) {
      try { fs.rmSync(prepared.newDir, { recursive: true, force: true }); } catch (error) { failed = error; }
    }
    if (failed) throw failed;
  }

  discard(id, ownerId) {
    const rec = this.owned(id, ownerId);
    if (rec.writing) throw httpError(409, 'UPLOAD_IN_PROGRESS', '上传正在进行，暂时不能取消');
    try { fs.unlinkSync(rec.partPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    this.records.delete(rec.id);
  }

  gc(now) {
    const time = now || Date.now();
    for (const [id, rec] of this.records) {
      if (rec.writing) continue;
      if (time - rec.createdAt > this.cfg.stagingTtlMs) {
        try { fs.unlinkSync(rec.partPath); } catch (error) { /* ignore */ }
        this.records.delete(id);
      }
    }
  }

  clear() {
    this.records.clear();
    try { fs.rmSync(this.stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error) { /* best effort */ }
    try { fs.mkdirSync(this.stageDir, { recursive: true }); } catch (error) { /* next create reports */ }
  }

  close() {
    clearInterval(this.timer);
    this.clear();
  }
}

module.exports = { UploadManager };
