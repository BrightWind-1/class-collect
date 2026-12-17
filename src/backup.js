'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { httpError } = require('./errors');
const { uid, sha256Hex, isSafeStoredName, isSafeStorageId } = require('./util');
const { ZipError, writeZip, inspectZip, extractZip } = require('./zip');
const { validateV2Db } = require('./store');

async function createBackup(ctx) {
  const store = ctx.store;
  const dbBytes = fs.readFileSync(store.dbFile);
  const snapshotId = uid('b', 12);
  const snapshotDir = path.join(store.tmpDir, snapshotId);
  const zipPath = path.join(store.tmpDir, snapshotId + '.zip');
  const uploadRoot = path.resolve(store.uploadDir) + path.sep;
  const manifest = {
    format: 'class-collect-backup',
    version: 2,
    createdAt: new Date().toISOString(),
    dbSha256: sha256Hex(dbBytes),
    files: []
  };
  const entries = [];
  const seen = new Set();
  try {
    for (const sub of store.db.submissions) {
      for (const file of sub.files) {
        if (!isSafeStorageId(sub.storageId) || !isSafeStoredName(file.stored)) {
          throw httpError(500, 'BACKUP_SOURCE_INVALID', '备份失败：数据库中有不安全的文件引用');
        }
        const archiveName = 'uploads/' + sub.storageId + '/' + file.stored;
        if (seen.has(archiveName)) continue;
        const source = path.resolve(store.uploadDir, sub.storageId, file.stored);
        if (!source.startsWith(uploadRoot)) throw httpError(500, 'BACKUP_SOURCE_INVALID', '备份失败：文件路径无效');
        let stat;
        try { stat = fs.statSync(source); }
        catch (error) { throw httpError(500, 'BACKUP_SOURCE_INVALID', '备份失败：原始文件缺失（' + sub.name + ' / ' + file.name + '）'); }
        if (!stat.isFile() || stat.size !== file.size) {
          throw httpError(500, 'BACKUP_SOURCE_INVALID', '备份失败：原始文件大小与数据库不一致（' + sub.name + ' / ' + file.name + '）');
        }
        seen.add(archiveName);
        manifest.files.push({ path: archiveName, size: file.size });
        entries.push({ name: archiveName, filePath: source });
      }
    }
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
    entries.unshift({ name: 'manifest.json', data: manifestBytes }, { name: 'db.json', data: dbBytes });
    let result;
    try { result = await writeZip(zipPath, entries); }
    catch (error) {
      if (error instanceof ZipError) throw httpError(500, 'BACKUP_FAILED', '备份生成失败：' + error.message);
      throw error;
    }
    return { zipPath, size: result.size, entries: result.entries, createdAt: manifest.createdAt };
  } catch (error) {
    try { fs.rmSync(snapshotDir, { recursive: true, force: true }); } catch (cleanupError) { /* ignore */ }
    try { fs.rmSync(zipPath, { force: true }); } catch (cleanupError) { /* ignore */ }
    throw error;
  }
}

function cleanupBackup(result) {
  if (!result || !result.zipPath) return;
  try { fs.rmSync(result.zipPath, { force: true }); } catch (error) { /* ignore */ }
}

