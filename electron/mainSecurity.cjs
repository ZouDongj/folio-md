'use strict';

/**
 * Pure main-process security & path-routing policy helpers extracted from electron/main.cjs
 * so every authorization, navigation, CLI parsing, and filename rule is directly unit-testable.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');
const { isUncPath, resolveContainedPath } = require('./mediaTypes.cjs');

const CLI_VALUE_FLAGS = new Set([
  '--user-data-dir',
  '--remote-debugging-port',
  '--remote-debugging-address',
  '--inspect',
  '--inspect-brk',
  '--proxy-server',
  '--lang',
  '--log-file',
  '--crash-dumps-dir',
]);

const DEFAULT_REALPATH_SYNC =
  typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const INVALID_FILENAME_CHARS_RE = /[\x00-\x1f\x7f*?"<>|]/;
const WINDOWS_RESERVED_FILENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function normalizeComparablePath(p, platform = process.platform) {
  const resolved = path.resolve(p);
  return platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

function isAllowedExternalUrl(rawUrl, { allowMailto = true } = {}) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return false;
    if (parsed.protocol === 'mailto:') {
      if (!allowMailto) return false;
      return trimmed.slice('mailto:'.length).trim().length > 0;
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Tracks authorized local media roots (opened workspaces, opened document directories,
 * and installed theme directories), recording both lexical and realpath roots so symlinked
 * workspaces work while symlink escapes out of authorized roots are blocked.
 */
function createMediaAuthorizer({
  platform = process.platform,
  homedir = () => os.homedir(),
  tmpdir = () => os.tmpdir(),
  realpathSync = DEFAULT_REALPATH_SYNC,
} = {}) {
  const roots = new Set();
  const attachmentRoots = new Set();

  function addComparableVariants(targetSet, rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return;
    try {
      const resolved = path.resolve(rawPath);
      targetSet.add(normalizeComparablePath(resolved, platform));
      try {
        const real = realpathSync(resolved);
        if (real && !isUncPath(real)) {
          targetSet.add(normalizeComparablePath(real, platform));
        }
      } catch {
        // Path may not exist on disk yet
      }
    } catch {
      // ignore invalid paths
    }
  }

  function isBroadSystemDir(dirPath) {
    const resolved = path.resolve(dirPath);
    const parent = path.dirname(resolved);
    if (parent === resolved) return true; // filesystem root (e.g. C:\ or /)

    const broad = new Set();
    const rawHome = homedir();
    addComparableVariants(broad, rawHome);
    addComparableVariants(broad, path.dirname(rawHome));
    addComparableVariants(broad, tmpdir());
    if (platform !== 'win32') {
      broad.add('/tmp');
      broad.add('/private/tmp');
    }

    const cmp = normalizeComparablePath(resolved, platform);
    if (broad.has(cmp)) return true;
    try {
      const real = realpathSync(resolved);
      if (real && !isUncPath(real)) {
        const realResolved = path.resolve(real);
        if (path.dirname(realResolved) === realResolved) return true;
        if (broad.has(normalizeComparablePath(realResolved, platform))) return true;
      }
    } catch {
      // Directory may not exist on disk yet
    }
    return false;
  }

  function authorizeRoot(dirPath) {
    if (typeof dirPath !== 'string' || !dirPath.trim() || isUncPath(dirPath)) return;
    try {
      const resolved = path.resolve(dirPath);
      if (isUncPath(resolved)) return;
      roots.add(resolved);
      try {
        const real = realpathSync(resolved);
        if (real && !isUncPath(real)) roots.add(real);
      } catch {
        // Directory may not exist on disk yet
      }
    } catch {
      // ignore invalid paths
    }
  }

  /**
   * Sets or revokes the single user-configured attachment directory root.
   * Replacing or clearing immediately revokes prior attachment-dir access unless
   * independently authorized by an opened document or workspace.
   */
  function setAttachmentRoot(dirPath) {
    attachmentRoots.clear();
    if (typeof dirPath !== 'string' || !dirPath.trim() || isUncPath(dirPath)) return;
    try {
      const resolved = path.resolve(dirPath);
      if (isUncPath(resolved) || isBroadSystemDir(resolved)) return;
      try {
        const real = realpathSync(resolved);
        if (real) {
          if (isUncPath(real) || isBroadSystemDir(real)) return;
          attachmentRoots.add(real);
        }
      } catch {
        // Directory may not exist on disk yet
      }
      attachmentRoots.add(resolved);
    } catch {
      // ignore invalid paths
    }
  }

  function authorizeDocumentDir(filePath) {
    if (typeof filePath !== 'string' || !filePath.trim() || isUncPath(filePath)) return;
    const resolvedFile = path.resolve(filePath);
    if (isUncPath(resolvedFile)) return;
    const docDir = path.dirname(resolvedFile);
    authorizeRoot(docDir);
    // Allow one parent level for repo layouts like docs/guide.md -> ../images/fig.png,
    // while never widening out to home/temp/filesystem roots (e.g. Downloads -> user home).
    const parentDir = path.dirname(docDir);
    if (!isBroadSystemDir(parentDir)) {
      authorizeRoot(parentDir);
    }
  }

  function isAuthorizedPath(candidatePath) {
    if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
    if (isUncPath(candidatePath) || !path.isAbsolute(candidatePath)) return false;
    const normalized = path.resolve(candidatePath);
    if (isUncPath(normalized)) return false;
    for (const root of roots) {
      if (resolveContainedPath(root, normalized, { allowSelf: false, platform })) {
        return true;
      }
    }
    for (const root of attachmentRoots) {
      if (resolveContainedPath(root, normalized, { allowSelf: false, platform })) {
        return true;
      }
    }
    return false;
  }

  return {
    roots,
    attachmentRoots,
    isBroadSystemDir,
    authorizeRoot,
    setAttachmentRoot,
    authorizeDocumentDir,
    isAuthorizedPath,
  };
}

