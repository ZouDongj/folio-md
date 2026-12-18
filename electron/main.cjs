const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu, screen, globalShortcut, session } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { pathToFileURL, fileURLToPath } = require('url');
const { checkForUpdate, downloadUpdateAsset } = require('./updates.cjs');
const { buildFolderTree: buildWorkspaceFolderTree, searchFolderContent } = require('./folderSearch.cjs');
const { isAllowedExportUrl, hardenExportHtmlForWindow } = require('./exportSecurity.cjs');
const { saveImageAsset } = require('./imageStore.cjs');
const {
  validateAttachmentDir,
  loadAttachmentDirSync,
  saveAttachmentDirSync,
  clearAttachmentDirSync,
} = require('./attachmentConfig.cjs');
const {
  decodeFileBuffer,
  encodeUtf8Buffer,
  hashBuffer,
  atomicWriteFile,
} = require('./fileCodec.cjs');
const {
  inlineExportFontsInHtml,
  inlineLocalImagesInHtml,
} = require('./exportAssets.cjs');
const {
  IMAGE_PICKER_EXTENSIONS,
  MEDIA_EXTENSIONS,
  isUncPath,
  isExecutableOrScriptPath,
  resolveContainedPath,
} = require('./mediaTypes.cjs');
const {
  isAllowedExternalUrl,
  createMediaAuthorizer,
  isAllowedAppNavigationUrl: checkAllowedAppNavigationUrl,
  extractPathsFromArgv: extractCliPathsFromArgv,
  validateCreateFileInFolder,
  shouldIgnoreFolderWatchEvent: checkIgnoreFolderWatchEvent,
} = require('./mainSecurity.cjs');
const {
  listInstalledThemes,
  installThemeFromFile,
  removeInstalledTheme,
  seedStarterThemes,
  isThemePackagePath,
} = require('./themeStore.cjs');
const {
  PIN_COLLAPSED_HEIGHT,
  clampPinOpacity,
  clampPinBounds,
  loadPinStateSync,
  addExcerptToState,
  removeExcerptFromState,
  clearPinState,
} = require('./pinStore.cjs');

const isDev = !app.isPackaged && (process.env.FOLIO_DEV || '').trim() === '1';
const isMac = process.platform === 'darwin';
const realpathSyncNative =
  typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;

// Isolate dev userData before acquiring the single-instance lock so local dev sessions
// never collide with or mutate the user's installed Folio instance and profile.
if (isDev && !process.argv.some((arg) => /^--user-data-dir(?:=|$)/.test(arg))) {
  app.setPath('userData', path.join(app.getPath('appData'), 'folio-md-dev'));
}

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
const APP_DIST_DIR = path.resolve(__dirname, '..', 'dist');
const APP_INDEX_PATH = path.join(APP_DIST_DIR, 'index.html');
const DEV_SERVER_ORIGIN = 'http://localhost:5173';

let mainWindow = null;
let pinWindow = null;
let pinState = null;
let pinAppearance = {
  theme: 'claude-light',
  fontStyle: 'editorial',
  customFontFamily: '',
  fontFallbackChain: [],
  codeFontFamily: '',
  codeFontFallbackChain: [],
  fontSize: 15,
  language: 'en',
};
let isAppQuitting = false;
let isQuittingConfirmed = false;
let mainWindowLoadFailed = false;
let closeFallbackTimer = null;
let closeGuardAcknowledged = false;
let activeCloseDialogs = 0;
let activeSaveWrites = 0;
let isDestroyingPinWindow = false;
let isUpdatingPinBounds = false;
let fileWatcher = null;
let fileWatchTimer = null;
let watchedFilePath = null;
let folderWatcher = null;
let folderWatchTimer = null;
let watchedFolderPath = null;
let selfWriteGuard = new Map(); // filePath -> { ts, hash }
let pendingInitialPaths = [];
let rendererReadyForPaths = false;
let currentLanguage = 'en';
let lastVerifiedUpdate = null;
let downloadedUpdate = null; // { version, installerPath }
let activeUpdateDownload = null;
let pinPersistTimer = null;
let pinPersistChain = Promise.resolve();
let exportSessionConfigured = false;
let starterThemesSeeded = false;
let configuredAttachmentDir = null;
let attachmentDirLoaded = false;

const mediaAuthorizer = createMediaAuthorizer();
const activeExportTempFiles = new Set();

const MAIN_STRINGS = {
  'zh-CN': {
    openFileTitle: '打开 Markdown 文件',
    markdownFilter: 'Markdown 文档',
    textFilter: '文本文件',
    allFilesFilter: '所有文件',
    readFailed: '读取文件失败',
    writeFailed: '保存文件失败',
    saveAsTitle: '另存为 Markdown 文件',
    fileExists: '该文件名已存在',
    createFailed: '创建文件失败',
    invalidFileName: '文件名包含非法路径',
    openFolderTitle: '打开文档文件夹',
    folderNotFound: '文件夹不存在',
    exportHtmlTitle: '导出为独立 HTML',
    htmlFilter: 'HTML 网页',
    exportHtmlFailed: '导出 HTML 失败',
    exportPdfTitle: '导出为 PDF 文档',
    pdfFilter: 'PDF 文档',
    exportPdfFailed: '导出 PDF 失败',
    exportPngTitle: '导出为 PNG 长图',
    pngFilter: 'PNG 图片',
    exportPngFailed: '导出 PNG 长图失败',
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
    saveBeforeImageTitle: '请先保存文档',
    saveBeforeImageMessage: '插入本地图片前，需要先保存当前文档。',
    saveBeforeImageDetail: '保存后，Folio 会将粘贴或拖入的图片自动存入文档同级的 assets 目录；也可以在「设置 → 通用」中指定固定附件目录实现无感粘贴。',
    btnSaveNow: '保存文档',
    pickImageTitle: '选择要插入的图片',
    imageFilter: '图片文件',
    pickAttachmentDirTitle: '选择默认图片与附件目录',
    invalidAttachmentDir: '不能使用根目录、用户主目录、临时目录或网络路径作为附件目录，请选择具体的本地子文件夹。',
    openAttachmentDirFailed: '无法打开附件目录，请确认目录存在。',
    importThemeTitle: '导入 Folio 主题包',
    importThemeFilter: 'Folio 主题包',
    openExecTitle: '打开程序或脚本确认',
    openExecMessage: (name) => `确定要通过系统打开可执行文件或脚本「${name}」吗？`,
    openExecDetail: (fullPath) =>
      `目标路径：${fullPath}\n\n请仅在确认文档与目标文件可信的情况下继续运行。`,
    btnOpenExec: '仍然打开',
  },
  en: {
    openFileTitle: 'Open Markdown File',
    markdownFilter: 'Markdown Documents',
    textFilter: 'Text Files',
    allFilesFilter: 'All Files',
    readFailed: 'Failed to read file',
    writeFailed: 'Failed to save file',
    saveAsTitle: 'Save As Markdown File',
    fileExists: 'A file with this name already exists',
    createFailed: 'Failed to create file',
    invalidFileName: 'File name contains an invalid path',
    openFolderTitle: 'Open Workspace Folder',
    folderNotFound: 'Folder does not exist',
    exportHtmlTitle: 'Export Standalone HTML',
    htmlFilter: 'HTML Document',
    exportHtmlFailed: 'Failed to export HTML',
    exportPdfTitle: 'Export as PDF',
    pdfFilter: 'PDF Document',
    exportPdfFailed: 'Failed to export PDF',
    exportPngTitle: 'Export as PNG Image',
    pngFilter: 'PNG Image',
    exportPngFailed: 'Failed to export PNG image',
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
    saveBeforeImageTitle: 'Save Document First',
    saveBeforeImageMessage: 'Please save this document before inserting local images.',
    saveBeforeImageDetail: 'Once saved, Folio stores pasted or dropped images in an assets folder next to the document. You can also set a default attachment folder in Settings -> General to paste directly without saving.',
    btnSaveNow: 'Save Document',
    pickImageTitle: 'Insert Image',
    imageFilter: 'Image Files',
    pickAttachmentDirTitle: 'Choose Default Image & Attachment Folder',
    invalidAttachmentDir: 'Cannot use a drive root, user home, temp folder, or network path as the attachment folder. Please choose a specific local subfolder.',
    openAttachmentDirFailed: 'Unable to open the attachment folder. Please check that it exists.',
    importThemeTitle: 'Import Folio Theme Package',
    importThemeFilter: 'Folio Theme Package',
    openExecTitle: 'Confirm Opening Program or Script',
    openExecMessage: (name) => `Open executable or script "${name}" with the system handler?`,
    openExecDetail: (fullPath) =>
      `Target path: ${fullPath}\n\nOnly continue if you trust both the document and this file.`,
    btnOpenExec: 'Open Anyway',
  },
};

