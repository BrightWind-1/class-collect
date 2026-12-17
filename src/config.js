'use strict';

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function envInt(name, fallback, min, max) {
  if (process.env[name] === undefined || process.env[name] === '') return fallback;
  const value = Number(process.env[name]);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + ' must be an integer between ' + min + ' and ' + max);
  }
  return value;
}

const MB = 1024 * 1024;

const DEFAULT_RATE_LIMITS = {
  adminLogin: { limit: 20, windowMs: 15 * 60 * 1000 },
  adminSetup: { limit: 10, windowMs: 60 * 60 * 1000 },
  codeLogin: { limit: 25, windowMs: 5 * 60 * 1000 },
  classVerify: { limit: 40, windowMs: 5 * 60 * 1000 },
  classJoin: { limit: 30, windowMs: 5 * 60 * 1000 },
  nameSelect: { limit: 40, windowMs: 5 * 60 * 1000 },
  uploadCreate: { limit: 120, windowMs: 5 * 60 * 1000 },
  submit: { limit: 60, windowMs: 5 * 60 * 1000 },
  stateChange: { limit: 60, windowMs: 5 * 60 * 1000 },
  restore: { limit: 8, windowMs: 15 * 60 * 1000 }
};

function loadConfig(overrides) {
  const rawPort = process.env.PORT === undefined || process.env.PORT === '' ? 3000 : Number(process.env.PORT);
  if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535');
  }
  const defaults = {
    root: ROOT,
    publicDir: path.join(ROOT, 'public'),
    dataDir: path.resolve(process.env.CC_DATA_DIR || path.join(ROOT, 'data')),
    host: process.env.HOST || '0.0.0.0',
    port: rawPort,
    secureCookies: process.env.CC_SECURE_COOKIES === '1',
    trustProxy: process.env.CC_TRUST_PROXY === '1',
    maxFiles: envInt('CC_MAX_FILES', 12, 1, 100),
    maxFileBytes: envInt('CC_MAX_FILE_MB', 20, 1, 2048) * MB,
    maxSubmissionBytes: envInt('CC_MAX_SUBMISSION_MB', 100, 1, 8192) * MB,
    maxJsonBytes: 256 * 1024,
    maxRestoreBytes: envInt('CC_MAX_RESTORE_MB', 2048, 1, 16384) * MB,
    stagingTtlMs: 60 * 60 * 1000,
    adminSessionTtlMs: 12 * 60 * 60 * 1000,
    codeSessionTtlMs: 30 * 24 * 60 * 60 * 1000,
    lastingSessionTtlMs: 180 * 24 * 60 * 60 * 1000,
    maxPendingUploads: 24,
    rateLimits: DEFAULT_RATE_LIMITS
  };
  const merged = Object.assign({}, defaults, overrides || {});
  merged.rateLimits = Object.assign({}, DEFAULT_RATE_LIMITS, (overrides && overrides.rateLimits) || {});
  merged.dataDir = path.resolve(merged.dataDir);
  merged.publicDir = path.resolve(merged.publicDir);
  return merged;
}

module.exports = { loadConfig, DEFAULT_RATE_LIMITS };
