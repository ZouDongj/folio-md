const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { resolveContainedPath } = require('./mediaTypes.cjs');

const RESERVED_THEME_IDS = new Set(['claude-light', 'claude-dark', 'sepia', 'midnight']);
const ALLOWED_MODES = new Set(['light', 'dark']);
const ALLOWED_RADII = new Set(['sharp', 'soft', 'rounded']);
const ALLOWED_BG_TYPES = new Set([
  'none',
  'grain',
  'dots',
  'grid',
  'aurora',
  'gradient-mesh',
  'rain',
  'snow',
  'fireflies',
  'stars',
  'leaves',
  'image',
  'video',
]);
const ALLOWED_BG_POSITIONS = new Set([
  'center',
  'top',
  'bottom',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]);
const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.webm']);
const ALLOWED_ZIP_EXTS = new Set([
  '.json',
  '.folio-theme',
  '.txt',
  '.md',
  ...ALLOWED_IMAGE_EXTS,
  ...ALLOWED_VIDEO_EXTS,
]);

const UNSAFE_SVG_CONTENT_RE = /<script\b|on\w+\s*=|javascript:/i;

const MAX_ZIP_ENTRIES = 64;
const MAX_ZIP_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024;

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
let GB18030_FATAL_DECODER = null;
let GB18030_LOOSE_DECODER = null;
try {
  GB18030_FATAL_DECODER = new TextDecoder('gb18030', { fatal: true });
  GB18030_LOOSE_DECODER = new TextDecoder('gb18030', { fatal: false });
} catch {
  // Fallback if ICU lacks gb18030
}

function parseJsonText(rawText) {
  const clean = typeof rawText === 'string' ? rawText.replace(/^\uFEFF/, '') : '';
  return JSON.parse(clean);
}

function decodeZipEntryName(nameBuf, flags) {
  if ((flags & 0x0800) !== 0) {
    return nameBuf.toString('utf8');
  }
  try {
    return UTF8_FATAL_DECODER.decode(nameBuf);
  } catch {
    if (GB18030_FATAL_DECODER) {
      try {
        return GB18030_FATAL_DECODER.decode(nameBuf);
      } catch {
        // Fall through to loose decoder
      }
    }
    if (GB18030_LOOSE_DECODER) {
      return GB18030_LOOSE_DECODER.decode(nameBuf);
    }
    return nameBuf.toString('utf8');
  }
}

