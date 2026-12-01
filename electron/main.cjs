const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { checkForUpdate, downloadUpdateAsset } = require('./updates.cjs');

const isDev = !app.isPackaged && (process.env.FOLIO_DEV || '').trim() === '1';
const isMac = process.platform === 'darwin';
const MD_EXTENSIONS = new Set(['.md', '.markdown', '.mdown', '.mkd', '.mdx', '.txt']);
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.vscode',
  '.idea',
  'dist',
  'build',
  'out',
  '__pycache__',
  '.next',
  '.nuxt',
  'release',
]);

let mainWindow = null;
let isQuittingConfirmed = false;
let fileWatcher = null;
let watchedFilePath = null;
let folderWatcher = null;
let watchedFolderPath = null;
let selfWriteGuard = new Map(); // filePath -> timestamp
let pendingInitialPath = extractPathFromArgv(process.argv);
let currentLanguage = 'en';
let downloadedUpdate = null; // { version, installerPath }
let activeUpdateDownload = null;

const IMAGE_MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

const MAIN_STRINGS = {
  'zh-CN': {
    openFileTitle: '打开 Markdown 文件',
    markdownFilter: 'Markdown 文档',
    textFilter: '文本文件',
    allFilesFilter: '所有文件',
    readFailed: '读取文件失败',
    writeFailed: '保存文件失败',
    saveAsTitle: '另存为 Markdown 文件',
    saveFailed: '保存失败',
    fileExists: '该文件名已存在',
    createFailed: '创建文件失败',
    openFolderTitle: '打开文档文件夹',
    folderNotFound: '文件夹不存在',
    exportHtmlTitle: '导出为独立 HTML',
    htmlFilter: 'HTML 网页',
    exportHtmlFailed: '导出 HTML 失败',
    exportPdfTitle: '导出为 PDF 文档',
    pdfFilter: 'PDF 文档',
    exportPdfFailed: '导出 PDF 失败',
    unsavedCloseTitle: '未保存的更改',
    unsavedCloseMessage: (count) =>
      count === 1 ? '当前有 1 篇文档尚未保存，退出前是否保存？' : `当前有 ${count} 篇文档尚未保存，退出前是否保存？`,
    btnSaveAndClose: '保存并退出',
    btnDiscardAndClose: '不保存退出',
    btnCancel: '取消',
    conflictOverwriteTitle: '外部修改冲突',
    conflictOverwriteMessage: (name) => `「${name}」在磁盘上已被外部程序修改。`,
    conflictOverwriteDetail: '继续保存将覆盖磁盘上的外部版本。你可以选择取消，然后在顶部横幅点击「重新加载」查看最新内容。',
    btnOverwrite: '覆盖磁盘文件',
    encodingSaveTitle: '转换文件编码确认',
    encodingSaveMessage: (name, enc) => `「${name}」原文件不是 UTF-8 编码（检测到 ${enc}）。`,
    encodingSaveDetail: '直接保存将会把原文件转为 UTF-8 编码写回磁盘。你可以选择「另存为 UTF-8」以保留原始旧编码文件。',
    btnSaveAsUtf8: '另存为 UTF-8',
    btnConvertAndSave: '转为 UTF-8 保存',
    missingFileTitle: '原文件已移动或删除',
    missingFileMessage: (name) => `「${name}」在磁盘上的原位置已不存在（可能被外部程序重命名或删除）。`,
    missingFileDetail: '是否要在原路径重新创建该文件？选择「取消」可改为另存为新路径。',
    btnRecreate: '重新创建并保存',
  },
  en: {
    openFileTitle: 'Open Markdown File',
    markdownFilter: 'Markdown Documents',
    textFilter: 'Text Files',
    allFilesFilter: 'All Files',
    readFailed: 'Failed to read file',
    writeFailed: 'Failed to save file',
    saveAsTitle: 'Save As Markdown File',
    saveFailed: 'Failed to save file',
    fileExists: 'A file with this name already exists',
    createFailed: 'Failed to create file',
    openFolderTitle: 'Open Workspace Folder',
    folderNotFound: 'Folder does not exist',
    exportHtmlTitle: 'Export Standalone HTML',
    htmlFilter: 'HTML Document',
    exportHtmlFailed: 'Failed to export HTML',
    exportPdfTitle: 'Export as PDF',
    pdfFilter: 'PDF Document',
    exportPdfFailed: 'Failed to export PDF',
    unsavedCloseTitle: 'Unsaved Changes',
    unsavedCloseMessage: (count) =>
      count === 1
        ? 'You have 1 unsaved document. Save changes before closing?'
        : `You have ${count} unsaved documents. Save changes before closing?`,
    btnSaveAndClose: 'Save & Close',
    btnDiscardAndClose: "Don't Save",
    btnCancel: 'Cancel',
    conflictOverwriteTitle: 'External File Conflict',
    conflictOverwriteMessage: (name) => `"${name}" was modified externally on disk.`,
    conflictOverwriteDetail:
      'Saving now will overwrite the newer version on disk. You can cancel and click Reload in the banner to inspect the external changes.',
    btnOverwrite: 'Overwrite Disk File',
    encodingSaveTitle: 'Convert File Encoding',
    encodingSaveMessage: (name, enc) => `"${name}" is not UTF-8 encoded (detected ${enc}).`,
    encodingSaveDetail:
      'Saving directly will overwrite the original file as UTF-8. Choose "Save As UTF-8" to preserve the original legacy-encoded file.',
    btnSaveAsUtf8: 'Save As UTF-8',
    btnConvertAndSave: 'Save as UTF-8',
    missingFileTitle: 'Original File Moved or Deleted',
    missingFileMessage: (name) => `"${name}" no longer exists at its original disk path (it may have been renamed or deleted externally).`,
    missingFileDetail: 'Recreate the file at the original path? Choose Cancel if you prefer to Save As elsewhere.',
    btnRecreate: 'Recreate & Save',
  },
};

