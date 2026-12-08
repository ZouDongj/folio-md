'use strict';

/**
 * Least-privilege preload bridge for Folio's secondary Desktop Reference (Pin Board) window.
 * Exposes only pin-board state/appearance IPC and external http(s)/mailto opening — zero filesystem,
 * updater, shell.openPath, or theme mutation capabilities.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('folioAPI', {
  platform: process.platform,

  // Desktop Excerpt (Pin Board)
  pinGetState: () => ipcRenderer.invoke('pin:get-state'),
  pinGetAppearance: () => ipcRenderer.invoke('pin:get-appearance'),
  pinRemoveExcerpt: (id) => ipcRenderer.invoke('pin:remove-excerpt', id),
  pinClearExcerpts: () => ipcRenderer.invoke('pin:clear-excerpts'),
  pinSelectExcerpt: (id) => ipcRenderer.invoke('pin:select-excerpt', id),
  pinSetAlwaysOnTop: (flag) => ipcRenderer.invoke('pin:set-always-on-top', flag),
  pinSetOpacity: (opacity) => ipcRenderer.invoke('pin:set-opacity', opacity),
  pinSetHovering: (hovering) => ipcRenderer.invoke('pin:set-hovering', hovering),
  pinToggleCollapse: () => ipcRenderer.invoke('pin:toggle-collapse'),
  pinHide: () => ipcRenderer.invoke('pin:hide'),
  pinJumpToSource: (target) => ipcRenderer.invoke('pin:jump-to-source', target),

  // Safe external link handler
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),

  // Pin Board events
  onPinStateChanged: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('pin:state-changed', handler);
    return () => ipcRenderer.removeListener('pin:state-changed', handler);
  },
  onPinAppearanceChanged: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('pin:appearance-changed', handler);
    return () => ipcRenderer.removeListener('pin:appearance-changed', handler);
  },
});
