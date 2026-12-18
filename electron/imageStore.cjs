'use strict';

/**
 * Pure Node.js local image asset store for Folio.
 * Saves pasted clipboard bitmaps or dropped/picked local images into `<docDir>/assets/<docStem>/`
 * with collision-safe numbering, Unicode/Chinese path preservation, and strict size/type guards.
 */

const fs = require('fs');
const path = require('path');
const { IMAGE_UPLOAD_EXTENSIONS, MIME_TO_IMAGE_EXT, isUncPath } = require('./mediaTypes.cjs');

const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB

const ALLOWED_IMAGE_EXTS = IMAGE_UPLOAD_EXTENSIONS;
const MIME_TO_EXT = MIME_TO_IMAGE_EXT;

const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const GENERIC_CLIPBOARD_NAME_RE = /^(?:image|blob|paste|pasted(?:[-_\s]?image)?|screenshot)$/i;

function sanitizePathSegment(raw, fallback = 'image') {
  if (typeof raw !== 'string') return fallback;
  let clean = raw
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();

  if (!clean) return fallback;
  if (clean.length > 80) {
    clean = clean.slice(0, 80).trim().replace(/\.+$/, '').trim();
  }
  if (!clean) return fallback;
  if (WINDOWS_RESERVED_RE.test(clean)) {
    clean = `_${clean}`;
  }
  return clean;
}

function sniffImageExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return '.gif';
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return '.webp';
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) return '.bmp';
  if (
    buf.length >= 12 &&
    buf.subarray(4, 8).toString('ascii') === 'ftyp' &&
    ['avif', 'avis', 'mif1'].includes(buf.subarray(8, 12).toString('ascii'))
  ) {
    return '.avif';
  }
  const head = buf.subarray(0, Math.min(buf.length, 256)).toString('utf8').trimStart();
  if (/^(?:<\?xml[\s\S]*?)?<svg[\s>]/i.test(head)) {
    return '.svg';
  }
  return null;
}