function getMainStrings() {
  return MAIN_STRINGS[currentLanguage] || MAIN_STRINGS.en;
}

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

/**
 * Atomic same-directory write (temp file -> fsync -> rename) so a mid-write crash or I/O error
 * can never truncate or corrupt an existing document on disk.
 */
async function atomicWriteFile(filePath, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf-8');
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(
    dir,
    `.${base}.folio-tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  );
  let handle = null;
  try {
    handle = await fs.promises.open(tmpPath, 'w');
    await handle.writeFile(buf);
    await handle.sync().catch(() => {});
    await handle.close();
    handle = null;
    await fs.promises.rename(tmpPath, filePath);
    return buf;
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Resolves a KaTeX font filename (e.g. KaTeX_Main-Regular-xxxx.woff2 or KaTeX_Main-Regular.woff2)
 * from the bundled dist/assets directory or node_modules/katex/dist/fonts.
 */
function findLocalFontFile(rawFontUrl) {
  const clean = rawFontUrl.split(/[?#]/)[0].replace(/^file:\/\/\/?/i, '').replace(/^https?:\/\/[^/]+/i, '');
  const baseName = path.basename(decodeURIComponent(clean));
  const candidates = [
    path.join(__dirname, '..', 'dist', clean.replace(/^\/+/, '')),
    path.join(__dirname, '..', 'dist', 'assets', baseName),
    path.join(__dirname, '..', 'node_modules', 'katex', 'dist', 'fonts', baseName),
  ];
  const unhashed = baseName.replace(/-[A-Za-z0-9_-]{6,12}(\.(?:woff2?|ttf))$/i, '$1');
  if (unhashed !== baseName) {
    candidates.push(path.join(__dirname, '..', 'node_modules', 'katex', 'dist', 'fonts', unhashed));
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Inlines bundled math fonts (preferring .woff2, falling back to .woff / .ttf) as Base64 data URIs
 * inside exported standalone HTML so ZERO local or host font paths remain.
 */
async function inlineExportFontsInHtml(html) {
  const fontFaceRegex = /@font-face\s*\{[^}]*\}/gi;
  const matches = Array.from(html.matchAll(fontFaceRegex));
  if (matches.length === 0) return html;

  const fontCache = new Map();
  const formatOrder = [
    { ext: 'woff2', mime: 'font/woff2', fmt: 'woff2' },
    { ext: 'woff', mime: 'font/woff', fmt: 'woff' },
    { ext: 'ttf', mime: 'font/ttf', fmt: 'truetype' },
  ];

  let result = html;
  for (const m of matches) {
    const block = m[0];
    if (!/url\(/i.test(block)) continue;

    // 1. If Vite already inlined the woff2 as a data URI, keep just that woff2 data URI and drop trailing .woff/.ttf URLs
    const existingDataWoff2 = block.match(/url\(\s*["']?(data:font\/woff2;base64,[A-Za-z0-9+/=]+)["']?\s*\)/i);
    if (existingDataWoff2) {
      const updatedBlock = block.replace(
        /src\s*:(?:[^;}(]|\([^)]*\))+;?/gi,
        `src:url(${existingDataWoff2[1]}) format("woff2");`
      );
      result = result.replace(block, updatedBlock);
      continue;
    }

    // 2. Otherwise pick highest-priority local font URL (woff2 -> woff -> ttf) and inline as Base64
    let chosen = null;
    for (const spec of formatOrder) {
      const re = new RegExp(`url\\(\\s*["']?([^)"']+\\.${spec.ext}(?:\\?[^)"']*)?)["']?\\s*\\)`, 'i');
      const fm = block.match(re);
      if (fm && !fm[1].startsWith('data:')) {
        chosen = { rawUrl: fm[1], ...spec };
        break;
      }
    }
    if (!chosen) continue;

    const cacheKey = `${chosen.ext}:${chosen.rawUrl}`;
    let dataUri = fontCache.get(cacheKey);
    if (dataUri === undefined) {
      const localFontPath = findLocalFontFile(chosen.rawUrl);
      if (localFontPath) {
        try {
          const buf = await fs.promises.readFile(localFontPath);
          dataUri = `data:${chosen.mime};base64,${buf.toString('base64')}`;
        } catch {
          dataUri = null;
        }
      } else {
        dataUri = null;
      }
      fontCache.set(cacheKey, dataUri);
    }

    if (dataUri) {
      const updatedBlock = block.replace(
        /src\s*:(?:[^;}(]|\([^)]*\))+;?/gi,
        `src:url(${dataUri}) format("${chosen.fmt}");`
      );
      result = result.replace(block, updatedBlock);
    }
  }

  return result;
}