function getMainStrings() {
  return MAIN_STRINGS[currentLanguage] || MAIN_STRINGS.en;
}

function getAppIconPath() {
  const iconPath = path.join(__dirname, '..', 'build', isMac ? 'icon-mac.png' : 'icon.png');
  return fs.existsSync(iconPath) ? iconPath : undefined;
}

function getAttachmentConfigPath() {
  return path.join(app.getPath('userData'), 'folio-attachments.json');
}

function getConfiguredAttachmentDir() {
  if (!attachmentDirLoaded) {
    attachmentDirLoaded = true;
    configuredAttachmentDir = loadAttachmentDirSync(getAttachmentConfigPath(), {
      isBroadSystemDir: mediaAuthorizer.isBroadSystemDir,
    });
    mediaAuthorizer.setAttachmentRoot(configuredAttachmentDir);
  }
  return configuredAttachmentDir;
}

function authorizeMediaRoot(dirPath) {
  mediaAuthorizer.authorizeRoot(dirPath);
}

function authorizeDocumentDir(filePath) {
  mediaAuthorizer.authorizeDocumentDir(filePath);
}

function isAuthorizedMediaPath(candidatePath) {
  authorizeMediaRoot(getThemesRootDir());
  getConfiguredAttachmentDir();
  return mediaAuthorizer.isAuthorizedPath(candidatePath);
}

function isAllowedAppNavigationUrl(rawUrl) {
  return checkAllowedAppNavigationUrl(rawUrl, {
    isDev,
    devServerOrigin: DEV_SERVER_ORIGIN,
    appIndexPath: APP_INDEX_PATH,
  });
}

function attachWindowNavigationGuards(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      Promise.resolve(shell.openExternal(url.trim())).catch(() => {});
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedAppNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'folio-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
    },
  },
]);

function extractPathsFromArgv(argv, cwd = process.cwd()) {
  return extractCliPathsFromArgv(argv, cwd, {
    isPackaged: app.isPackaged,
    mdExtensions: MD_EXTENSIONS,
    isThemePackagePath,
  });
}

function queueOrDeliverPath(targetPath) {
  if (!targetPath || isUncPath(targetPath)) return;
  const resolved = path.resolve(targetPath);
  if (isUncPath(resolved)) return;
  try {
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) authorizeMediaRoot(resolved);
    else if (stat.isFile()) authorizeDocumentDir(resolved);
  } catch {
    // ignore stat errors
  }

  if (rendererReadyForPaths && mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    mainWindow.webContents.send('app:open-path', resolved);
    return;
  }
  pendingInitialPaths.push(resolved);
}

async function buildFolderTree(dirPath, depth = 0, maxDepth = 16) {
  return buildWorkspaceFolderTree(dirPath, {
    depth,
    maxDepth,
    ignoredDirs: IGNORED_DIRS,
    mdExtensions: MD_EXTENSIONS,
  });
}

function stopFileWatcher() {
  if (fileWatchTimer) {
    clearTimeout(fileWatchTimer);
    fileWatchTimer = null;
  }
  if (fileWatcher) {
    try {
      fileWatcher.close();
    } catch {}
    fileWatcher = null;
  }
  watchedFilePath = null;
}

function stopFolderWatcher() {
  if (folderWatchTimer) {
    clearTimeout(folderWatchTimer);
    folderWatchTimer = null;
  }
  if (folderWatcher) {
    try {
      folderWatcher.close();
    } catch {}
    folderWatcher = null;
  }
  watchedFolderPath = null;
}

function shouldIgnoreFolderWatchEvent(changedName) {
  return checkIgnoreFolderWatchEvent(changedName, IGNORED_DIRS);
}