async function restoreBackup(ctx, zipPath) {
  const store = ctx.store;
  const cfg = ctx.cfg;
  let archive;
  try { archive = inspectZip(zipPath, { maxEntries: 50000 }); }
  catch (error) {
    if (error instanceof ZipError) throw httpError(400, 'BAD_BACKUP', '备份文件无效：' + error.message);
    throw error;
  }
  const byName = new Map();
  let total = 0;
  for (const entry of archive.entries) {
    const isManifest = entry.name === 'manifest.json';
    const isDb = entry.name === 'db.json';
    const uploadMatch = /^uploads\/([A-Za-z0-9_-]{3,80})\/([^/]+)$/.exec(entry.name);
    if (isManifest) {
      if (entry.size > 32 * 1024 * 1024) throw httpError(400, 'BAD_BACKUP', '备份清单过大');
    } else if (isDb) {
      if (entry.size > 512 * 1024 * 1024) throw httpError(400, 'BAD_BACKUP', '备份数据库过大');
    } else if (uploadMatch) {
      if (!isSafeStoredName(uploadMatch[2])) throw httpError(400, 'BAD_BACKUP', '备份包含不安全的文件名');
    } else {
      throw httpError(400, 'BAD_BACKUP', '备份包含未预期的条目：' + entry.name);
    }
    total += entry.size;
    if (total > cfg.maxRestoreBytes) throw httpError(413, 'BACKUP_TOO_LARGE', '备份解压后超过大小限制');
    byName.set(entry.name, entry);
  }
  if (!byName.has('manifest.json') || !byName.has('db.json')) throw httpError(400, 'BAD_BACKUP', '备份缺少 manifest.json 或 db.json');

  const workDir = path.join(store.tmpDir, uid('restore', 12));
  let rollbackPath = null;
  try {
    try { extractZip(zipPath, workDir, archive.entries, { maxTotalBytes: cfg.maxRestoreBytes }); }
    catch (error) {
      if (error instanceof ZipError) throw httpError(400, 'BAD_BACKUP', '备份归档损坏：' + error.message);
      throw error;
    }
    let manifest;
    let rawDb;
    try { manifest = JSON.parse(fs.readFileSync(path.join(workDir, 'manifest.json'), 'utf8')); }
    catch (error) { throw httpError(400, 'BAD_BACKUP', '备份清单不是有效 JSON'); }
    if (!manifest || manifest.format !== 'class-collect-backup' || manifest.version !== 2 || typeof manifest.dbSha256 !== 'string') {
      throw httpError(400, 'BAD_BACKUP', '备份清单格式或版本不受支持');
    }
    const dbBytes = fs.readFileSync(path.join(workDir, 'db.json'));
    if (sha256Hex(dbBytes) !== manifest.dbSha256) throw httpError(400, 'BAD_BACKUP', '数据库校验和失败，备份可能已损坏或被修改');
    try { rawDb = JSON.parse(dbBytes.toString('utf8')); }
    catch (error) { throw httpError(400, 'BAD_BACKUP', '备份中的数据库不是有效 JSON'); }
    try { validateV2Db(rawDb); }
    catch (error) { throw httpError(400, 'BAD_BACKUP', error.message); }

    const referenced = new Set();
    for (const sub of rawDb.submissions) {
      for (const file of sub.files) {
        const rel = 'uploads/' + sub.storageId + '/' + file.stored;
        const entry = byName.get(rel);
        if (!entry) throw httpError(400, 'BAD_BACKUP', '备份缺少已提交的文件：' + sub.name + ' / ' + file.name);
        const extractedPath = path.join(workDir, ...rel.split('/'));
        const stat = fs.statSync(extractedPath);
        if (!stat.isFile() || stat.size !== file.size || entry.size !== file.size) {
          throw httpError(400, 'BAD_BACKUP', '备份文件大小与数据库不一致：' + rel);
        }
        referenced.add(rel);
      }
    }
    for (const name of byName.keys()) {
      if (name.startsWith('uploads/') && !referenced.has(name)) throw httpError(400, 'BAD_BACKUP', '备份包含未引用的上传文件：' + name);
    }
    if (!Array.isArray(manifest.files) || manifest.files.length !== referenced.size) throw httpError(400, 'BAD_BACKUP', '备份清单文件列表不完整');
    const listed = new Set();
    for (const item of manifest.files) {
      if (!item || typeof item.path !== 'string' || !referenced.has(item.path) || listed.has(item.path)) throw httpError(400, 'BAD_BACKUP', '备份清单文件列表无效');
      const entry = byName.get(item.path);
      if (!entry || entry.size !== item.size) throw httpError(400, 'BAD_BACKUP', '备份清单文件大小不一致');
      listed.add(item.path);
    }

    const extractedUploads = path.join(workDir, 'uploads');
    fs.mkdirSync(extractedUploads, { recursive: true });
    rollbackPath = path.join(store.dataDir, '.uploads-rollback-' + uid('bak', 12));
    let movedOld = false;
    let movedNew = false;
    let committed = false;
    try {
      if (fs.existsSync(store.uploadDir)) { fs.renameSync(store.uploadDir, rollbackPath); movedOld = true; }
      fs.renameSync(extractedUploads, store.uploadDir);
      movedNew = true;
      store.replaceDb(rawDb);
      committed = true;
    } catch (error) {
      if (!committed) {
        try {
          if (movedNew && fs.existsSync(store.uploadDir)) fs.renameSync(store.uploadDir, extractedUploads);
          if (movedOld && fs.existsSync(rollbackPath)) fs.renameSync(rollbackPath, store.uploadDir);
        } catch (rollbackError) {
          console.error('[class-collect] restore rollback failed:', rollbackError);
        }
      }
      throw error;
    }
    if (movedOld) {
      try { fs.rmSync(rollbackPath, { recursive: true, force: true }); } catch (error) { /* leftover old uploads can be cleaned later */ }
    }
    return {
      restoredAt: new Date().toISOString(),
      students: rawDb.roster.length,
      tasks: rawDb.tasks.length,
      submissions: rawDb.submissions.length,
      files: referenced.size
    };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (error) { /* ignore */ }
  }
}

module.exports = { createBackup, cleanupBackup, restoreBackup };