function normalizeRelativeAssetPath(rel) {
  if (typeof rel !== 'string') return '';
  let normalized = rel.trim().replace(/\\/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

const SAFE_COLOR_RE =
  /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|hsla?\(\s*\d{1,3}(?:\.\d+)?(?:deg)?\s*,\s*\d{1,3}(?:\.\d+)?%\s*,\s*\d{1,3}(?:\.\d+)?%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;

function isSafeColor(val) {
  return typeof val === 'string' && SAFE_COLOR_RE.test(val.trim());
}

function clampNum(val, min, max, fallback) {
  return typeof val === 'number' && Number.isFinite(val)
    ? Math.max(min, Math.min(max, val))
    : fallback;
}

function slugifyThemeId(rawId, fallbackName) {
  const base = String(rawId || fallbackName || 'custom-theme')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const slug = base || `theme-${Date.now().toString(36)}`;
  return RESERVED_THEME_IDS.has(slug) ? `custom-${slug}` : slug;
}

function isSafeRelativeAssetPath(rel) {
  if (typeof rel !== 'string' || !rel.trim()) return false;
  const trimmed = rel.trim();
  if (trimmed.includes('\0') || trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    return false;
  }
  const normalized = normalizeRelativeAssetPath(trimmed);
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    return false;
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return false;
  return true;
}

function isSafeInlineImageDataUri(val) {
  if (typeof val !== 'string') return false;
  if (!/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(val.trim())) {
    return false;
  }
  if (val.length > 4 * 1024 * 1024) return false;
  if (/svg\+xml/i.test(val)) {
    try {
      const b64 = val.slice(val.indexOf(',') + 1);
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      if (UNSAFE_SVG_CONTENT_RE.test(decoded)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function validateThemeManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Theme manifest must be a JSON object' };
  }

  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
  if (!name) {
    return { ok: false, error: 'Theme manifest requires a non-empty "name"' };
  }

  const mode = ALLOWED_MODES.has(raw.mode) ? raw.mode : null;
  if (!mode) {
    return { ok: false, error: 'Theme "mode" must be "light" or "dark"' };
  }

  if (!raw.colors || typeof raw.colors !== 'object') {
    return { ok: false, error: 'Theme manifest requires a "colors" object' };
  }

  const requiredColorKeys = ['bgCanvas', 'textPrimary', 'accent'];
  for (const key of requiredColorKeys) {
    if (!isSafeColor(raw.colors[key])) {
      return { ok: false, error: `Invalid or missing color: colors.${key}` };
    }
  }

  const optionalColorKeys = [
    'bgSidebar',
    'bgElevated',
    'bgCodeBlock',
    'textHeading',
    'textSecondary',
    'textMuted',
    'border',
    'codeInlineBg',
    'codeInlineText',
  ];
  const colors = {
    bgCanvas: raw.colors.bgCanvas.trim(),
    textPrimary: raw.colors.textPrimary.trim(),
    accent: raw.colors.accent.trim(),
  };
  for (const key of optionalColorKeys) {
    if (raw.colors[key] !== undefined && raw.colors[key] !== '') {
      if (!isSafeColor(raw.colors[key])) {
        return { ok: false, error: `Invalid CSS color in colors.${key}` };
      }
      colors[key] = raw.colors[key].trim();
    }
  }

  let syntax;
  if (raw.syntax && typeof raw.syntax === 'object') {
    syntax = {};
    for (const key of ['keyword', 'string', 'comment', 'number', 'function', 'type']) {
      if (raw.syntax[key] !== undefined && raw.syntax[key] !== '') {
        if (!isSafeColor(raw.syntax[key])) {
          return { ok: false, error: `Invalid CSS color in syntax.${key}` };
        }
        syntax[key] = raw.syntax[key].trim();
      }
    }
    if (Object.keys(syntax).length === 0) syntax = undefined;
  }

  const radius = ALLOWED_RADII.has(raw.radius) ? raw.radius : 'soft';

  let background;
  if (raw.background && typeof raw.background === 'object') {
    const type = ALLOWED_BG_TYPES.has(raw.background.type) ? raw.background.type : 'none';
    background = {
      type,
      opacity: clampNum(raw.background.opacity, 0.04, 1.0, type === 'image' || type === 'video' ? 0.32 : 0.28),
      blur: clampNum(raw.background.blur, 0, 24, 0),
      veilOpacity: clampNum(raw.background.veilOpacity, 0.2, 0.98, type === 'image' || type === 'video' ? 0.86 : 0.9),
      speed: clampNum(raw.background.speed, 0.3, 2.0, 1.0),
    };
    if (ALLOWED_BG_POSITIONS.has(raw.background.position)) {
      background.position = raw.background.position;
    }

    if (Array.isArray(raw.background.colors)) {
      const validBgColors = raw.background.colors
        .filter((c) => isSafeColor(c))
        .slice(0, 4)
        .map((c) => c.trim());
      if (validBgColors.length > 0) {
        background.colors = validBgColors;
      }
    }

    const rawAsset = raw.background.asset;
    if (type === 'image' || type === 'video') {
      if (typeof rawAsset !== 'string' || !rawAsset.trim()) {
        return { ok: false, error: `background.type "${type}" requires background.asset` };
      }
      if (type === 'image' && isSafeInlineImageDataUri(rawAsset)) {
        background.asset = rawAsset.trim();
      } else if (isSafeRelativeAssetPath(rawAsset)) {
        const ext = path.extname(rawAsset).toLowerCase();
        const allowed = type === 'video' ? ALLOWED_VIDEO_EXTS : ALLOWED_IMAGE_EXTS;
        if (!allowed.has(ext)) {
          return { ok: false, error: `Unsupported ${type} asset extension: ${ext}` };
        }
        background.asset = normalizeRelativeAssetPath(rawAsset);
      } else {
        return { ok: false, error: 'Invalid or unsafe background.asset path' };
      }
    } else if (typeof rawAsset === 'string' && rawAsset.trim()) {
      // Optional static image backdrop layered beneath animated particle/ambient types (e.g. leaves + branch photo)
      if (isSafeInlineImageDataUri(rawAsset)) {
        background.asset = rawAsset.trim();
      } else if (isSafeRelativeAssetPath(rawAsset)) {
        const ext = path.extname(rawAsset).toLowerCase();
        if (!ALLOWED_IMAGE_EXTS.has(ext)) {
          return { ok: false, error: `Unsupported backdrop asset extension: ${ext}` };
        }
        background.asset = normalizeRelativeAssetPath(rawAsset);
      } else {
        return { ok: false, error: 'Invalid or unsafe background.asset path' };
      }
    }
  }

  const manifest = {
    $schema: 'folio-theme/v1',
    id: slugifyThemeId(raw.id, name),
    name,
    ...(typeof raw.nameZh === 'string' && raw.nameZh.trim() ? { nameZh: raw.nameZh.trim().slice(0, 40) } : {}),
    ...(typeof raw.author === 'string' && raw.author.trim() ? { author: raw.author.trim().slice(0, 60) } : {}),
    ...(typeof raw.description === 'string' && raw.description.trim()
      ? { description: raw.description.trim().slice(0, 200) }
      : {}),
    mode,
    radius,
    colors,
    ...(syntax ? { syntax } : {}),
    ...(background ? { background } : {}),
  };

  return { ok: true, manifest };
}

/**
 * Pure-Node ZIP archive reader supporting Store (method 0) and Deflate (method 8)
 * with strict Zip-Slip traversal checks, extension allowlisting, and total size caps.
 */
function extractZipBuffer(zipBuf) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('Invalid ZIP archive');
  }

  // Locate End of Central Directory record (0x06054b50)
  const minPos = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let pos = zipBuf.length - 22; pos >= minPos; pos--) {
    if (zipBuf.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('ZIP End of Central Directory not found');
  }

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive has too many entries (${entryCount} > ${MAX_ZIP_ENTRIES})`);
  }
  if (cdOffset + cdSize > zipBuf.length) {
    throw new Error('Corrupted ZIP Central Directory');
  }

  const rawFiles = [];
  let totalUncompressed = 0;
  let actualTotalUncompressed = 0;
  let ptr = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (ptr + 46 > zipBuf.length || zipBuf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Invalid ZIP Central Directory header');
    }

    const flags = zipBuf.readUInt16LE(ptr + 8);
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const uncompSize = zipBuf.readUInt32LE(ptr + 24);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);

    const rawName = decodeZipEntryName(zipBuf.subarray(ptr + 46, ptr + 46 + nameLen), flags);
    ptr += 46 + nameLen + extraLen + commentLen;

    let normalizedName = rawName.replace(/\\/g, '/');
    while (normalizedName.startsWith('./')) {
      normalizedName = normalizedName.slice(2);
    }
    if (!normalizedName || normalizedName.endsWith('/')) continue; // directory entry
    if (normalizedName.startsWith('__MACOSX/') || path.basename(normalizedName) === '.DS_Store') {
      continue;
    }

    if (!isSafeRelativeAssetPath(normalizedName)) {
      throw new Error(`Unsafe path in ZIP archive: ${rawName}`);
    }

    const ext = path.extname(normalizedName).toLowerCase();
    if (!ALLOWED_ZIP_EXTS.has(ext)) {
      throw new Error(`Disallowed file type in theme ZIP: ${ext || '(no extension)'}`);
    }

    if (uncompSize > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`Theme file exceeds 20 MB limit: ${normalizedName}`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
      throw new Error('Theme ZIP exceeds 25 MB total uncompressed size limit');
    }

    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid local header for ${normalizedName}`);
    }
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBuf.length) {
      throw new Error(`Truncated ZIP entry data: ${normalizedName}`);
    }

    const compressedSlice = zipBuf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      if (compressedSlice.length > MAX_SINGLE_FILE_BYTES) {
        throw new Error(`Theme file exceeds 20 MB limit: ${normalizedName}`);
      }
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      const remainingBudget = MAX_ZIP_TOTAL_BYTES - actualTotalUncompressed;
      if (remainingBudget <= 0) {
        throw new Error('Theme ZIP exceeds 25 MB total uncompressed size limit');
      }
      const maxLen = Math.min(MAX_SINGLE_FILE_BYTES, remainingBudget);
      try {
        data = zlib.inflateRawSync(compressedSlice, { maxOutputLength: maxLen });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError)) {
          throw new Error(
            remainingBudget < MAX_SINGLE_FILE_BYTES
              ? 'Theme ZIP exceeds 25 MB total uncompressed size limit'
              : `Theme file exceeds 20 MB limit: ${normalizedName}`
          );
        }
        throw err;
      }
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for ${normalizedName}`);
    }

    // Always verify actual inflated byte length (never trust Central Directory header sizes alone)
    if (data.length > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`Theme file exceeds 20 MB limit: ${normalizedName}`);
    }
    actualTotalUncompressed += data.length;
    if (actualTotalUncompressed > MAX_ZIP_TOTAL_BYTES) {
      throw new Error('Theme ZIP exceeds 25 MB total uncompressed size limit');
    }

    if (ext === '.svg') {
      const text = data.toString('utf8');
      if (UNSAFE_SVG_CONTENT_RE.test(text)) {
        throw new Error(`Unsafe SVG script content blocked in ${normalizedName}`);
      }
    }

    rawFiles.push({ relPath: normalizedName, data });
  }

  // Strip optional single top-level wrapper folder (e.g. my-theme/theme.json -> theme.json)
  if (rawFiles.length > 0 && !rawFiles.some((f) => f.relPath === 'theme.json')) {
    const firstSegs = new Set(rawFiles.map((f) => f.relPath.split('/')[0]));
    if (firstSegs.size === 1) {
      const prefix = `${[...firstSegs][0]}/`;
      if (rawFiles.every((f) => f.relPath.startsWith(prefix))) {
        return rawFiles.map((f) => ({ relPath: f.relPath.slice(prefix.length), data: f.data }));
      }
    }
  }

  return rawFiles;
}

function resolveInstalledThemeEntry(themeDir) {
  const manifestPath = path.join(themeDir, 'theme.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const raw = parseJsonText(fs.readFileSync(manifestPath, 'utf8'));
    const checked = validateThemeManifest(raw);
    if (!checked.ok) return null;

    let installedAt = 0;
    const metaPath = path.join(themeDir, 'meta.json');
    if (fs.existsSync(metaPath)) {
      try {
        installedAt = Number(parseJsonText(fs.readFileSync(metaPath, 'utf8')).installedAt) || 0;
      } catch {}
    }

    const manifest = checked.manifest;
    let resolvedAssetPath = null;
    if (
      manifest.background &&
      manifest.background.asset &&
      !manifest.background.asset.startsWith('data:')
    ) {
      const candidate = resolveContainedPath(themeDir, manifest.background.asset);
      if (candidate && fs.existsSync(candidate)) {
        resolvedAssetPath = candidate;
      }
    }

    return {
      ...manifest,
      resolvedAssetPath,
      installedAt,
    };
  } catch {
    return null;
  }
}

function listInstalledThemes(themesRootDir) {
  if (!themesRootDir || !fs.existsSync(themesRootDir)) return [];
  let entries;
  try {
    entries = fs.readdirSync(themesRootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const themes = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const resolved = resolveInstalledThemeEntry(path.join(themesRootDir, entry.name));
    if (resolved) themes.push(resolved);
  }
  themes.sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
  return themes;
}

function isThemePackagePath(filePath) {
  if (typeof filePath !== 'string') return false;
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.folio-theme') ||
    lower.endsWith('.folio-theme.json') ||
    lower.endsWith('.folio-theme.zip') ||
    lower.endsWith('.ftheme')
  );
}

function installThemeFromFile(sourcePath, themesRootDir) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    return { ok: false, error: 'Theme file not found' };
  }

  let fileBuf;
  try {
    const stat = fs.statSync(sourcePath);
    if (stat.size > MAX_ZIP_TOTAL_BYTES) {
      return { ok: false, error: 'Theme file exceeds 25 MB limit' };
    }
    fileBuf = fs.readFileSync(sourcePath);
  } catch (err) {
    return { ok: false, error: err.message || 'Unable to read theme file' };
  }

  const isZip =
    fileBuf.length >= 4 &&
    fileBuf[0] === 0x50 &&
    fileBuf[1] === 0x4b &&
    fileBuf[2] === 0x03 &&
    fileBuf[3] === 0x04;

  let extractedFiles = [];
  let rawManifest;
  try {
    if (isZip) {
      extractedFiles = extractZipBuffer(fileBuf);
      const manifestEntry =
        extractedFiles.find((f) => f.relPath === 'theme.json') ||
        extractedFiles.find((f) => f.relPath.endsWith('.folio-theme') || f.relPath.endsWith('.folio-theme.json'));
      if (!manifestEntry) {
        return { ok: false, error: 'Theme ZIP must contain theme.json' };
      }
      rawManifest = parseJsonText(manifestEntry.data.toString('utf8'));
    } else {
      rawManifest = parseJsonText(fileBuf.toString('utf8'));
    }
  } catch (err) {
    return { ok: false, error: err.message || 'Invalid theme package format' };
  }

  const validated = validateThemeManifest(rawManifest);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const manifest = validated.manifest;

  // If manifest declares a bundled relative asset (image, video, or ambient backdrop), verify it exists in the ZIP
  if (
    manifest.background &&
    manifest.background.asset &&
    !manifest.background.asset.startsWith('data:')
  ) {
    const wanted = normalizeRelativeAssetPath(manifest.background.asset);
    const foundAsset = extractedFiles.some((f) => f.relPath === wanted);
    if (!foundAsset) {
      return { ok: false, error: `Missing bundled asset in ZIP: ${wanted}` };
    }
  }

  const targetDir = path.join(themesRootDir, manifest.id);
  const stagingDir = path.join(themesRootDir, `.staging-${manifest.id}-${Date.now()}`);
  const backupDir = path.join(themesRootDir, `.backup-${manifest.id}-${Date.now()}`);
  let movedOldToBackup = false;
  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const file of extractedFiles) {
      if (file.relPath === 'theme.json' || file.relPath === 'meta.json') continue;
      const dest = resolveContainedPath(stagingDir, file.relPath);
      if (!dest) {
        throw new Error(`Unsafe staging path: ${file.relPath}`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.data);
    }

    const installedAt = Date.now();
    fs.writeFileSync(path.join(stagingDir, 'theme.json'), JSON.stringify(manifest, null, 2), 'utf8');
    fs.writeFileSync(path.join(stagingDir, 'meta.json'), JSON.stringify({ installedAt }, null, 2), 'utf8');

    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupDir);
      movedOldToBackup = true;
    }
    fs.renameSync(stagingDir, targetDir);

    const installed = resolveInstalledThemeEntry(targetDir);
    if (!installed) {
      throw new Error('Installed theme verification failed');
    }
    if (movedOldToBackup) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of old theme backup
      }
    }
    return {
      ok: true,
      theme: installed,
      themes: listInstalledThemes(themesRootDir),
    };
  } catch (err) {
    if (movedOldToBackup && fs.existsSync(backupDir)) {
      try {
        if (fs.existsSync(targetDir)) {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
        fs.renameSync(backupDir, targetDir);
      } catch {}
    }
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    return { ok: false, error: err.message || 'Failed to install theme package' };
  }
}

function removeInstalledTheme(themeId, themesRootDir) {
  if (typeof themeId !== 'string' || !/^[a-z0-9_-]{1,50}$/i.test(themeId)) {
    return { ok: false, error: 'Invalid theme id' };
  }
  const targetDir = resolveContainedPath(themesRootDir, themeId);
  if (!targetDir) {
    return { ok: false, error: 'Invalid theme path' };
  }
  try {
    fs.rmSync(targetDir, { recursive: true, force: true });
    return { ok: true, themes: listInstalledThemes(themesRootDir) };
  } catch (err) {
    return { ok: false, error: err.message || 'Failed to remove theme' };
  }
}

const STARTER_ORDER = ['sage-mist', 'pure-white', 'autumn-maple', 'maple-drift'];

function copyDirContents(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirContents(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.writeFileSync(destPath, fs.readFileSync(srcPath));
    }
  }
}

/**
 * Seeds curated starter custom theme packages once into userData/themes/.
 * Uses a versioned marker file so starter themes uninstalled by the user stay uninstalled.
 */
function seedStarterThemes(starterRootDir, themesRootDir) {
  if (!starterRootDir || !themesRootDir || !fs.existsSync(starterRootDir)) return;
  const markerPath = path.join(themesRootDir, '.starter-seeded-v1');
  if (fs.existsSync(markerPath)) return;

  try {
    fs.mkdirSync(themesRootDir, { recursive: true });
    const dirs = fs
      .readdirSync(starterRootDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    dirs.sort((a, b) => {
      const ia = STARTER_ORDER.indexOf(a);
      const ib = STARTER_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    const baseTime = 1700000000000;
    dirs.forEach((id, idx) => {
      const srcDir = path.join(starterRootDir, id);
      const destDir = path.join(themesRootDir, id);
      if (!fs.existsSync(path.join(srcDir, 'theme.json'))) return;
      if (fs.existsSync(destDir)) return;
      copyDirContents(srcDir, destDir);
      // Descending installedAt preserves STARTER_ORDER when listInstalledThemes sorts newest-first
      fs.writeFileSync(
        path.join(destDir, 'meta.json'),
        JSON.stringify({ installedAt: baseTime + (dirs.length - idx) * 1000, starter: true }),
        'utf8'
      );
    });

    fs.writeFileSync(markerPath, JSON.stringify({ seededAt: Date.now() }), 'utf8');
  } catch {
    // Non-fatal: app still starts cleanly even if starter seeding is skipped
  }
}

module.exports = {
  isSafeColor,
  isThemePackagePath,
  validateThemeManifest,
  extractZipBuffer,
  listInstalledThemes,
  installThemeFromFile,
  removeInstalledTheme,
  seedStarterThemes,
};
