const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');

const isDev = !app.isPackaged && process.env.FOLIO_DEV === '1';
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
let fileWatcher = null;
let watchedFilePath = null;
let folderWatcher = null;
let watchedFolderPath = null;
let selfWriteGuard = new Map(); // filePath -> timestamp
let pendingInitialPath = extractPathFromArgv(process.argv);
let currentLanguage = 'en';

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
  },
};

function getMainStrings() {
  return MAIN_STRINGS[currentLanguage] || MAIN_STRINGS.en;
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

async function buildFolderTree(dirPath, depth = 0, maxDepth = 7) {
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

function createWindow() {
  Menu.setApplicationMenu(null);

  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 780,
    minHeight: 540,
    backgroundColor: '#FAF9F5',
    title: 'Folio',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#FAF9F5',
      symbolColor: '#3D3929',
      height: 44,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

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

  mainWindow.on('closed', () => {
    stopFileWatcher();
    stopFolderWatcher();
    mainWindow = null;
  });
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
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

ipcMain.handle('window:set-theme-overlay', (_event, { color, symbolColor }) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.setBackgroundColor(color);
    if (typeof mainWindow.setTitleBarOverlay === 'function') {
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

ipcMain.handle('app:set-language', (_event, language) => {
  if (language === 'zh-CN' || language === 'en') {
    currentLanguage = language;
  }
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
    const content = await fs.promises.readFile(filePath, 'utf-8');
    const stat = await fs.promises.stat(filePath);
    return {
      ok: true,
      filePath,
      name: path.basename(filePath),
      dir: path.dirname(filePath),
      content,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
  } catch (err) {
    return { ok: false, error: err.message || getMainStrings().readFailed };
  }
});

ipcMain.handle('file:write', async (_event, { filePath, content }) => {
  try {
    selfWriteGuard.set(filePath, Date.now());
    await fs.promises.writeFile(filePath, content, 'utf-8');
    const stat = await fs.promises.stat(filePath);
    return { ok: true, filePath, mtimeMs: stat.mtimeMs };
  } catch (err) {
    return { ok: false, error: err.message || getMainStrings().writeFailed };
  }
});

ipcMain.handle('file:save-as-dialog', async (_event, { defaultName, content }) => {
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
    selfWriteGuard.set(result.filePath, Date.now());
    await fs.promises.writeFile(result.filePath, content, 'utf-8');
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
        const lastSelf = selfWriteGuard.get(filePath) || 0;
        if (Date.now() - lastSelf < 1000) return;
        try {
          const content = await fs.promises.readFile(filePath, 'utf-8');
          const stat = await fs.promises.stat(filePath);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('file:external-change', {
              filePath,
              content,
              mtimeMs: stat.mtimeMs,
            });
          }
        } catch {
          // file may have been deleted or locked momentarily
        }
      }, 260);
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
    await fs.promises.writeFile(result.filePath, html, 'utf-8');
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
  let printWin = null;
  try {
    await fs.promises.writeFile(tmpPath, html, 'utf-8');
    printWin = new BrowserWindow({
      show: false,
      width: 960,
      height: 1200,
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
      margins: {
        top: 0.45,
        bottom: 0.45,
        left: 0.5,
        right: 0.5,
      },
    });

    await fs.promises.writeFile(saveResult.filePath, pdfBuffer);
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