/**
 * Convert local folio-file:// and file:/// <img src="..."> URLs in exported HTML
 * into self-contained Base64 data URIs so the standalone .html file renders images
 * cleanly on any computer without broken local paths.
 */
async function inlineLocalImagesInHtml(html) {
  const imgSrcRegex = /(<img\b[^>]*?\bsrc=["'])((?:folio-file:\/\/local\?path=|file:\/\/\/?)[^"']+)(["'])/gi;
  const matches = Array.from(html.matchAll(imgSrcRegex));
  if (matches.length === 0) return html;

  const replacementCache = new Map();

  for (const m of matches) {
    const rawUrl = m[2];
    if (replacementCache.has(rawUrl)) continue;

    let localPath = null;
    try {
      if (rawUrl.startsWith('folio-file://local?path=')) {
        const decodedParam = rawUrl.slice('folio-file://local?path='.length).replace(/&amp;/g, '&');
        localPath = path.normalize(decodeURIComponent(decodedParam));
      } else if (/^file:\/\//i.test(rawUrl)) {
        let p = decodeURIComponent(rawUrl.replace(/^file:\/\//i, ''));
        if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
        localPath = path.normalize(p);
      }
    } catch {
      localPath = null;
    }

    if (!localPath) continue;
    const ext = path.extname(localPath).toLowerCase();
    const mime = IMAGE_MIME_TYPES[ext];
    if (!mime) continue;

    try {
      const buf = await fs.promises.readFile(localPath);
      replacementCache.set(rawUrl, `data:${mime};base64,${buf.toString('base64')}`);
    } catch {
      // If file is missing or unreadable, leave src unchanged
    }
  }

  if (replacementCache.size === 0) return html;
  return html.replace(imgSrcRegex, (full, prefix, rawUrl, suffix) => {
    const dataUri = replacementCache.get(rawUrl);
    return dataUri ? `${prefix}${dataUri}${suffix}` : full;
  });
}

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.ico',
  '.avif',
  '.mp4',
  '.webm',
  '.mp3',
  '.wav',
  '.ogg',
]);

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'folio-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
    },
  },
]);

