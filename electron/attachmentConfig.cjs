'use strict';

/**
 * Pure Node.js persistence and validation for Folio's user-configured attachment/image directory.
 * Enforces strict path boundaries (rejecting NUL bytes, UNC, relative paths, non-directories,
 * dangling symlinks, symlinks escaping to broad/UNC targets, and broad system directories)
 * before authorizing any media root or writing files.
 */

const fs = require('fs');
const path = require('path');
const { isUncPath } = require('./mediaTypes.cjs');

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'EEXIST']);

/**
 * Validates a candidate local attachment directory path.
 * Returns `{ ok: true, dirPath }` on success or `{ ok: false, reason }` on rejection.
 */
function validateAttachmentDir(
  rawDir,
  {
    isBroadSystemDir = () => false,
    existsSync = fs.existsSync,
    lstatSync = fs.lstatSync,
    statSync = fs.statSync,
    realpathSync = fs.realpathSync,
  } = {}
) {
  if (typeof rawDir !== 'string' || !rawDir.trim()) {
    return { ok: false, reason: 'empty' };
  }
  const trimmed = rawDir.trim();
  if (trimmed.includes('\0')) {
    return { ok: false, reason: 'invalid-char' };
  }
  if (isUncPath(trimmed)) {
    return { ok: false, reason: 'unc' };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, reason: 'not-absolute' };
  }
  const resolved = path.resolve(trimmed);
  if (isUncPath(resolved)) {
    return { ok: false, reason: 'unc' };
  }
  if (isBroadSystemDir(resolved)) {
    return { ok: false, reason: 'broad-system-dir' };
  }

  // Check lstat first so dangling symlinks (where existsSync returns false) cannot bypass checks
  let lstat = null;
  try {
    lstat = lstatSync(resolved);
  } catch (err) {
    if (err && err.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      return { ok: false, reason: 'inaccessible' };
    }
  }

  if (lstat && lstat.isSymbolicLink() && !existsSync(resolved)) {
    return { ok: false, reason: 'dangling-symlink' };
  }

  if (existsSync(resolved)) {
    let stat;
    try {
      stat = statSync(resolved);
    } catch {
      return { ok: false, reason: 'inaccessible' };
    }
    if (!stat.isDirectory()) {
      return { ok: false, reason: 'not-directory' };
    }
    try {
      const real = realpathSync(resolved);
      if (!real || isUncPath(real)) {
        return { ok: false, reason: 'unc' };
      }
      if (isBroadSystemDir(real)) {
        return { ok: false, reason: 'broad-system-dir' };
      }
    } catch {
      return { ok: false, reason: 'inaccessible' };
    }
    return { ok: true, dirPath: resolved };
  }

  // Path does not exist yet: walk up to the nearest existing ancestor and verify it is a
  // real local directory (never a symlink escaping to a UNC network target).
  let cursor = path.dirname(resolved);
  for (let depth = 0; depth < 64; depth++) {
    if (existsSync(cursor)) {
      try {
        const ancestorStat = statSync(cursor);
        if (!ancestorStat.isDirectory()) {
          return { ok: false, reason: 'not-directory' };
        }
        const ancestorReal = realpathSync(cursor);
        if (!ancestorReal || isUncPath(ancestorReal)) {
          return { ok: false, reason: 'unc' };
        }
      } catch {
        return { ok: false, reason: 'inaccessible' };
      }
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return { ok: true, dirPath: resolved };
}

/**
 * Loads and re-validates the persisted attachment directory from disk.
 * Returns null if unset, missing, corrupted, or rejected by security checks.
 */
function loadAttachmentDirSync(configPath, validateOpts = {}) {
  try {
    if (typeof configPath !== 'string' || !configPath.trim() || !fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.attachmentDir !== 'string') {
      return null;
    }
    const checked = validateAttachmentDir(parsed.attachmentDir, validateOpts);
    return checked.ok ? checked.dirPath : null;
  } catch {
    return null;
  }
}

/**
 * Validates and atomically persists the configured attachment directory (sync temp-file + rename
 * with bounded Windows transient lock retries).
 */
function saveAttachmentDirSync(configPath, rawDir, validateOpts = {}) {
  if (typeof configPath !== 'string' || !configPath.trim()) {
    return { ok: false, reason: 'write-failed', error: 'Invalid attachment config path' };
  }
  const checked = validateAttachmentDir(rawDir, validateOpts);
  if (!checked.ok) {
    return checked;
  }

  const renameFn = typeof validateOpts.renameSync === 'function' ? validateOpts.renameSync : fs.renameSync;
  const dir = path.dirname(configPath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(configPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );

  try {
    fs.mkdirSync(dir, { recursive: true });
    const payload = JSON.stringify({ version: 1, attachmentDir: checked.dirPath }, null, 2);
    fs.writeFileSync(tmpPath, payload, 'utf8');

    let renamed = false;
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        renameFn(tmpPath, configPath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        if (!err || !RETRYABLE_RENAME_CODES.has(err.code) || attempt === 4) {
          break;
        }
      }
    }

    if (!renamed) {
      // Fallback on persistent Windows lock: direct overwrite if target was locked during atomic swap
      if (lastErr && RETRYABLE_RENAME_CODES.has(lastErr.code)) {
        fs.writeFileSync(configPath, payload, 'utf8');
        if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
      } else {
        throw lastErr;
      }
    }
    return { ok: true, dirPath: checked.dirPath };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup errors
    }
    return { ok: false, reason: 'write-failed', error: (err && err.message) || 'Failed to save config' };
  }
}

/**
 * Clears the persisted attachment directory configuration.
 */
function clearAttachmentDirSync(configPath) {
  try {
    if (typeof configPath === 'string' && configPath.trim() && fs.existsSync(configPath)) {
      fs.rmSync(configPath, { force: true });
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Failed to clear config' };
  }
}

module.exports = {
  validateAttachmentDir,
  loadAttachmentDirSync,
  saveAttachmentDirSync,
  clearAttachmentDirSync,
};
