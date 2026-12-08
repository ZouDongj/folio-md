'use strict';

/**
 * Pure Node.js text decoding/encoding and crash-safe atomic file writer for Folio.
 * Preserves BOM/line-ending metadata, follows symlinks on save, preserves POSIX modes,
 * and retries transient Windows rename locks (EPERM/EBUSY/EACCES).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF16LE_DECODER = new TextDecoder('utf-16le', { fatal: false });
const UTF16BE_DECODER = new TextDecoder('utf-16be', { fatal: false });
let GB18030_FATAL_DECODER = null;
let GB18030_LOOSE_DECODER = null;
try {
  GB18030_FATAL_DECODER = new TextDecoder('gb18030', { fatal: true });
  GB18030_LOOSE_DECODER = new TextDecoder('gb18030', { fatal: false });
} catch {
  // Fallback if ICU lacks gb18030
}

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function finalizeDecodedText(rawText, encoding, hasBom) {
  const lineEnding = rawText.includes('\r\n') ? '\r\n' : '\n';
  const content = rawText.replace(/\r\n/g, '\n');
  return { content, encoding, lineEnding, hasBom };
}

/**
 * Decodes a raw file buffer with BOM detection (UTF-16 LE/BE, UTF-8), strict UTF-8 validation,
 * and GB18030/GBK fallback for legacy Chinese text files. Normalizes internal line endings to LF
 * while preserving original `lineEnding` and `hasBom` metadata for lossless save.
 */
function decodeFileBuffer(buf) {
  // Check UTF-16 LE BOM (FF FE) and UTF-16 BE BOM (FE FF)
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    let text = UTF16LE_DECODER.decode(buf.subarray(2));
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return finalizeDecodedText(text, 'utf-16le', true);
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let text = UTF16BE_DECODER.decode(buf.subarray(2));
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return finalizeDecodedText(text, 'utf-16be', true);
  }

  const hasUtf8Bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  try {
    let text = UTF8_FATAL_DECODER.decode(buf);
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1);
    }
    return finalizeDecodedText(text, 'utf-8', hasUtf8Bom);
  } catch {
    if (GB18030_FATAL_DECODER) {
      try {
        return finalizeDecodedText(GB18030_FATAL_DECODER.decode(buf), 'gb18030', false);
      } catch {
        // Fall through to loose decoder
      }
    }
    const fallback = GB18030_LOOSE_DECODER
      ? GB18030_LOOSE_DECODER.decode(buf)
      : buf.toString('utf-8');
    return finalizeDecodedText(fallback, 'unknown', false);
  }
}

function encodeUtf8Buffer(content, lineEnding = '\n', hasBom = false) {
  const normalized = String(content ?? '').replace(/\r\n/g, '\n');
  const withEol = lineEnding === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized;
  const bodyBuf = Buffer.from(withEol, 'utf-8');
  return hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bodyBuf]) : bodyBuf;
}

function hashBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function resolveAtomicWriteTarget(filePath) {
  let targetPath = filePath;
  let existingMode = null;

  try {
    const lstat = await fs.promises.lstat(filePath);
    if (lstat.isSymbolicLink()) {
      try {
        targetPath = await fs.promises.realpath(filePath);
      } catch {
        // Dangling symlink: resolve relative link target so we create the target instead of destroying the link
        const linkTarget = await fs.promises.readlink(filePath);
        targetPath = path.resolve(path.dirname(filePath), linkTarget);
      }
      try {
        const targetStat = await fs.promises.stat(targetPath);
        if (targetStat.isFile()) existingMode = targetStat.mode & 0o777;
      } catch {
        // Target does not exist yet
      }
    } else if (lstat.isFile()) {
      existingMode = lstat.mode & 0o777;
    }
  } catch {
    // New file — does not exist on disk yet
  }

  return { targetPath, existingMode };
}

/**
 * Atomic same-directory write (temp file -> fsync -> rename) so a mid-write crash or I/O error
 * can never truncate or corrupt an existing document on disk. Preserves symlinks and POSIX modes,
 * and retries transient Windows rename locks.
 */
async function atomicWriteFile(filePath, data, { maxRetries = 5, retryDelayMs = 40 } = {}) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf-8');
  const { targetPath, existingMode } = await resolveAtomicWriteTarget(filePath);
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(
    dir,
    `.${base}.folio-tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  );
  let handle = null;
  try {
    handle = await fs.promises.open(tmpPath, 'w');
    await handle.writeFile(buf);
    await handle.sync();
    await handle.close();
    handle = null;

    if (existingMode !== null && process.platform !== 'win32') {
      await fs.promises.chmod(tmpPath, existingMode).catch(() => {});
    }

    for (let attempt = 0; ; attempt++) {
      try {
        await fs.promises.rename(tmpPath, targetPath);
        break;
      } catch (err) {
        const code = err && typeof err.code === 'string' ? err.code : '';
        if (attempt < maxRetries && RETRYABLE_RENAME_CODES.has(code)) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }

    return buf;
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

module.exports = {
  decodeFileBuffer,
  encodeUtf8Buffer,
  hashBuffer,
  atomicWriteFile,
};