function extractPathFromArgv(argv) {
  const args = app.isPackaged ? argv.slice(1) : argv.slice(2);
  for (const arg of args) {
    if (!arg || arg.startsWith('-')) continue;
    try {
      const resolved = path.resolve(arg);
      if (fs.existsSync(resolved)) {
        const stat = fs.statSync(resolved);
        if (stat.isDirectory()) return resolved;
        if (stat.isFile() && MD_EXTENSIONS.has(path.extname(resolved).toLowerCase())) {
          return resolved;
        }
      }
    } catch {
      // ignore invalid paths
    }
  }
  return null;
}

const ZH_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

async function buildFolderTree(dirPath, depth = 0, maxDepth = 16) {
  if (depth > maxDepth) return [];
  let entries;
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const folderEntries = [];
  const files = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.isDirectory()) continue;
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;

    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      folderEntries.push({ name: entry.name, fullPath });
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (MD_EXTENSIONS.has(ext)) {
        files.push({
          name: entry.name,
          path: fullPath,
          type: 'file',
          ext,
        });
      }
    }
  }

  const resolvedFolders = await Promise.all(
    folderEntries.map(async ({ name, fullPath }) => {
      const children = await buildFolderTree(fullPath, depth + 1, maxDepth);
      if (children.length === 0) return null;
      return {
        name,
        path: fullPath,
        type: 'folder',
        children,
      };
    })
  );

  const folders = resolvedFolders.filter(Boolean);
  folders.sort((a, b) => ZH_COLLATOR.compare(a.name, b.name));
  files.sort((a, b) => ZH_COLLATOR.compare(a.name, b.name));

  return [...folders, ...files];
}

function stopFileWatcher() {
  if (fileWatcher) {
    try {
      fileWatcher.close();
    } catch {}
    fileWatcher = null;
    watchedFilePath = null;
  }
}

function stopFolderWatcher() {
  if (folderWatcher) {
    try {
      folderWatcher.close();
    } catch {}
    folderWatcher = null;
    watchedFolderPath = null;
  }
}

function buildMacApplicationMenu() {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ]);
}

function createWindow() {
  if (isMac) {
    Menu.setApplicationMenu(buildMacApplicationMenu());
  } else {
    Menu.setApplicationMenu(null);
  }
  isQuittingConfirmed = false;

  const iconPath = path.join(__dirname, '..', 'build', isMac ? 'icon-mac.png' : 'icon.png');

  const windowOptions = {
    width: 1320,
    height: 860,
    minWidth: 780,
    minHeight: 540,
    backgroundColor: '#FAF9F5',
    title: 'Folio',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 15 } }
      : {
          titleBarOverlay: {
            color: '#FAF9F5',
            symbolColor: '#3D3929',
            height: 44,
          },
        }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  };

  mainWindow = new BrowserWindow(windowOptions);

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    if (isQuittingConfirmed || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.webContents.isCrashed()) return;
    event.preventDefault();
    mainWindow.webContents.send('app:request-close');
  });

  mainWindow.on('closed', () => {
    isQuittingConfirmed = false;
    stopFileWatcher();
    stopFolderWatcher();
    mainWindow = null;
  });
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  // Handle Finder double-click / "Open With" / Dock drag on macOS
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (!filePath) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      mainWindow.webContents.send('app:open-path', filePath);
    } else {
      pendingInitialPath = filePath;
    }
  });

  app.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const target = extractPathFromArgv(argv);
      if (target) {
        mainWindow.webContents.send('app:open-path', target);
      }
    }
  });

  app.whenReady().then(() => {
    currentLanguage = (app.getLocale() || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';

    protocol.handle('folio-file', (request) => {
      try {
        const parsed = new URL(request.url);
        const filePath = parsed.searchParams.get('path');
        if (!filePath) return new Response('Missing path', { status: 400 });
        const normalized = path.normalize(filePath);
        const ext = path.extname(normalized).toLowerCase();
        if (!ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
          return new Response('Forbidden file type', { status: 403 });
        }
        if (!fs.existsSync(normalized)) {
          return new Response('Not found', { status: 404 });
        }
        return net.fetch(pathToFileURL(normalized).href);
      } catch (err) {
        return new Response('Bad request', { status: 400 });
      }
    });

    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ================= IPC HANDLERS =================

ipcMain.handle('app:get-initial-path', () => {
  const p = pendingInitialPath;
  pendingInitialPath = null;
  return p;
});

ipcMain.handle('app:check-for-update', () => checkForUpdate(net.fetch, app.getVersion()));

ipcMain.handle('app:download-update', async (_event, updateInfo) => {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'In-app installer is only supported on Windows' };
  }
  if (activeUpdateDownload) {
    return activeUpdateDownload;
  }
  activeUpdateDownload = downloadUpdateAsset(net.fetch, updateInfo, {
    onProgress: (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('app:update-progress', progress);
      }
    },
  }).then((result) => {
    if (result.ok && result.installerPath) {
      downloadedUpdate = { version: result.version, installerPath: result.installerPath };
    }
    return result;
  }).finally(() => {
    activeUpdateDownload = null;
  });
  return activeUpdateDownload;
});

