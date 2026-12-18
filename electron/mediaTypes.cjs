'use strict';

/**
 * Shared media/extension registries and path security guards for Electron main helpers.
 * Pure Node.js (zero Electron dependency) so every main helper and unit test uses one source of truth.
 */

const path = require('path');

const IMAGE_UPLOAD_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.avif',
  '.svg',
]);

const IMAGE_PICKER_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'];

const IMAGE_EXTENSIONS = new Set([...IMAGE_UPLOAD_EXTENSIONS, '.ico']);

const MEDIA_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  '.mp4',
  '.webm',
  '.mp3',
  '.wav',
  '.ogg',
]);

const MEDIA_MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const MIME_TO_IMAGE_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/x-ms-bmp': '.bmp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
};

// Extensions that execute code, scripts, installers, or OS shortcuts when passed to shell.openPath
const EXECUTABLE_OR_SCRIPT_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.msp',
  '.msix',
  '.appx',
  '.msixbundle',
  '.appxbundle',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vb',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.mjs',
  '.cjs',
  '.wsf',
  '.wsh',
  '.hta',
  '.lnk',
  '.url',
  '.scf',
  '.scr',
  '.pif',
  '.reg',
  '.jar',
  '.sh',
  '.bash',
  '.zsh',
  '.command',
  '.app',
  '.dmg',
  '.pkg',
  '.workflow',
  '.action',
  '.scpt',
  '.applescript',
  '.terminal',
  '.desktop',
  '.cpl',
  '.msc',
  '.inf',
  '.dll',
  '.ocx',
  '.sys',
  '.sct',
  '.wsc',
  '.chm',
  '.appref-ms',
  '.application',
  '.diagcab',
  '.settingcontent-ms',
  '.iso',
  '.vhd',
  '.vhdx',
  '.py',
  '.pyw',
  '.pyz',
  '.pyzw',
  '.rb',
  '.pl',
  '.php',
]);

/**
 * Detects Windows UNC network paths (\\server\share, //server/share, mixed /\ or \/)
 * and device paths (\\.\, \\?\).
 */
function isUncPath(rawPath) {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  return /^[\\/]{2}/.test(trimmed);
}

/**
 * Returns true if the target file has an executable, script, installer, or OS shortcut extension.
 * Strips Windows NTFS Alternate Data Stream suffixes (e.g. ::$DATA) and trailing dots/spaces first.
 */
function isExecutableOrScriptPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const withoutAds = filePath.trim().replace(/:[^\\/]*$/, '');
  const cleaned = withoutAds.replace(/[. ]+$/, '');
  const ext = path.extname(cleaned).toLowerCase();
  return EXECUTABLE_OR_SCRIPT_EXTENSIONS.has(ext);
}

/**
 * Resolves `targetPath` relative to `rootDir` and returns the normalized path only if it stays
 * strictly inside `rootDir` (or equals `rootDir` when `allowSelf` is true); otherwise returns null.
 */
function resolveContainedPath(rootDir, targetPath, { allowSelf = false, platform = process.platform } = {}) {
  if (typeof rootDir !== 'string' || !rootDir.trim()) return null;
  if (typeof targetPath !== 'string' || !targetPath.trim()) return null;
  const root = path.resolve(rootDir);
  const candidate = path.resolve(root, targetPath);
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const cmpRoot = caseInsensitive ? root.toLowerCase() : root;
  const cmpCandidate = caseInsensitive ? candidate.toLowerCase() : candidate;
  const rel = path.relative(cmpRoot, cmpCandidate);
  if (!rel) {
    if (!caseInsensitive && candidate !== root) return null;
    return allowSelf ? candidate : null;
  }
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  if (!caseInsensitive) {
    const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (!candidate.startsWith(prefix)) return null;
  }
  return candidate;
}

module.exports = {
  IMAGE_UPLOAD_EXTENSIONS,
  IMAGE_PICKER_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MEDIA_EXTENSIONS,
  MEDIA_MIME_TYPES,
  MIME_TO_IMAGE_EXT,
  EXECUTABLE_OR_SCRIPT_EXTENSIONS,
  isUncPath,
  isExecutableOrScriptPath,
  resolveContainedPath,
};
