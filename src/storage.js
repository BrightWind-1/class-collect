'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isSafeStorageId } = require('./util');

function removeStorageDir(store, storageId) {
  if (!isSafeStorageId(storageId)) return;
  const root = path.resolve(store.uploadDir) + path.sep;
  const target = path.resolve(store.uploadDir, storageId);
  if (!target.startsWith(root)) return;
  try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  catch (error) { console.error('[class-collect] failed to remove upload directory:', error.message); }
}

module.exports = { removeStorageDir };