ipcMain.handle('app:install-update', async () => {
  if (process.platform !== 'win32' || !downloadedUpdate?.installerPath) {
    return { ok: false, error: 'No downloaded update ready' };
  }
  const installerPath = downloadedUpdate.installerPath;
  if (!fs.existsSync(installerPath)) {
    downloadedUpdate = null;
    return { ok: false, error: 'Downloaded installer no longer exists' };
  }
  try {
    const child = spawn(installerPath, ['--updated', '--force-run', '/S'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    isQuittingConfirmed = true;
    setTimeout(() => {
      app.quit();
    }, 150);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message || 'Failed to launch installer' };
  }
});

ipcMain.handle('window:set-theme-overlay', (_event, { color, symbolColor }) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.setBackgroundColor(color);
    if (!isMac && typeof mainWindow.setTitleBarOverlay === 'function') {
      mainWindow.setTitleBarOverlay({
        color,
        symbolColor,
        height: 44,
      });
    }
  } catch {
    // ignore on platforms without overlay
  }
});

ipcMain.handle('shell:open-external', async (_event, url) => {
  if (typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('mailto:'))) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

ipcMain.handle('shell:open-path', async (_event, targetPath) => {
  if (typeof targetPath !== 'string' || !targetPath) return false;
  try {
    const normalized = path.normalize(targetPath);
    if (!fs.existsSync(normalized) || !fs.statSync(normalized).isFile()) return false;
    const err = await shell.openPath(normalized);
    return err === '';
  } catch {
    return false;
  }
});

ipcMain.handle('app:set-language', (_event, language) => {
  if (language === 'zh-CN' || language === 'en') {
    currentLanguage = language;
  }
});

ipcMain.handle('app:confirm-close', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  isQuittingConfirmed = true;
  mainWindow.close();
});

ipcMain.handle('dialog:confirm-unsaved-close', async (_event, titles) => {
  if (!mainWindow || mainWindow.isDestroyed()) return 'cancel';
  const t = getMainStrings();
  const list = Array.isArray(titles) ? titles : [];
  const detail =
    list.length > 0
      ? list.slice(0, 8).map((name) => `• ${name}`).join('\n') + (list.length > 8 ? '\n…' : '')
      : '';
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: t.unsavedCloseTitle,
    message: t.unsavedCloseMessage(list.length || 1),
    detail,
    buttons: [t.btnSaveAndClose, t.btnDiscardAndClose, t.btnCancel],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (response === 0) return 'save';
  if (response === 1) return 'discard';
  return 'cancel';
});

ipcMain.handle('dialog:confirm-overwrite-conflict', async (_event, title) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const t = getMainStrings();
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: t.conflictOverwriteTitle,
    message: t.conflictOverwriteMessage(String(title || 'document')),
    detail: t.conflictOverwriteDetail,
    buttons: [t.btnCancel, t.btnOverwrite],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
});

ipcMain.handle('dialog:confirm-encoding-save', async (_event, { title, encoding }) => {
  if (!mainWindow || mainWindow.isDestroyed()) return 'cancel';
  const t = getMainStrings();
  const label =
    encoding === 'gb18030'
      ? 'GBK / GB18030'
      : encoding === 'utf-16le'
        ? 'UTF-16 LE'
        : encoding === 'utf-16be'
          ? 'UTF-16 BE'
          : String(encoding || 'non-UTF-8');
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: t.encodingSaveTitle,
    message: t.encodingSaveMessage(String(title || 'document'), label),
    detail: t.encodingSaveDetail,
    buttons: [t.btnSaveAsUtf8, t.btnConvertAndSave, t.btnCancel],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (response === 0) return 'save-as';
  if (response === 1) return 'utf8';
  return 'cancel';
});