function pruneSelfWriteGuard() {
  const now = Date.now();
  for (const [k, entry] of selfWriteGuard.entries()) {
    if (now - entry.ts > 15000) {
      selfWriteGuard.delete(k);
    }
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

function clearCloseFallbackTimer() {
  if (closeFallbackTimer) {
    clearTimeout(closeFallbackTimer);
    closeFallbackTimer = null;
  }
}

function acknowledgeCloseGuard() {
  clearCloseFallbackTimer();
  closeGuardAcknowledged = true;
}

function waitForDetachedChildSpawn(child) {
  return new Promise((resolve) => {
    let settled = false;
    const onSpawn = () => {
      if (settled) return;
      settled = true;
      child.removeListener('error', onError);
      // Keep a no-op error listener post-spawn so any late child process error never crashes main
      child.on('error', () => {});
      resolve({ ok: true });
    };
    const onError = (err) => {
      if (settled) return;
      settled = true;
      child.removeListener('spawn', onSpawn);
      resolve({ ok: false, error: (err && err.message) || 'Failed to launch installer' });
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
}

function createWindow() {
  if (isMac) {
    Menu.setApplicationMenu(buildMacApplicationMenu());
  } else {
    Menu.setApplicationMenu(null);
  }
  clearCloseFallbackTimer();
  isAppQuitting = false;
  isQuittingConfirmed = false;
  mainWindowLoadFailed = false;
  closeGuardAcknowledged = false;
  activeCloseDialogs = 0;
  activeSaveWrites = 0;
  rendererReadyForPaths = false;

  const windowOptions = {
    width: 1320,
    height: 860,
    minWidth: 780,
    minHeight: 540,
    backgroundColor: '#FAF9F5',
    title: 'Folio',
    icon: getAppIconPath(),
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
      sandbox: true,
      webSecurity: true,
    },
  };

  mainWindow = new BrowserWindow(windowOptions);

  if (isDev) {
    mainWindow.loadURL(DEV_SERVER_ORIGIN);
  } else {
    mainWindow.loadFile(APP_INDEX_PATH);
  }

  attachWindowNavigationGuards(mainWindow);

  mainWindow.webContents.on('did-start-navigation', (event, _url, isInPlace, isMainFrame) => {
    const mainFrame =
      typeof isMainFrame === 'boolean' ? isMainFrame : Boolean(event && event.isMainFrame);
    const sameDoc =
      typeof isInPlace === 'boolean' ? isInPlace : Boolean(event && event.isSameDocument);
    if (mainFrame && !sameDoc) {
      mainWindowLoadFailed = false;
      rendererReadyForPaths = false;
      closeGuardAcknowledged = false;
      clearCloseFallbackTimer();
    }
  });

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, _errorDescription, _validatedURL, isMainFrame) => {
      // Ignore ERR_ABORTED (-3) from cancelled/restarted navigations
      if (isMainFrame && errorCode !== -3) {
        mainWindowLoadFailed = true;
        rendererReadyForPaths = false;
        clearCloseFallbackTimer();
      }
    }
  );

  mainWindow.webContents.on('render-process-gone', () => {
    mainWindowLoadFailed = true;
    rendererReadyForPaths = false;
    clearCloseFallbackTimer();
  });

  mainWindow.on('close', (event) => {
    if (isQuittingConfirmed || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.webContents.isCrashed() || mainWindowLoadFailed || !rendererReadyForPaths) return;
    event.preventDefault();
    if (activeCloseDialogs > 0 || activeSaveWrites > 0 || closeFallbackTimer) return;
    closeGuardAcknowledged = false;
    const targetWin = mainWindow;
    closeFallbackTimer = setTimeout(() => {
      closeFallbackTimer = null;
      if (
        isQuittingConfirmed ||
        closeGuardAcknowledged ||
        activeCloseDialogs > 0 ||
        activeSaveWrites > 0 ||
        !targetWin ||
        targetWin.isDestroyed()
      ) {
        return;
      }
      // Renderer never acknowledged app:request-close (e.g. unmounted App / hung renderer);
      // release the close guard so the window never deadlocks.
      isQuittingConfirmed = true;
      targetWin.close();
    }, 350);
    try {
      targetWin.webContents.send('app:request-close');
    } catch {
      clearCloseFallbackTimer();
      isQuittingConfirmed = true;
      targetWin.close();
    }
  });

  mainWindow.on('closed', () => {
    clearCloseFallbackTimer();
    const shouldResumeQuit = isAppQuitting;
    isAppQuitting = false;
    isQuittingConfirmed = false;
    mainWindowLoadFailed = false;
    closeGuardAcknowledged = false;
    activeCloseDialogs = 0;
    activeSaveWrites = 0;
    rendererReadyForPaths = false;
    stopFileWatcher();
    stopFolderWatcher();
    destroyPinWindow();
    mainWindow = null;
    if (shouldResumeQuit && process.platform === 'darwin') {
      app.quit();
    }
  });
}

function getPinStorePath() {
  return path.join(app.getPath('userData'), 'folio-pins.json');
}

function getPinState() {
  if (!pinState) {
    pinState = loadPinStateSync(getPinStorePath());
    for (const item of pinState.items || []) {
      if (item && typeof item.sourceDirPath === 'string' && item.sourceDirPath) {
        authorizeMediaRoot(item.sourceDirPath);
      }
      if (item && typeof item.sourceFilePath === 'string' && item.sourceFilePath) {
        authorizeDocumentDir(item.sourceFilePath);
      }
    }
  }
  return pinState;
}

function getPinStateWithVisibility() {
  const state = getPinState();
  const visible = Boolean(
    pinWindow && !pinWindow.isDestroyed() && pinWindow.isVisible() && !pinWindow.isMinimized()
  );
  return { ...state, visible };
}

function persistPinState(immediate = false, { sync = false } = {}) {
  const writeNow = () => {
    pinPersistTimer = null;
    try {
      const storePath = getPinStorePath();
      const data = JSON.stringify(getPinState(), null, 2);
      if (sync) {
        fs.mkdirSync(path.dirname(storePath), { recursive: true });
        const tmpPath = path.join(
          path.dirname(storePath),
          `.folio-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
        );
        try {
          fs.writeFileSync(tmpPath, data, 'utf-8');
          fs.renameSync(tmpPath, storePath);
        } catch {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {}
        }
        return;
      }
      pinPersistChain = pinPersistChain
        .then(() => atomicWriteFile(storePath, Buffer.from(data, 'utf-8')))
        .catch(() => {});
    } catch {
      // ignore persistence errors
    }
  };
  if (pinPersistTimer) clearTimeout(pinPersistTimer);
  if (immediate) {
    writeNow();
  } else {
    pinPersistTimer = setTimeout(writeNow, 180);
  }
}

function broadcastPinState() {
  const payload = getPinStateWithVisibility();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pin:state-changed', payload);
  }
  if (pinWindow && !pinWindow.isDestroyed()) {
    pinWindow.webContents.send('pin:state-changed', payload);
  }
}

function getThemeBgColor(theme, customTheme = null) {
  if (customTheme && customTheme.colors && typeof customTheme.colors.bgCanvas === 'string') {
    return customTheme.colors.bgCanvas;
  }
  switch (theme) {
    case 'claude-dark':
      return '#242422';
    case 'sepia':
      return '#F5EFE1';
    case 'midnight':
      return '#161615';
    default:
      return '#FAF9F5';
  }
}

function getClampedPinBounds(rawBounds) {
  try {
    return clampPinBounds(rawBounds, screen.getAllDisplays(), screen.getPrimaryDisplay());
  } catch {
    return clampPinBounds(rawBounds, [], null);
  }
}

function applyPinWindowBounds(win, bounds) {
  if (!win || win.isDestroyed()) return;
  const targetHeight = bounds.collapsed ? PIN_COLLAPSED_HEIGHT : bounds.expandedHeight;
  isUpdatingPinBounds = true;
  try {
    win.setResizable(true);
    win.setMinimumSize(280, bounds.collapsed ? PIN_COLLAPSED_HEIGHT : 220);
    win.setBounds({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: targetHeight,
    });
    win.setResizable(!bounds.collapsed);
  } finally {
    isUpdatingPinBounds = false;
  }
}

function ensurePinWindow() {
  if (pinWindow && !pinWindow.isDestroyed()) {
    return pinWindow;
  }

  const state = getPinState();
  const safeBounds = getClampedPinBounds(state.bounds);
  state.bounds = safeBounds;

  pinWindow = new BrowserWindow({
    x: safeBounds.x,
    y: safeBounds.y,
    width: safeBounds.width,
    height: safeBounds.collapsed ? PIN_COLLAPSED_HEIGHT : safeBounds.expandedHeight,
    minWidth: 280,
    minHeight: safeBounds.collapsed ? PIN_COLLAPSED_HEIGHT : 220,
    frame: false,
    show: false,
    alwaysOnTop: safeBounds.alwaysOnTop !== false,
    resizable: !safeBounds.collapsed,
    maximizable: false,
    minimizable: true,
    backgroundColor: getThemeBgColor(pinAppearance.theme, pinAppearance.customTheme),
    title: 'Folio — Desktop Reference',
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'pinPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  if (isMac) {
    pinWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  if (isDev) {
    pinWindow.loadURL(`${DEV_SERVER_ORIGIN}/?window=pin`);
  } else {
    pinWindow.loadFile(APP_INDEX_PATH, {
      query: { window: 'pin' },
    });
  }

  attachWindowNavigationGuards(pinWindow);

  pinWindow.webContents.on('did-finish-load', () => {
    if (!pinWindow || pinWindow.isDestroyed()) return;
    pinWindow.webContents.send('pin:appearance-changed', pinAppearance);
    pinWindow.webContents.send('pin:state-changed', getPinStateWithVisibility());
  });

  const syncBoundsFromWindow = () => {
    if (isUpdatingPinBounds || !pinWindow || pinWindow.isDestroyed() || pinWindow.isMinimized()) return;
    const b = pinWindow.getBounds();
    const s = getPinState();
    s.bounds = {
      ...s.bounds,
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      ...(s.bounds.collapsed ? {} : { expandedHeight: Math.max(220, b.height) }),
    };
    persistPinState();
  };

  pinWindow.on('move', syncBoundsFromWindow);
  pinWindow.on('resize', syncBoundsFromWindow);
  pinWindow.on('show', () => broadcastPinState());
  pinWindow.on('hide', () => broadcastPinState());
  pinWindow.on('minimize', () => broadcastPinState());
  pinWindow.on('restore', () => broadcastPinState());

  pinWindow.on('close', (event) => {
    if (isDestroyingPinWindow || isQuittingConfirmed || !mainWindow || mainWindow.isDestroyed()) return;
    event.preventDefault();
    if (!isAppQuitting) {
      pinWindow.hide();
    }
  });

  pinWindow.on('closed', () => {
    pinWindow = null;
    broadcastPinState();
  });

  return pinWindow;
}

function showPinWindowInactive() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const win = ensurePinWindow();
  const state = getPinState();
  const safe = getClampedPinBounds(state.bounds);
  state.bounds = safe;

  if (win.isMinimized()) {
    win.restore();
  }
  applyPinWindowBounds(win, safe);
  win.setAlwaysOnTop(safe.alwaysOnTop !== false, 'floating');
  if (typeof win.setOpacity === 'function') {
    win.setOpacity(clampPinOpacity(safe.opacity));
  }

  if (!win.isVisible()) {
    win.showInactive();
  }
  if (typeof win.moveTop === 'function') {
    win.moveTop();
  }
  broadcastPinState();
}

function togglePinWindowVisibility() {
  if (pinWindow && !pinWindow.isDestroyed() && pinWindow.isVisible() && !pinWindow.isMinimized()) {
    hidePinWindow();
  } else {
    showPinWindowInactive();
  }
}

function hidePinWindow() {
  if (pinWindow && !pinWindow.isDestroyed() && pinWindow.isVisible()) {
    pinWindow.hide();
  }
  broadcastPinState();
}

function destroyPinWindow() {
  isDestroyingPinWindow = true;
  try {
    persistPinState(true, { sync: true });
    if (pinWindow && !pinWindow.isDestroyed()) {
      pinWindow.destroy();
    }
    pinWindow = null;
  } finally {
    isDestroyingPinWindow = false;
  }
}

function getThemesRootDir() {
  const dir = path.join(app.getPath('userData'), 'themes');
  if (!starterThemesSeeded) {
    starterThemesSeeded = true;
    seedStarterThemes(path.join(__dirname, 'starter-themes'), dir);
  }
  return dir;
}

function getExportSession() {
  const exportSes = session.fromPartition('folio-export');
  if (!exportSessionConfigured) {
    exportSessionConfigured = true;
    exportSes.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !isAllowedExportUrl(details.url) });
    });
    // Intercept file:// at the protocol layer (webRequest does not reliably cover file:// in Chromium)
    exportSes.protocol.handle('file', async (request) => {
      try {
        if (!isAllowedExportUrl(request.url)) {
          return new Response('Forbidden', { status: 403 });
        }
        const rawPath = fileURLToPath(request.url);
        if (!rawPath || isUncPath(rawPath) || !path.isAbsolute(rawPath)) {
          return new Response('Forbidden', { status: 403 });
        }
        let realPath;
        try {
          realPath = await fs.promises.realpath(rawPath);
        } catch {
          return new Response('Not found', { status: 404 });
        }
        if (isUncPath(realPath)) {
          return new Response('Forbidden', { status: 403 });
        }
        const isExportHtml = activeExportTempFiles.has(realPath);
        const isAllowedDistAsset = Boolean(resolveContainedPath(APP_DIST_DIR, realPath, { allowSelf: false }));
        const isAllowedMedia =
          MEDIA_EXTENSIONS.has(path.extname(realPath).toLowerCase()) && isAuthorizedMediaPath(realPath);
        if (!isExportHtml && !isAllowedDistAsset && !isAllowedMedia) {
          return new Response('Forbidden', { status: 403 });
        }
        return net.fetch(pathToFileURL(realPath).href, { bypassCustomProtocolHandlers: true });
      } catch {
        return new Response('Forbidden', { status: 403 });
      }
    });
  }
  return exportSes;
}

function createHardenedExportWindow({ width, height, useContentSize = false }) {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize,
    webPreferences: {
      session: getExportSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return win;
}

async function waitForExportMediaReady(
  exportWin,
  { fontTimeoutMs = 5000, imageTimeoutMs = 10000, settleMs = 200 } = {}
) {
  await exportWin.webContents.executeJavaScript(`
    (async () => {
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, ${Number(fontTimeoutMs) || 5000}))]);
      }
      const imgs = Array.from(document.images);
      for (const img of imgs) {
        if (img.loading === 'lazy' || img.getAttribute('loading') === 'lazy') {
          img.loading = 'eager';
          img.removeAttribute('loading');
        }
      }
      const waitImages = Promise.all(
        imgs.map(async (img) => {
          if (!img.complete) {
            await new Promise((resolve) => {
              img.addEventListener('load', resolve, { once: true });
              img.addEventListener('error', resolve, { once: true });
            });
          }
          if (img.naturalWidth > 0 && typeof img.decode === 'function') {
            await img.decode().catch(() => {});
          }
        })
      );
      await Promise.race([waitImages, new Promise((r) => setTimeout(r, ${Number(imageTimeoutMs) || 10000}))]);
    })()
  `);
  if (settleMs > 0) {
    await new Promise((r) => setTimeout(r, settleMs));
  }
}

async function withExportWindow(html, { width, height, useContentSize = false, prefix }, callback) {
  const tmpPath = path.join(
    os.tmpdir(),
    `folio-export-${prefix}-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.html`
  );
  const tmpFileUrl = pathToFileURL(tmpPath).href;
  const withFonts = await inlineExportFontsInHtml(html);
  const hardenedHtml = hardenExportHtmlForWindow(withFonts);
  let exportWin = null;
  let realTmpPath = null;
  try {
    await fs.promises.writeFile(tmpPath, hardenedHtml, 'utf-8');
    realTmpPath = await fs.promises.realpath(tmpPath).catch(() => path.resolve(tmpPath));
    activeExportTempFiles.add(realTmpPath);
    exportWin = createHardenedExportWindow({ width, height, useContentSize });
    exportWin.webContents.on('will-navigate', (event, targetUrl) => {
      if (targetUrl !== tmpFileUrl) event.preventDefault();
    });
    await exportWin.loadFile(tmpPath);
    return await callback(exportWin, hardenedHtml);
  } finally {
    if (exportWin && !exportWin.isDestroyed()) {
      exportWin.close();
    }
    if (realTmpPath) {
      activeExportTempFiles.delete(realTmpPath);
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
}

function registerIpcHandlers() {
  ipcMain.handle('app:get-initial-path', () => {
    rendererReadyForPaths = true;
    const first = pendingInitialPaths.shift() || null;
    if (pendingInitialPaths.length > 0 && mainWindow && !mainWindow.isDestroyed()) {
      const rest = pendingInitialPaths.splice(0);
      setImmediate(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        for (const extraPath of rest) {
          mainWindow.webContents.send('app:open-path', extraPath);
        }
      });
    }
    return first;
  });

  ipcMain.handle('app:check-for-update', async () => {
    const info = await checkForUpdate(net.fetch, app.getVersion());
    if (info) {
      lastVerifiedUpdate = info;
    } else if (info === null) {
      lastVerifiedUpdate = null;
    }
    return info;
  });

  ipcMain.handle('app:download-update', async (_event, requestedInfo) => {
    if (process.platform !== 'win32') {
      return { ok: false, error: 'In-app installer is only supported on Windows' };
    }
    if (activeUpdateDownload) {
      return activeUpdateDownload;
    }
    // Always download from main-process-verified update metadata, never from renderer-supplied URLs
    const verified = lastVerifiedUpdate;
    if (
      !verified ||
      !verified.canInstallInApp ||
      !verified.downloadUrl ||
      (requestedInfo?.version && requestedInfo.version !== verified.version)
    ) {
      return { ok: false, error: 'No verified update metadata available' };
    }
    activeUpdateDownload = downloadUpdateAsset(net.fetch, verified, {
      onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('app:update-progress', progress);
        }
      },
    })
      .then((result) => {
        if (result.ok && result.installerPath) {
          downloadedUpdate = { version: result.version, installerPath: result.installerPath };
        }
        return result;
      })
      .finally(() => {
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
      const spawned = await waitForDetachedChildSpawn(child);
      if (!spawned.ok) {
        return spawned;
      }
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

  ipcMain.handle('window:set-theme-overlay', (_event, { color, symbolColor, overlayColor }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      if (color) mainWindow.setBackgroundColor(color);
      if (!isMac && typeof mainWindow.setTitleBarOverlay === 'function') {
        mainWindow.setTitleBarOverlay({
          color: overlayColor || color,
          symbolColor,
          height: 44,
        });
      }
    } catch {
      try {
        if (!isMac && typeof mainWindow.setTitleBarOverlay === 'function' && color) {
          mainWindow.setTitleBarOverlay({ color, symbolColor, height: 44 });
        }
      } catch {}
    }
  });

  ipcMain.handle('shell:open-external', async (_event, url) => {
    if (!isAllowedExternalUrl(url)) return false;
    try {
      await shell.openExternal(url.trim());
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('shell:open-path', async (_event, targetPath) => {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
    if (isUncPath(targetPath)) return false;
    try {
      const normalized = path.normalize(targetPath);
      if (isUncPath(normalized) || !path.isAbsolute(normalized)) return false;
      // Block Windows NTFS Alternate Data Streams (e.g. payload.bat::$DATA)
      if (process.platform === 'win32' && normalized.slice(2).includes(':')) return false;

      const realTarget = await fs.promises.realpath(normalized);
      if (isUncPath(realTarget)) return false;
      const stat = await fs.promises.stat(realTarget);
      if (!stat.isFile()) return false;

      const needsConfirm =
        isExecutableOrScriptPath(normalized) ||
        isExecutableOrScriptPath(realTarget) ||
        (process.platform !== 'win32' && (stat.mode & 0o111) !== 0);

      if (needsConfirm) {
        if (!mainWindow || mainWindow.isDestroyed()) return false;
        const t = getMainStrings();
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          title: t.openExecTitle,
          message: t.openExecMessage(path.basename(realTarget)),
          detail: t.openExecDetail(realTarget),
          buttons: [t.btnCancel, t.btnOpenExec],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (response !== 1) return false;
      }

      const err = await shell.openPath(realTarget);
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
    acknowledgeCloseGuard();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    isQuittingConfirmed = true;
    mainWindow.close();
  });

  ipcMain.handle('dialog:confirm-unsaved-close', async (_event, titles) => {
    acknowledgeCloseGuard();
    if (!mainWindow || mainWindow.isDestroyed()) return 'cancel';
    activeCloseDialogs += 1;
    try {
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
      isAppQuitting = false;
      return 'cancel';
    } finally {
      activeCloseDialogs = Math.max(0, activeCloseDialogs - 1);
    }
  });

  ipcMain.handle('dialog:confirm-overwrite-conflict', async (_event, title) => {
    acknowledgeCloseGuard();
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    activeCloseDialogs += 1;
    try {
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
      if (response !== 1) isAppQuitting = false;
      return response === 1;
    } finally {
      activeCloseDialogs = Math.max(0, activeCloseDialogs - 1);
    }
  });

  ipcMain.handle('dialog:confirm-encoding-save', async (_event, { title, encoding }) => {
    acknowledgeCloseGuard();
    if (!mainWindow || mainWindow.isDestroyed()) return 'cancel';
    activeCloseDialogs += 1;
    try {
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
      isAppQuitting = false;
      return 'cancel';
    } finally {
      activeCloseDialogs = Math.max(0, activeCloseDialogs - 1);
    }
  });

  ipcMain.handle('dialog:confirm-missing-file', async (_event, title) => {
    acknowledgeCloseGuard();
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    activeCloseDialogs += 1;
    try {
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
      if (response !== 1) isAppQuitting = false;
      return response === 1;
    } finally {
      activeCloseDialogs = Math.max(0, activeCloseDialogs - 1);
    }
  });

  ipcMain.handle('dialog:confirm-save-before-image', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const t = getMainStrings();
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: t.saveBeforeImageTitle,
      message: t.saveBeforeImageMessage,
      detail: t.saveBeforeImageDetail,
      buttons: [t.btnSaveNow, t.btnCancel],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  });

  ipcMain.handle('image:get-attachment-dir', async () => {
    return getConfiguredAttachmentDir();
  });

  ipcMain.handle('image:pick-attachment-dir', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, canceled: true };
    const t = getMainStrings();
    const current = getConfiguredAttachmentDir();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: t.pickAttachmentDirTitle,
      defaultPath: current && fs.existsSync(current) ? current : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) {
      return { ok: false, canceled: true };
    }
    const saved = saveAttachmentDirSync(getAttachmentConfigPath(), result.filePaths[0], {
      isBroadSystemDir: mediaAuthorizer.isBroadSystemDir,
    });
    if (!saved.ok) {
      return { ok: false, error: saved.error || t.invalidAttachmentDir };
    }
    attachmentDirLoaded = true;
    configuredAttachmentDir = saved.dirPath;
    mediaAuthorizer.setAttachmentRoot(saved.dirPath);
    return { ok: true, dirPath: saved.dirPath };
  });

  ipcMain.handle('image:clear-attachment-dir', async () => {
    const res = clearAttachmentDirSync(getAttachmentConfigPath());
    if (res.ok) {
      attachmentDirLoaded = true;
      configuredAttachmentDir = null;
      mediaAuthorizer.setAttachmentRoot(null);
    }
    return res;
  });

  ipcMain.handle('image:open-attachment-dir', async () => {
    const t = getMainStrings();
    const dir = getConfiguredAttachmentDir();
    if (!dir) {
      return { ok: false, error: t.openAttachmentDirFailed };
    }
    // Re-validate at runtime before touching disk or opening via OS shell (guards symlink/file swaps)
    const checked = validateAttachmentDir(dir, {
      isBroadSystemDir: mediaAuthorizer.isBroadSystemDir,
    });
    if (!checked.ok) {
      mediaAuthorizer.setAttachmentRoot(null);
      return { ok: false, error: t.invalidAttachmentDir };
    }
    try {
      if (!fs.existsSync(checked.dirPath)) {
        fs.mkdirSync(checked.dirPath, { recursive: true });
      }
      const stat = fs.statSync(checked.dirPath);
      if (!stat.isDirectory()) {
        mediaAuthorizer.setAttachmentRoot(null);
        return { ok: false, error: t.invalidAttachmentDir };
      }
      mediaAuthorizer.setAttachmentRoot(checked.dirPath);
      const errMsg = await shell.openPath(checked.dirPath);
      if (errMsg) {
        return { ok: false, error: errMsg };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err && err.message) || t.openAttachmentDirFailed };
    }
  });

  ipcMain.handle('image:save-asset', async (_event, payload) => {
    // Always use the main-process user-selected attachment directory; never trust renderer-supplied customAssetDir.
    const t = getMainStrings();
    const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
    delete safePayload.customAssetDir;
    const rawAttachmentDir = getConfiguredAttachmentDir();
    let activeAttachmentDir = null;
    if (rawAttachmentDir) {
      const checked = validateAttachmentDir(rawAttachmentDir, {
        isBroadSystemDir: mediaAuthorizer.isBroadSystemDir,
      });
      if (!checked.ok) {
        mediaAuthorizer.setAttachmentRoot(null);
        return { ok: false, error: t.invalidAttachmentDir };
      }
      activeAttachmentDir = checked.dirPath;
      safePayload.customAssetDir = activeAttachmentDir;
    }
    const result = saveImageAsset(safePayload);
    if (result && result.ok) {
      if (activeAttachmentDir) {
        mediaAuthorizer.setAttachmentRoot(activeAttachmentDir);
      } else if (typeof safePayload.documentPath === 'string' && safePayload.documentPath.trim()) {
        // Only authorize documentPath when saving into default <docDir>/assets/<docStem>/ mode
        authorizeDocumentDir(safePayload.documentPath);
      }
    }
    return result;
  });

  ipcMain.handle('image:pick-dialog', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const t = getMainStrings();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: t.pickImageTitle,
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: t.imageFilter,
          extensions: IMAGE_PICKER_EXTENSIONS,
        },
      ],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths;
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
      authorizeDocumentDir(filePath);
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
      acknowledgeCloseGuard();
      activeSaveWrites += 1;
      try {
        const normalizedContent = String(content ?? '').replace(/\r\n/g, '\n');
        const normalizedExpected =
          typeof expectedSavedContent === 'string'
            ? expectedSavedContent.replace(/\r\n/g, '\n')
            : undefined;
        const existsOnDisk = fs.existsSync(filePath);
        let diskDecoded = null;

        if (!force && expectedExists && !existsOnDisk) {
          return { ok: false, missingOnDisk: true };
        }

        if (existsOnDisk) {
          const existingStat = await fs.promises.stat(filePath);
          const rawBuf = await fs.promises.readFile(filePath);
          diskDecoded = decodeFileBuffer(rawBuf);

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

        // Never carry a UTF-16 BOM forward as a UTF-8 BOM when converting a legacy-encoded file to UTF-8
        const preserveBom =
          Boolean(hasBom) && (!diskDecoded || diskDecoded.encoding === 'utf-8');
        const outBuf = encodeUtf8Buffer(normalizedContent, lineEnding || '\n', preserveBom);
        const outHash = hashBuffer(outBuf);
        pruneSelfWriteGuard();
        selfWriteGuard.set(filePath, { ts: Date.now(), hash: outHash });
        await atomicWriteFile(filePath, outBuf);
        selfWriteGuard.set(filePath, { ts: Date.now(), hash: outHash });
        authorizeDocumentDir(filePath);
        const stat = await fs.promises.stat(filePath);
        return { ok: true, filePath, mtimeMs: stat.mtimeMs };
      } catch (err) {
        isAppQuitting = false;
        return { ok: false, error: err.message || getMainStrings().writeFailed };
      } finally {
        activeSaveWrites = Math.max(0, activeSaveWrites - 1);
      }
    }
  );

  ipcMain.handle('file:save-as-dialog', async (_event, defaultName) => {
    acknowledgeCloseGuard();
    if (!mainWindow) return { ok: false, canceled: true };
    activeCloseDialogs += 1;
    try {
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
        isAppQuitting = false;
        return { ok: false, canceled: true };
      }
      return {
        ok: true,
        filePath: result.filePath,
        name: path.basename(result.filePath),
        dir: path.dirname(result.filePath),
      };
    } finally {
      activeCloseDialogs = Math.max(0, activeCloseDialogs - 1);
    }
  });

  ipcMain.handle('file:create-in-folder', async (_event, { folderPath, fileName, initialContent }) => {
    const t = getMainStrings();
    try {
      const checked = validateCreateFileInFolder(folderPath, fileName);
      if (!checked.ok) {
        return { ok: false, error: t.invalidFileName };
      }
      const { cleanName, targetPath } = checked;
      if (fs.existsSync(targetPath)) {
        return { ok: false, error: t.fileExists };
      }
      const content = initialContent ?? `# ${path.basename(cleanName, path.extname(cleanName))}\n\n`;
      await atomicWriteFile(targetPath, Buffer.from(content, 'utf-8'));
      authorizeDocumentDir(targetPath);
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
    if (!targetPath || isUncPath(targetPath)) return false;
    const normalized = path.normalize(targetPath);
    if (!isUncPath(normalized) && fs.existsSync(normalized)) {
      shell.showItemInFolder(normalized);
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
    authorizeMediaRoot(folderPath);
    return {
      folderPath,
      name: path.basename(folderPath),
      tree: await buildFolderTree(folderPath),
    };
  });

  ipcMain.handle('folder:read-tree', async (_event, folderPath) => {
    try {
      if (!folderPath || !fs.existsSync(folderPath)) return { ok: false, error: getMainStrings().folderNotFound };
      authorizeMediaRoot(folderPath);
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
      if (!targetPath || isUncPath(targetPath)) return { ok: false };
      const normalized = path.normalize(targetPath);
      if (isUncPath(normalized)) return { ok: false };
      const stat = await fs.promises.stat(normalized);
      return {
        ok: true,
        isDirectory: stat.isDirectory(),
        isFile: stat.isFile(),
        ext: path.extname(normalized).toLowerCase(),
      };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('watch:file', async (_event, filePath) => {
    if (watchedFilePath === filePath && fileWatcher) return true;
    stopFileWatcher();
    if (!filePath || isUncPath(filePath) || !fs.existsSync(filePath)) return false;

    let watchTarget = filePath;
    try {
      const resolvedReal = realpathSyncNative(filePath);
      if (resolvedReal) {
        if (isUncPath(resolvedReal)) return false;
        watchTarget = resolvedReal;
      }
    } catch {
      watchTarget = filePath;
    }
    if (isUncPath(watchTarget)) return false;

    const dirPath = path.dirname(watchTarget);
    const targetBase = path.basename(watchTarget);
    const targetBaseCmp = process.platform === 'win32' || isMac ? targetBase.toLowerCase() : targetBase;
    watchedFilePath = filePath;

    try {
      // Watch parent directory filtered by target basename so atomic save-by-rename never kills the watcher
      fileWatcher = fs.watch(dirPath, (_eventType, changedName) => {
        if (changedName) {
          const changedBase = path.basename(String(changedName));
          const changedCmp = process.platform === 'win32' || isMac ? changedBase.toLowerCase() : changedBase;
          if (changedCmp !== targetBaseCmp) return;
        }
        if (fileWatchTimer) clearTimeout(fileWatchTimer);
        fileWatchTimer = setTimeout(async () => {
          fileWatchTimer = null;
          if (watchedFilePath !== filePath) return;
          try {
            const rawBuf = await fs.promises.readFile(filePath);
            const lastSelf = selfWriteGuard.get(filePath);
            if (lastSelf && Date.now() - lastSelf.ts < 2000 && hashBuffer(rawBuf) === lastSelf.hash) {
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
      fileWatcher.on('error', () => {
        stopFileWatcher();
      });
      return true;
    } catch {
      stopFileWatcher();
      return false;
    }
  });

  ipcMain.handle('watch:folder', async (_event, folderPath) => {
    if (watchedFolderPath === folderPath && folderWatcher) return true;
    stopFolderWatcher();
    if (!folderPath || !fs.existsSync(folderPath)) return false;

    watchedFolderPath = folderPath;
    try {
      folderWatcher = fs.watch(folderPath, { recursive: true }, (_eventType, changedName) => {
        if (shouldIgnoreFolderWatchEvent(changedName)) return;
        if (folderWatchTimer) clearTimeout(folderWatchTimer);
        folderWatchTimer = setTimeout(async () => {
          folderWatchTimer = null;
          if (watchedFolderPath !== folderPath) return;
          const tree = await buildFolderTree(folderPath);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('folder:changed', {
              folderPath,
              tree,
            });
          }
        }, 450);
      });
      folderWatcher.on('error', () => {
        stopFolderWatcher();
      });
      return true;
    } catch {
      stopFolderWatcher();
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
      const withImages = await inlineLocalImagesInHtml(html, {
        isPathAllowed: isAuthorizedMediaPath,
      });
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

    const useLandscape = /data-pdf-landscape="true"/i.test(String(html || ''));
    try {
      const pdfBuffer = await withExportWindow(
        html,
        {
          prefix: 'pdf',
          width: useLandscape ? 1123 : 960,
          height: useLandscape ? 794 : 1200,
        },
        async (printWin) => {
          await waitForExportMediaReady(printWin, { settleMs: 250 });
          return printWin.webContents.printToPDF({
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
        }
      );

      await atomicWriteFile(saveResult.filePath, pdfBuffer);
      return { ok: true, filePath: saveResult.filePath };
    } catch (err) {
      return { ok: false, error: err.message || t.exportPdfFailed };
    }
  });

  ipcMain.handle('export:png', async (_event, { html, defaultName }) => {
    if (!mainWindow) return { ok: false, canceled: true };
    const t = getMainStrings();
    const saveResult = await dialog.showSaveDialog(mainWindow, {
      title: t.exportPngTitle,
      defaultPath: (defaultName || 'document') + '.png',
      filters: [{ name: t.pngFilter, extensions: ['png'] }],
    });
    if (saveResult.canceled || !saveResult.filePath) {
      return { ok: false, canceled: true };
    }

    const MAX_PNG_CSS_HEIGHT = 16000;
    try {
      const { pngBuffer, truncated } = await withExportWindow(
        html,
        { prefix: 'png', width: 760, height: 900, useContentSize: true },
        async (captureWin) => {
          let attached = false;
          try {
            await waitForExportMediaReady(captureWin, { settleMs: 200 });

            const contentHeight = await captureWin.webContents.executeJavaScript(
              'Math.max(200, Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)))'
            );
            const isTruncated = contentHeight > MAX_PNG_CSS_HEIGHT;
            const targetHeight = Math.min(contentHeight, MAX_PNG_CSS_HEIGHT);
            const scale = targetHeight <= 8000 ? 2 : targetHeight <= 14000 ? 1.5 : 1;

            captureWin.webContents.debugger.attach('1.3');
            attached = true;
            await captureWin.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
              width: 760,
              height: targetHeight,
              deviceScaleFactor: scale,
              mobile: false,
            });
            const { data } = await captureWin.webContents.debugger.sendCommand('Page.captureScreenshot', {
              format: 'png',
              fromSurface: true,
              captureBeyondViewport: true,
              clip: { x: 0, y: 0, width: 760, height: targetHeight, scale: 1 },
            });

            return { pngBuffer: Buffer.from(data, 'base64'), truncated: isTruncated };
          } finally {
            if (attached && !captureWin.isDestroyed()) {
              try {
                captureWin.webContents.debugger.detach();
              } catch {}
            }
          }
        }
      );

      await atomicWriteFile(saveResult.filePath, pngBuffer);
      return { ok: true, filePath: saveResult.filePath, truncated };
    } catch (err) {
      return { ok: false, error: err.message || t.exportPngFailed };
    }
  });

  ipcMain.handle('theme:list', () => listInstalledThemes(getThemesRootDir()));

  ipcMain.handle('theme:import-dialog', async () => {
    if (!mainWindow) return { ok: false, canceled: true };
    const t = getMainStrings();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: t.importThemeTitle,
      properties: ['openFile'],
      filters: [
        {
          name: t.importThemeFilter,
          extensions: ['folio-theme', 'json', 'zip', 'ftheme'],
        },
      ],
    });
    if (result.canceled || !result.filePaths?.length) {
      return { ok: false, canceled: true };
    }
    return installThemeFromFile(result.filePaths[0], getThemesRootDir());
  });

  ipcMain.handle('theme:install-path', (_event, filePath) => {
    return installThemeFromFile(filePath, getThemesRootDir());
  });

  ipcMain.handle('theme:remove', (_event, id) => {
    return removeInstalledTheme(id, getThemesRootDir());
  });

  ipcMain.handle('folder:search-content', async (_event, { folderPath, query }) => {
    return searchFolderContent(folderPath, query, {
      decodeFileBuffer,
      ignoredDirs: IGNORED_DIRS,
      mdExtensions: MD_EXTENSIONS,
    });
  });

  ipcMain.handle('pin:get-state', () => getPinStateWithVisibility());

  ipcMain.handle('pin:get-appearance', () => pinAppearance);

  ipcMain.handle('pin:add-excerpt', (_event, excerpt) => {
    if (!excerpt || typeof excerpt.html !== 'string') {
      return getPinStateWithVisibility();
    }
    if (typeof excerpt.sourceDirPath === 'string' && excerpt.sourceDirPath) {
      authorizeMediaRoot(excerpt.sourceDirPath);
    }
    pinState = addExcerptToState(getPinState(), excerpt);
    persistPinState(true);
    showPinWindowInactive();
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:remove-excerpt', (_event, id) => {
    pinState = removeExcerptFromState(getPinState(), id);
    persistPinState(true);
    if (pinState.items.length === 0) {
      hidePinWindow();
    } else {
      broadcastPinState();
    }
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:clear-excerpts', () => {
    pinState = clearPinState(getPinState());
    persistPinState(true);
    hidePinWindow();
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:select-excerpt', (_event, id) => {
    const s = getPinState();
    if (s.items.some((item) => item.id === id)) {
      s.activeId = id;
      if (s.bounds.collapsed) {
        s.bounds = {
          ...s.bounds,
          collapsed: false,
          height: s.bounds.expandedHeight || 430,
        };
        showPinWindowInactive();
      } else {
        broadcastPinState();
      }
      persistPinState();
    }
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:set-always-on-top', (_event, flag) => {
    const s = getPinState();
    const nextTop = Boolean(flag);
    s.bounds = { ...s.bounds, alwaysOnTop: nextTop };
    if (pinWindow && !pinWindow.isDestroyed()) {
      pinWindow.setAlwaysOnTop(nextTop, 'floating');
    }
    persistPinState();
    broadcastPinState();
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:set-opacity', (_event, rawOpacity) => {
    const s = getPinState();
    const nextOpacity = clampPinOpacity(rawOpacity);
    s.bounds = { ...s.bounds, opacity: nextOpacity };
    if (pinWindow && !pinWindow.isDestroyed() && typeof pinWindow.setOpacity === 'function') {
      pinWindow.setOpacity(nextOpacity);
    }
    persistPinState();
    broadcastPinState();
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:set-hovering', (_event, hovering) => {
    if (!pinWindow || pinWindow.isDestroyed() || typeof pinWindow.setOpacity !== 'function') return;
    const s = getPinState();
    const baseOpacity = clampPinOpacity(s.bounds?.opacity);
    if (baseOpacity >= 0.99) return;
    pinWindow.setOpacity(hovering ? 1 : baseOpacity);
  });

  ipcMain.handle('pin:toggle-collapse', () => {
    const s = getPinState();
    const nextCollapsed = !s.bounds.collapsed;
    const currentBounds =
      pinWindow && !pinWindow.isDestroyed() && !pinWindow.isMinimized()
        ? pinWindow.getBounds()
        : s.bounds;
    const expandedHeight = nextCollapsed
      ? Math.max(220, currentBounds.height || s.bounds.expandedHeight || 430)
      : Math.max(220, s.bounds.expandedHeight || 430);
    s.bounds = getClampedPinBounds({
      ...s.bounds,
      x: currentBounds.x,
      y: currentBounds.y,
      width: currentBounds.width,
      expandedHeight,
      collapsed: nextCollapsed,
      height: nextCollapsed ? PIN_COLLAPSED_HEIGHT : expandedHeight,
    });
    if (pinWindow && !pinWindow.isDestroyed()) {
      applyPinWindowBounds(pinWindow, s.bounds);
    }
    persistPinState();
    broadcastPinState();
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:show', () => {
    showPinWindowInactive();
    return getPinStateWithVisibility();
  });

  ipcMain.handle('pin:hide', () => {
    hidePinWindow();
    return getPinStateWithVisibility();
  });

  const VALID_PIN_FONT_STYLES = new Set(['editorial', 'serif', 'sans', 'system', 'custom']);
  const sanitizePinFontName = (value) => {
    if (typeof value !== 'string') return '';
    return value
      .replace(/[\t\r\n]+/g, ' ')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 128);
  };
  const sanitizePinFontChain = (value) => {
    if (!Array.isArray(value)) return [];
    const out = [];
    const seen = new Set();
    for (const item of value) {
      if (out.length >= 8) break;
      const clean = sanitizePinFontName(item);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
    return out;
  };

  ipcMain.handle('pin:sync-appearance', (_event, appearance) => {
    if (!appearance || typeof appearance !== 'object') return;
    const patch = {};
    if (typeof appearance.theme === 'string' && appearance.theme.trim()) {
      patch.theme = appearance.theme.trim().slice(0, 64);
    }
    if (appearance.customTheme === null || (appearance.customTheme && typeof appearance.customTheme === 'object')) {
      patch.customTheme = appearance.customTheme;
    }
    if (typeof appearance.fontStyle === 'string' && VALID_PIN_FONT_STYLES.has(appearance.fontStyle)) {
      patch.fontStyle = appearance.fontStyle;
    }
    if (typeof appearance.customFontFamily === 'string') {
      patch.customFontFamily = sanitizePinFontName(appearance.customFontFamily);
    }
    if (Array.isArray(appearance.fontFallbackChain)) {
      patch.fontFallbackChain = sanitizePinFontChain(appearance.fontFallbackChain);
    }
    if (typeof appearance.codeFontFamily === 'string') {
      patch.codeFontFamily = sanitizePinFontName(appearance.codeFontFamily);
    }
    if (Array.isArray(appearance.codeFontFallbackChain)) {
      patch.codeFontFallbackChain = sanitizePinFontChain(appearance.codeFontFallbackChain);
    }
    if (typeof appearance.fontSize === 'number' && Number.isFinite(appearance.fontSize)) {
      patch.fontSize = Math.max(10, Math.min(32, appearance.fontSize));
    }
    if (appearance.language === 'zh-CN' || appearance.language === 'en') {
      patch.language = appearance.language;
    }
    pinAppearance = { ...pinAppearance, ...patch };
    if (pinWindow && !pinWindow.isDestroyed()) {
      pinWindow.setBackgroundColor(getThemeBgColor(pinAppearance.theme, pinAppearance.customTheme));
      pinWindow.webContents.send('pin:appearance-changed', pinAppearance);
    }
  });

  ipcMain.handle('pin:jump-to-source', (_event, target) => {
    if (!target || !mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('app:jump-to-source', target);
    return true;
  });
}

function bootstrapPrimaryInstance() {
  const initialArgPaths = extractPathsFromArgv(process.argv, process.cwd());
  for (const argPath of initialArgPaths) {
    queueOrDeliverPath(argPath);
  }

  // Handle Finder double-click / "Open With" / Dock drag on macOS
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (!filePath) return;
    queueOrDeliverPath(filePath);
    if ((!mainWindow || mainWindow.isDestroyed()) && app.isReady()) {
      createWindow();
    }
  });

  app.on('second-instance', (_event, argv, workingDirectory) => {
    const targets = extractPathsFromArgv(argv, workingDirectory);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      for (const target of targets) {
        queueOrDeliverPath(target);
      }
    } else {
      for (const target of targets) {
        queueOrDeliverPath(target);
      }
      if (app.isReady()) createWindow();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    isAppQuitting = true;
  });

  app.on('will-quit', () => {
    destroyPinWindow();
    try {
      globalShortcut.unregisterAll();
    } catch {
      // ignore
    }
  });

  registerIpcHandlers();

  app.whenReady().then(() => {
    currentLanguage = (app.getLocale() || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
    authorizeMediaRoot(getThemesRootDir());
    getConfiguredAttachmentDir();

    protocol.handle('folio-file', async (request) => {
      try {
        const parsed = new URL(request.url);
        const filePath = parsed.searchParams.get('path');
        if (!filePath || isUncPath(filePath)) {
          return new Response('Forbidden path', { status: 403 });
        }
        const normalized = path.normalize(filePath);
        if (isUncPath(normalized) || !path.isAbsolute(normalized)) {
          return new Response('Forbidden path', { status: 403 });
        }
        let realPath;
        try {
          realPath = await fs.promises.realpath(normalized);
        } catch {
          return new Response('Not found', { status: 404 });
        }
        if (isUncPath(realPath) || !path.isAbsolute(realPath)) {
          return new Response('Forbidden path', { status: 403 });
        }
        const ext = path.extname(realPath).toLowerCase();
        if (!MEDIA_EXTENSIONS.has(ext)) {
          return new Response('Forbidden file type', { status: 403 });
        }
        if (!isAuthorizedMediaPath(realPath)) {
          return new Response('Forbidden path', { status: 403 });
        }
        let stat;
        try {
          stat = await fs.promises.stat(realPath);
        } catch {
          return new Response('Not found', { status: 404 });
        }
        if (!stat.isFile()) {
          return new Response('Forbidden path', { status: 403 });
        }
        return net.fetch(pathToFileURL(realPath).href, { bypassCustomProtocolHandlers: true });
      } catch {
        return new Response('Bad request', { status: 400 });
      }
    });

    // In packaged / production builds, confine raw file:// fetches strictly to Folio's own dist/ bundle
    // so untrusted Markdown (<img src="file://..."> or CSS url(file://...)) cannot bypass folio-file:// scoping or leak SMB.
    if (!isDev) {
      const realDistDir = fs.existsSync(APP_DIST_DIR)
        ? realpathSyncNative(APP_DIST_DIR)
        : APP_DIST_DIR;
      session.defaultSession.protocol.handle('file', async (request) => {
        try {
          if (!isAllowedExportUrl(request.url)) {
            return new Response('Forbidden', { status: 403 });
          }
          const rawPath = fileURLToPath(request.url);
          if (!rawPath || isUncPath(rawPath) || !path.isAbsolute(rawPath)) {
            return new Response('Forbidden', { status: 403 });
          }
          let realPath;
          try {
            realPath = await fs.promises.realpath(rawPath);
          } catch {
            return new Response('Not found', { status: 404 });
          }
          if (!resolveContainedPath(realDistDir, realPath, { allowSelf: false })) {
            return new Response('Forbidden', { status: 403 });
          }
          return net.fetch(pathToFileURL(realPath).href, { bypassCustomProtocolHandlers: true });
        } catch {
          return new Response('Forbidden', { status: 403 });
        }
      });
    }

    createWindow();

    try {
      globalShortcut.register('Alt+Shift+P', () => {
        togglePinWindowVisibility();
      });
    } catch {
      // ignore if global shortcut cannot be registered on system
    }

    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow();
      }
    });
  });
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  bootstrapPrimaryInstance();
}