function formatTimestamp(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

function resolveExtension(fileName, mimeType, buf) {
  const mime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
  if (mime && MIME_TO_EXT[mime]) {
    return MIME_TO_EXT[mime];
  }
  if (typeof fileName === 'string' && fileName.trim()) {
    const ext = path.extname(fileName.trim()).toLowerCase();
    if (ALLOWED_IMAGE_EXTS.has(ext)) {
      return ext;
    }
  }
  return sniffImageExt(buf);
}

function writeUniqueImageFile(targetDir, baseName, ext, buf) {
  for (let i = 0; i < 10000; i++) {
    const candidateName = i === 0 ? `${baseName}${ext}` : `${baseName}-${i}${ext}`;
    const candidatePath = path.join(targetDir, candidateName);
    try {
      fs.writeFileSync(candidatePath, buf, { flag: 'wx' });
      return { fileName: candidateName, absolutePath: candidatePath };
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new Error('Unable to allocate unique image filename');
}

function isSameDir(dirA, dirB) {
  const a = path.resolve(dirA);
  const b = path.resolve(dirB);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function decodeInputBuffer(payload) {
  if (Buffer.isBuffer(payload.bytes)) return payload.bytes;
  if (payload.bytes instanceof Uint8Array) {
    return Buffer.from(payload.bytes.buffer, payload.bytes.byteOffset, payload.bytes.byteLength);
  }
  if (ArrayBuffer.isView(payload.bytes)) {
    return Buffer.from(payload.bytes.buffer, payload.bytes.byteOffset, payload.bytes.byteLength);
  }
  if (payload.bytes instanceof ArrayBuffer) {
    return Buffer.from(payload.bytes);
  }
  if (typeof payload.dataBase64 === 'string' && payload.dataBase64.trim()) {
    const cleaned = payload.dataBase64.replace(/^data:[^;]+;base64,/i, '').trim();
    return Buffer.from(cleaned, 'base64');
  }
  return null;
}

/**
 * Computes the Markdown image reference path for a saved file:
 * - Relative POSIX path when `documentPath` exists on the same drive/root (portable workspace notes).
 * - Absolute POSIX path when the document is unsaved (`!documentPath`) or resides on another Windows drive.
 */
function computeMarkdownImagePath(savedAbsPath, documentPath) {
  const normalizedAbs = path.resolve(savedAbsPath);
  const toPosix = (p) => p.replace(/\\/g, '/');

  if (typeof documentPath === 'string' && documentPath.trim()) {
    const docDir = path.dirname(path.resolve(documentPath));
    const rel = path.relative(docDir, normalizedAbs);
    if (rel && !path.isAbsolute(rel) && !/^[a-zA-Z]:[\\/]/.test(rel)) {
      const posixRel = toPosix(rel);
      return posixRel.startsWith('./') || posixRel.startsWith('../')
        ? posixRel
        : `./${posixRel}`;
    }
  }

  return toPosix(normalizedAbs);
}

/**
 * Saves an image (from local `sourcePath` or in-memory `bytes`/`dataBase64`) either into a
 * user-configured flat `customAssetDir` (works on both unsaved drafts and saved documents) or
 * alongside `documentPath` inside `<docDir>/<assetsDirName>/<docStem>/`.
 */
function saveImageAsset(payload) {
  try {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: 'Invalid image payload' };
    }

    const {
      documentPath,
      customAssetDir,
      sourcePath,
      fileName,
      mimeType,
      assetsDirName = 'assets',
      now,
    } = payload;

    const hasCustomDir = typeof customAssetDir === 'string' && customAssetDir.trim().length > 0;
    const hasDocPath = typeof documentPath === 'string' && documentPath.trim().length > 0;

    let targetDir;
    let formatResultPath;

    if (hasCustomDir) {
      const trimmedCustom = customAssetDir.trim();
      if (trimmedCustom.includes('\0') || isUncPath(trimmedCustom) || !path.isAbsolute(trimmedCustom)) {
        return { ok: false, error: 'Custom attachment directory must be a valid local absolute path' };
      }
      targetDir = path.resolve(trimmedCustom);
      if (isUncPath(targetDir)) {
        return { ok: false, error: 'Custom attachment directory must be a valid local absolute path' };
      }
      if (fs.existsSync(targetDir)) {
        if (!fs.statSync(targetDir).isDirectory()) {
          return { ok: false, error: 'Custom attachment path is not a directory' };
        }
        const realpathSyncFn =
          typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
        const realTarget = realpathSyncFn(targetDir);
        if (!realTarget || isUncPath(realTarget)) {
          return { ok: false, error: 'Custom attachment directory must be a valid local absolute path' };
        }
      }
      formatResultPath = (absPath) => computeMarkdownImagePath(absPath, hasDocPath ? documentPath : null);
    } else {
      if (!hasDocPath) {
        return { ok: false, needsSave: true, error: 'Document must be saved before inserting local images' };
      }
      const docDir = path.dirname(documentPath);
      if (!fs.existsSync(docDir)) {
        return { ok: false, error: 'Document folder does not exist on disk' };
      }
      const safeAssetsDir = sanitizePathSegment(assetsDirName, 'assets');
      const docRawStem = path.basename(documentPath, path.extname(documentPath));
      const docStem = sanitizePathSegment(docRawStem, 'document');
      targetDir = path.join(docDir, safeAssetsDir, docStem);
      formatResultPath = (_absPath, savedName) => `./${safeAssetsDir}/${docStem}/${savedName}`;
    }

    // Case 1: Local image file dragged/picked from disk
    if (typeof sourcePath === 'string' && sourcePath.trim()) {
      const resolvedSrc = path.resolve(sourcePath);
      if (!fs.existsSync(resolvedSrc)) {
        return { ok: false, error: 'Source image file not found' };
      }
      const stat = fs.statSync(resolvedSrc);
      if (!stat.isFile()) {
        return { ok: false, error: 'Source path is not a file' };
      }
      if (stat.size <= 0) {
        return { ok: false, error: 'Image file is empty' };
      }
      if (stat.size > MAX_IMAGE_BYTES) {
        return { ok: false, error: 'Image file exceeds 25 MB limit' };
      }

      const srcExt = path.extname(resolvedSrc).toLowerCase();
      if (!ALLOWED_IMAGE_EXTS.has(srcExt)) {
        return { ok: false, error: `Unsupported image format: ${srcExt || 'unknown'}` };
      }

      // If the image is already inside the target folder, reuse it directly
      if (fs.existsSync(targetDir) && isSameDir(path.dirname(resolvedSrc), targetDir)) {
        const existingName = path.basename(resolvedSrc);
        const altStem = path.basename(existingName, path.extname(existingName));
        return {
          ok: true,
          reused: true,
          fileName: existingName,
          absolutePath: resolvedSrc,
          relativePath: formatResultPath(resolvedSrc, existingName),
          alt: altStem,
        };
      }

      fs.mkdirSync(targetDir, { recursive: true });
      const buf = fs.readFileSync(resolvedSrc);
      const rawBase = path.basename(resolvedSrc, srcExt);
      const safeBase = sanitizePathSegment(rawBase, `image-${formatTimestamp(now)}`);
      const written = writeUniqueImageFile(targetDir, safeBase, srcExt, buf);
      return {
        ok: true,
        fileName: written.fileName,
        absolutePath: written.absolutePath,
        relativePath: formatResultPath(written.absolutePath, written.fileName),
        alt: safeBase,
      };
    }

    // Case 2: Clipboard bitmap / binary buffer
    const buf = decodeInputBuffer(payload);
    if (!buf || buf.length === 0) {
      return { ok: false, error: 'No image data provided' };
    }
    if (buf.length > MAX_IMAGE_BYTES) {
      return { ok: false, error: 'Image exceeds 25 MB limit' };
    }

    const ext = resolveExtension(fileName, mimeType, buf);
    if (!ext) {
      return { ok: false, error: `Unsupported image format: ${mimeType || fileName || 'unknown'}` };
    }
    const rawNameStem =
      typeof fileName === 'string' && fileName.trim()
        ? path.basename(fileName.trim(), path.extname(fileName.trim())).trim()
        : '';
    const isGeneric = !rawNameStem || GENERIC_CLIPBOARD_NAME_RE.test(rawNameStem);
    const safeBase = isGeneric
      ? `image-${formatTimestamp(now)}`
      : sanitizePathSegment(rawNameStem, `image-${formatTimestamp(now)}`);

    fs.mkdirSync(targetDir, { recursive: true });
    const written = writeUniqueImageFile(targetDir, safeBase, ext, buf);
    return {
      ok: true,
      fileName: written.fileName,
      absolutePath: written.absolutePath,
      relativePath: formatResultPath(written.absolutePath, written.fileName),
      alt: isGeneric ? 'image' : safeBase,
    };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Failed to save image asset' };
  }
}

module.exports = {
  MAX_IMAGE_BYTES,
  ALLOWED_IMAGE_EXTS,
  sanitizePathSegment,
  computeMarkdownImagePath,
  saveImageAsset,
};