ipcMain.handle('dialog:confirm-missing-file', async (_event, title) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const t = getMainStrings();
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: t.missingFileTitle,
    message: t.missingFileMessage(String(title || 'document')),
    detail: t.missingFileDetail,
    buttons: [t.btnCancel, t.btnRecreate],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
});

ipcMain.handle('file:open-dialog', async () => {
  if (!mainWindow) return null;
  const t = getMainStrings();
  const result = await dialog.showOpenDialog(mainWindow, {
    title: t.openFileTitle,
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: t.markdownFilter, extensions: ['md', 'markdown', 'mdown', 'mkd', 'mdx'] },
      { name: t.textFilter, extensions: ['txt'] },
      { name: t.allFilesFilter, extensions: ['*'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths;
});

ipcMain.handle('file:read', async (_event, filePath) => {
  try {
    const rawBuf = await fs.promises.readFile(filePath);
    const decoded = decodeFileBuffer(rawBuf);
    const stat = await fs.promises.stat(filePath);
    return {
      ok: true,
      filePath,
      name: path.basename(filePath),
      dir: path.dirname(filePath),
      content: decoded.content,
      encoding: decoded.encoding,
      lineEnding: decoded.lineEnding,
      hasBom: decoded.hasBom,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
  } catch (err) {
    return { ok: false, error: err.message || getMainStrings().readFailed };
  }
});

ipcMain.handle(
  'file:write',
  async (
    _event,
    {
      filePath,
      content,
      lineEnding,
      hasBom,
      expectedMtimeMs,
      expectedSavedContent,
      expectedEncoding,
      expectedExists,
      confirmedDiskContent,
      confirmedDiskEncoding,
      force,
    }
  ) => {
    try {
      const normalizedContent = String(content ?? '').replace(/\r\n/g, '\n');
      const normalizedExpected =
        typeof expectedSavedContent === 'string'
          ? expectedSavedContent.replace(/\r\n/g, '\n')
          : undefined;
      const existsOnDisk = fs.existsSync(filePath);

      if (!force && expectedExists && !existsOnDisk) {
        return { ok: false, missingOnDisk: true };
      }

      if (existsOnDisk) {
        const existingStat = await fs.promises.stat(filePath);
        const rawBuf = await fs.promises.readFile(filePath);
        const diskDecoded = decodeFileBuffer(rawBuf);

        if (!force) {
          // Catch silent background UTF-8 -> legacy encoding conversion even if decoded text is unchanged
          if (
            expectedEncoding &&
            diskDecoded.encoding !== expectedEncoding &&
            diskDecoded.encoding !== 'utf-8'
          ) {
            return {
              ok: false,
              encodingChanged: true,
              diskEncoding: diskDecoded.encoding,
              diskContent: diskDecoded.content,
              diskLineEnding: diskDecoded.lineEnding,
              diskHasBom: diskDecoded.hasBom,
              diskMtimeMs: existingStat.mtimeMs,
            };
          }

          if (typeof normalizedExpected === 'string') {
            if (diskDecoded.content !== normalizedExpected && diskDecoded.content !== normalizedContent) {
              return {
                ok: false,
                conflict: true,
                diskContent: diskDecoded.content,
                diskEncoding: diskDecoded.encoding,
                diskLineEnding: diskDecoded.lineEnding,
                diskHasBom: diskDecoded.hasBom,
                diskMtimeMs: existingStat.mtimeMs,
              };
            }
          } else if (
            typeof expectedMtimeMs === 'number' &&
            Math.abs(existingStat.mtimeMs - expectedMtimeMs) > 0
          ) {
            if (diskDecoded.content !== normalizedContent) {
              return {
                ok: false,
                conflict: true,
                diskContent: diskDecoded.content,
                diskEncoding: diskDecoded.encoding,
                diskLineEnding: diskDecoded.lineEnding,
                diskHasBom: diskDecoded.hasBom,
                diskMtimeMs: existingStat.mtimeMs,
              };
            }
          }
        } else if (typeof confirmedDiskContent === 'string') {
          // Re-verify disk didn't change a second time while the user was deciding in the conflict modal
          const normalizedConfirmed = confirmedDiskContent.replace(/\r\n/g, '\n');
          const encMismatch =
            confirmedDiskEncoding && diskDecoded.encoding !== confirmedDiskEncoding;
          if (diskDecoded.content !== normalizedConfirmed || encMismatch) {
            return {
              ok: false,
              conflict: true,
              diskContent: diskDecoded.content,
              diskEncoding: diskDecoded.encoding,
              diskLineEnding: diskDecoded.lineEnding,
              diskHasBom: diskDecoded.hasBom,
              diskMtimeMs: existingStat.mtimeMs,
            };
          }
        }
      }

      const outBuf = encodeUtf8Buffer(normalizedContent, lineEnding || '\n', Boolean(hasBom));
      selfWriteGuard.set(filePath, { ts: Date.now(), hash: hashBuffer(outBuf) });
      await atomicWriteFile(filePath, outBuf);
      const stat = await fs.promises.stat(filePath);
      return { ok: true, filePath, mtimeMs: stat.mtimeMs };
    } catch (err) {
      return { ok: false, error: err.message || getMainStrings().writeFailed };
    }
  }
);

ipcMain.handle('file:save-as-dialog', async (_event, { defaultName, content, lineEnding, hasBom }) => {
  if (!mainWindow) return { ok: false, canceled: true };
  const t = getMainStrings();
  const result = await dialog.showSaveDialog(mainWindow, {
    title: t.saveAsTitle,
    defaultPath: defaultName || 'untitled.md',
    filters: [
      { name: t.markdownFilter, extensions: ['md'] },
      { name: t.allFilesFilter, extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }
  try {
    const outBuf = encodeUtf8Buffer(content, lineEnding || '\n', Boolean(hasBom));
    selfWriteGuard.set(result.filePath, { ts: Date.now(), hash: hashBuffer(outBuf) });
    await atomicWriteFile(result.filePath, outBuf);
    const stat = await fs.promises.stat(result.filePath);
    return {
      ok: true,
      filePath: result.filePath,
      name: path.basename(result.filePath),
      dir: path.dirname(result.filePath),
      mtimeMs: stat.mtimeMs,
    };
  } catch (err) {
    return { ok: false, error: err.message || t.saveFailed };
  }
});

ipcMain.handle('file:create-in-folder', async (_event, { folderPath, fileName, initialContent }) => {
  const t = getMainStrings();
  try {
    const cleanName = fileName.trim().endsWith('.md') ? fileName.trim() : `${fileName.trim()}.md`;
    const targetPath = path.join(folderPath, cleanName);
    if (fs.existsSync(targetPath)) {
      return { ok: false, error: t.fileExists };
    }
    const content = initialContent ?? `# ${path.basename(cleanName, path.extname(cleanName))}\n\n`;
    await fs.promises.writeFile(targetPath, content, 'utf-8');
    return {
      ok: true,
      filePath: targetPath,
      name: cleanName,
      content,
    };
  } catch (err) {
    return { ok: false, error: err.message || t.createFailed };
  }
});

ipcMain.handle('file:reveal-in-explorer', async (_event, targetPath) => {
  if (targetPath && fs.existsSync(targetPath)) {
    shell.showItemInFolder(targetPath);
    return true;
  }
  return false;
});

ipcMain.handle('folder:open-dialog', async () => {
  if (!mainWindow) return null;
  const t = getMainStrings();
  const result = await dialog.showOpenDialog(mainWindow, {
    title: t.openFolderTitle,
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const folderPath = result.filePaths[0];
  return {
    folderPath,
    name: path.basename(folderPath),
    tree: await buildFolderTree(folderPath),
  };
});

ipcMain.handle('folder:read-tree', async (_event, folderPath) => {
  try {
    if (!fs.existsSync(folderPath)) return { ok: false, error: getMainStrings().folderNotFound };
    return {
      ok: true,
      folderPath,
      name: path.basename(folderPath),
      tree: await buildFolderTree(folderPath),
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('path:stat', async (_event, targetPath) => {
  try {
    const stat = await fs.promises.stat(targetPath);
    return {
      ok: true,
      isDirectory: stat.isDirectory(),
      isFile: stat.isFile(),
      ext: path.extname(targetPath).toLowerCase(),
    };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle('watch:file', async (_event, filePath) => {
  if (watchedFilePath === filePath && fileWatcher) return true;
  stopFileWatcher();
  if (!filePath || !fs.existsSync(filePath)) return false;

  watchedFilePath = filePath;
  let timer = null;
  try {
    fileWatcher = fs.watch(filePath, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const rawBuf = await fs.promises.readFile(filePath);
          const lastSelf = selfWriteGuard.get(filePath);
          if (lastSelf && Date.now() - lastSelf.ts < 1500 && hashBuffer(rawBuf) === lastSelf.hash) {
            return;
          }
          const decoded = decodeFileBuffer(rawBuf);
          const stat = await fs.promises.stat(filePath);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('file:external-change', {
              filePath,
              content: decoded.content,
              encoding: decoded.encoding,
              lineEnding: decoded.lineEnding,
              hasBom: decoded.hasBom,
              mtimeMs: stat.mtimeMs,
            });
          }
        } catch {
          // file may have been deleted or locked momentarily
        }
      }, 220);
    });
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('watch:folder', async (_event, folderPath) => {
  if (watchedFolderPath === folderPath && folderWatcher) return true;
  stopFolderWatcher();
  if (!folderPath || !fs.existsSync(folderPath)) return false;

  watchedFolderPath = folderPath;
  let timer = null;
  try {
    folderWatcher = fs.watch(folderPath, { recursive: true }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        const tree = await buildFolderTree(folderPath);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('folder:changed', {
            folderPath,
            tree,
          });
        }
      }, 450);
    });
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('export:html', async (_event, { html, defaultName }) => {
  if (!mainWindow) return { ok: false, canceled: true };
  const t = getMainStrings();
  const result = await dialog.showSaveDialog(mainWindow, {
    title: t.exportHtmlTitle,
    defaultPath: (defaultName || 'document') + '.html',
    filters: [{ name: t.htmlFilter, extensions: ['html'] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }
  try {
    const withImages = await inlineLocalImagesInHtml(html);
    const standaloneHtml = await inlineExportFontsInHtml(withImages);
    await atomicWriteFile(result.filePath, Buffer.from(standaloneHtml, 'utf-8'));
    return { ok: true, filePath: result.filePath };
  } catch (err) {
    return { ok: false, error: err.message || t.exportHtmlFailed };
  }
});

ipcMain.handle('export:pdf', async (_event, { html, defaultName }) => {
  if (!mainWindow) return { ok: false, canceled: true };
  const t = getMainStrings();
  const saveResult = await dialog.showSaveDialog(mainWindow, {
    title: t.exportPdfTitle,
    defaultPath: (defaultName || 'document') + '.pdf',
    filters: [{ name: t.pdfFilter, extensions: ['pdf'] }],
  });
  if (saveResult.canceled || !saveResult.filePath) {
    return { ok: false, canceled: true };
  }

  const tmpPath = path.join(os.tmpdir(), `folio-export-${Date.now()}.html`);
  const useLandscape = /data-pdf-landscape="true"/i.test(html);
  let printWin = null;
  try {
    await fs.promises.writeFile(tmpPath, html, 'utf-8');
    printWin = new BrowserWindow({
      show: false,
      width: useLandscape ? 1123 : 960,
      height: useLandscape ? 794 : 1200,
      webPreferences: {
        sandbox: false,
        webSecurity: false,
      },
    });
    await printWin.loadFile(tmpPath);
    await printWin.webContents.executeJavaScript('document.fonts ? document.fonts.ready : Promise.resolve()');
    await new Promise((r) => setTimeout(r, 250));

    const pdfBuffer = await printWin.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: useLandscape,
      margins: {
        top: 0.4,
        bottom: 0.4,
        left: 0.4,
        right: 0.4,
      },
    });

    await atomicWriteFile(saveResult.filePath, pdfBuffer);
    return { ok: true, filePath: saveResult.filePath };
  } catch (err) {
    return { ok: false, error: err.message || t.exportPdfFailed };
  } finally {
    if (printWin && !printWin.isDestroyed()) {
      printWin.close();
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
});