function isAllowedAppNavigationUrl(
  rawUrl,
  {
    isDev = false,
    devServerOrigin = 'http://localhost:5173',
    appIndexPath,
    platform = process.platform,
  } = {}
) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (isDev) {
      return parsed.origin === devServerOrigin;
    }
    if (parsed.protocol !== 'file:') return false;
    const targetFile = path.resolve(fileURLToPath(parsed));
    return (
      normalizeComparablePath(targetFile, platform) ===
      normalizeComparablePath(appIndexPath, platform)
    );
  } catch {
    return false;
  }
}

function extractPathsFromArgv(
  argv,
  cwd = process.cwd(),
  {
    isPackaged = false,
    mdExtensions = new Set(['.md', '.markdown', '.mdown', '.mkd', '.mdx', '.txt']),
    isThemePackagePath = () => false,
    existsSync = fs.existsSync,
    statSync = fs.statSync,
    platform = process.platform,
  } = {}
) {
  const args = isPackaged ? argv.slice(1) : argv.slice(2);
  const baseDir = typeof cwd === 'string' && cwd.trim() ? cwd : process.cwd();
  const results = [];
  const seen = new Set();

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;
    if (arg.startsWith('-')) {
      const flagName = arg.split('=')[0].toLowerCase();
      if (!arg.includes('=') && CLI_VALUE_FLAGS.has(flagName)) {
        i += 1;
      }
      continue;
    }
    if (isUncPath(arg)) continue;
    try {
      const resolved = path.resolve(baseDir, arg);
      if (isUncPath(resolved)) continue;
      if (existsSync(resolved)) {
        const stat = statSync(resolved);
        const accepted =
          stat.isDirectory() ||
          (stat.isFile() &&
            (mdExtensions.has(path.extname(resolved).toLowerCase()) || isThemePackagePath(resolved)));
        if (accepted) {
          const key = normalizeComparablePath(resolved, platform);
          if (!seen.has(key)) {
            seen.add(key);
            results.push(resolved);
          }
        }
      }
    } catch {
      // ignore invalid paths
    }
  }
  return results;
}

function extractPathFromArgv(argv, cwd = process.cwd(), options = {}) {
  return extractPathsFromArgv(argv, cwd, options)[0] || null;
}

function validateCreateFileInFolder(folderPath, fileName) {
  if (typeof folderPath !== 'string' || !folderPath.trim() || isUncPath(folderPath)) {
    return { ok: false, reason: 'invalid' };
  }
  if (typeof fileName !== 'string') {
    return { ok: false, reason: 'invalid' };
  }
  // Reject control characters and trailing dots/spaces before trimming
  if (INVALID_FILENAME_CHARS_RE.test(fileName) || /[. ]$/.test(fileName)) {
    return { ok: false, reason: 'invalid' };
  }
  const trimmed = fileName.trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes(':')
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const cleanName = /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
  if (WINDOWS_RESERVED_FILENAME_RE.test(cleanName)) {
    return { ok: false, reason: 'invalid' };
  }
  const targetPath = resolveContainedPath(folderPath, cleanName);
  if (!targetPath || path.dirname(targetPath) !== path.resolve(folderPath)) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, cleanName, targetPath };
}

function shouldIgnoreFolderWatchEvent(changedName, ignoredDirs) {
  if (!changedName || typeof changedName !== 'string') return false;
  const normalized = changedName.replace(/\\/g, '/');
  if (normalized.includes('.folio-tmp-')) return true;
  const segments = normalized.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (ignoredDirs && ignoredDirs.has(seg)) return true;
    if (i < segments.length - 1 && seg.startsWith('.')) return true;
  }
  return false;
}

module.exports = {
  CLI_VALUE_FLAGS,
  normalizeComparablePath,
  isAllowedExternalUrl,
  createMediaAuthorizer,
  isAllowedAppNavigationUrl,
  extractPathsFromArgv,
  extractPathFromArgv,
  validateCreateFileInFolder,
  shouldIgnoreFolderWatchEvent,
};
