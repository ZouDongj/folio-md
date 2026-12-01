const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('folioAPI', {
  platform: process.platform,

  // File operations
  openFileDialog: () => ipcRenderer.invoke('file:open-dialog'),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  writeFile: (filePath, content, options) =>
    ipcRenderer.invoke('file:write', { filePath, content, ...(options || {}) }),
  saveAsDialog: (defaultName, content, options) =>
    ipcRenderer.invoke('file:save-as-dialog', { defaultName, content, ...(options || {}) }),
  createFileInFolder: (folderPath, fileName, initialContent) =>
    ipcRenderer.invoke('file:create-in-folder', { folderPath, fileName, initialContent }),
  revealInExplorer: (targetPath) => ipcRenderer.invoke('file:reveal-in-explorer', targetPath),

  // Folder operations
  openFolderDialog: () => ipcRenderer.invoke('folder:open-dialog'),
  readFolderTree: (folderPath) => ipcRenderer.invoke('folder:read-tree', folderPath),
  statPath: (targetPath) => ipcRenderer.invoke('path:stat', targetPath),

  // Watchers
  watchFile: (filePath) => ipcRenderer.invoke('watch:file', filePath),
  watchFolder: (folderPath) => ipcRenderer.invoke('watch:folder', folderPath),

  // Exports
  exportPdf: (html, defaultName) => ipcRenderer.invoke('export:pdf', { html, defaultName }),
  exportHtml: (html, defaultName) => ipcRenderer.invoke('export:html', { html, defaultName }),

  // Window & system
  checkForUpdate: () => ipcRenderer.invoke('app:check-for-update'),
  downloadUpdate: (updateInfo) => ipcRenderer.invoke('app:download-update', updateInfo),
  installUpdate: () => ipcRenderer.invoke('app:install-update'),
  setThemeOverlay: (color, symbolColor) =>
    ipcRenderer.invoke('window:set-theme-overlay', { color, symbolColor }),
  setLanguage: (language) => ipcRenderer.invoke('app:set-language', language),
  confirmUnsavedClose: (titles) => ipcRenderer.invoke('dialog:confirm-unsaved-close', titles),
  confirmOverwriteConflict: (title) => ipcRenderer.invoke('dialog:confirm-overwrite-conflict', title),
  confirmEncodingSave: (title, encoding) =>
    ipcRenderer.invoke('dialog:confirm-encoding-save', { title, encoding }),
  confirmMissingFile: (title) => ipcRenderer.invoke('dialog:confirm-missing-file', title),
  confirmClose: () => ipcRenderer.invoke('app:confirm-close'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  openLocalPath: (targetPath) => ipcRenderer.invoke('shell:open-path', targetPath),
  getInitialPath: () => ipcRenderer.invoke('app:get-initial-path'),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return file?.path || '';
    }
  },

  // Events from main process
  onFileExternalChange: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('file:external-change', handler);
    return () => ipcRenderer.removeListener('file:external-change', handler);
  },
  onFolderChanged: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('folder:changed', handler);
    return () => ipcRenderer.removeListener('folder:changed', handler);
  },
  onOpenPathFromOS: (cb) => {
    const handler = (_event, targetPath) => cb(targetPath);
    ipcRenderer.on('app:open-path', handler);
    return () => ipcRenderer.removeListener('app:open-path', handler);
  },
  onRequestClose: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('app:request-close', handler);
    return () => ipcRenderer.removeListener('app:request-close', handler);
  },
  onUpdateProgress: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('app:update-progress', handler);
    return () => ipcRenderer.removeListener('app:update-progress', handler);
  },
});
