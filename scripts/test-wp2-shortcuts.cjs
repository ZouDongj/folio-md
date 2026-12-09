'use strict';

const { BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function until(win, expr, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const val = await win.webContents.executeJavaScript(expr, true);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`Timed out waiting for: ${expr}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function testWp2Shortcuts({ url, tmpDir }) {
  const preloadPath = path.join(tmpDir, 'wp2-mock-preload.cjs');
  const docPath = path.join(tmpDir, 'wp2-shortcuts.md');
  const docContent = [
    '# Shortcut Customization Test',
    '',
    'Paragraph containing alpha-needle for find re-focus verification.',
    '',
    '- First item',
    '- Second item',
    '',
  ].join('\n');
  fs.writeFileSync(docPath, docContent, 'utf8');

  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge } = require('electron');

const state = {
  docPath: ${JSON.stringify(docPath)},
  docDir: ${JSON.stringify(tmpDir)},
  docContent: ${JSON.stringify(docContent)},
};

contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => state.docPath,
  readFile: async (p) => ({
    ok: true,
    filePath: p,
    dir: state.docDir,
    name: 'wp2-shortcuts.md',
    content: state.docContent,
    mtimeMs: 1000,
    encoding: 'utf-8',
    lineEnding: '\\n',
    hasBom: false,
  }),
  writeFile: async () => ({ ok: true, mtimeMs: 2000 }),
  statPath: async () => ({ ok: true, isFile: true, isDirectory: false, ext: '.md' }),
  readFolderTree: async () => ({ ok: false }),
  openFolderDialog: async () => null,
  openFileDialog: async () => null,
  saveAsDialog: async () => ({ canceled: true }),
  exportPdf: async () => ({ canceled: true }),
  exportHtml: async () => ({ canceled: true }),
  exportPng: async () => ({ canceled: true }),
  openExternal: async () => true,
  openLocalPath: async () => true,
  revealInFolder: async () => true,
  revealInExplorer: async () => true,
  watchFile: () => {},
  watchFolder: () => {},
  setThemeOverlay: () => {},
  getPathForFile: () => '',
  onFileExternalChange: () => () => {},
  onFolderChanged: () => () => {},
  onOpenPathFromOS: () => () => {},
  onRequestClose: () => () => {},
  confirmClose: () => {},
  checkForUpdate: async () => null,
  onUpdateProgress: () => () => {},
  listCustomThemes: async () => [],
  pinGetState: async () => ({ items: [], activeId: null, visible: false, opacity: 1 }),
  onPinStateChanged: () => () => {},
  onJumpToSource: () => () => {},
});
`,
    'utf8'
  );

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    webPreferences: {
      partition: `wp2-shortcuts-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);

  try {
    await win.loadURL(`${url}/?lang=en`);
    await evalJS(`(() => {
      localStorage.setItem('folio-md-settings-v2', JSON.stringify({
        theme: 'claude-light',
        fontStyle: 'editorial',
        fontSize: 16,
        contentWidth: 'comfortable',
        language: 'en',
        showLeftSidebar: false,
        showRightOutline: false,
        leftSidebarTab: 'files',
        viewMode: 'read',
        editorMode: 'wysiwyg',
        focusMode: false,
        lastFolderPath: null,
        recentFiles: [],
        shortcuts: {},
      }));
      localStorage.removeItem('folio-md-session-v1');
    })()`);
    await win.reload();
    await until(
      win,
      `Boolean(document.querySelector('.md-body')?.textContent?.includes('alpha-needle'))`
    );

    const getViewState = () =>
      evalJS(`(() => {
        const saved = JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}');
        return {
          viewMode: saved.viewMode,
          editorMode: saved.editorMode,
          hasPreview: Boolean(document.querySelector('.preview-pane')),
          hasSource: Boolean(document.querySelector('.editor-textarea')),
          hasLive: Boolean(document.querySelector('.live-editor-cm')),
          hasRich: Boolean(document.querySelector('.rich-editor-prosemirror')),
          shortcuts: saved.shortcuts || {},
        };
      })()`);

    // -------------------------------------------------------------------------
    // WP2-1: Separated view toggles (Ctrl+E = Read <-> Live Preview; Ctrl+Shift+E = Split <-> prior)
    // -------------------------------------------------------------------------
    let st = await getViewState();
    assert.equal(st.viewMode, 'read', 'Initial mode should be read');

    // Ctrl+E: Read -> Obsidian Live Preview (edit + live), NOT split
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.live-editor-cm'))`);
    st = await getViewState();
    assert.equal(st.viewMode, 'edit', 'Ctrl+E from read must enter edit mode');
    assert.equal(st.editorMode, 'live', 'Ctrl+E from read must select live preview mode');
    assert.equal(st.hasSource, false, 'Ctrl+E must not open split source textarea');

    // Ctrl+Shift+E from Live Preview -> Split Source+Preview
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(
      win,
      `Boolean(document.querySelector('.editor-textarea') && document.querySelector('.preview-pane'))`
    );
    st = await getViewState();
    assert.equal(st.viewMode, 'split', 'Ctrl+Shift+E must enter split mode');

    // Ctrl+Shift+E again -> restores prior non-split mode (Live Preview edit+live)
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.live-editor-cm'))`);
    st = await getViewState();
    assert.equal(st.viewMode, 'edit', 'Ctrl+Shift+E exit must restore prior edit viewMode');
    assert.equal(st.editorMode, 'live', 'Ctrl+Shift+E exit must restore prior live editorMode');

    // Also switch to WYSIWYG Rich Text, focus inside ProseMirror (.rich-editor-prosemirror), and press Ctrl+E:
    // App capture handler must win over TipTap's Mod-e (toggleCode) and return cleanly to Read without mutating text!
    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      pm.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(
      win,
      `Boolean(document.querySelector('.preview-pane') && !document.querySelector('.editor-textarea') && !document.querySelector('.rich-editor-prosemirror'))`
    );
    st = await getViewState();
    assert.equal(st.viewMode, 'read', 'Ctrl+E dispatched from focused .rich-editor-prosemirror must return to read mode');
    const codeElsAfterCtrlE = await evalJS(`document.querySelectorAll('.md-body code').length`);
    assert.equal(codeElsAfterCtrlE, 0, 'Ctrl+E in Live Preview must not trigger TipTap inline code formatting');

    // Ctrl+Shift+E from Read -> Split -> Ctrl+Shift+E restores Read
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.preview-pane') && !document.querySelector('.editor-textarea'))`);
    st = await getViewState();
    assert.equal(st.viewMode, 'read', 'Ctrl+Shift+E from Read -> Split -> exit must restore Read');

    // Focus Mode tooltip must never duplicate the shortcut when active
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(80);
    const focusTooltipCheck = await evalJS(`({
      focusTitle: document.querySelector('[data-action="focus-mode"]')?.getAttribute('title') || '',
      expandSidebarTitle: document.querySelector('[data-action="expand-sidebar"]')?.getAttribute('title') || '',
    })`);
    assert.equal(
      focusTooltipCheck.focusTitle,
      'Exit focus mode (Ctrl+Shift+F)',
      `Active focus mode tooltip must not duplicate shortcut, got: ${focusTooltipCheck.focusTitle}`
    );
    assert.equal(
      focusTooltipCheck.expandSidebarTitle,
      'Show sidebar (Ctrl+\\)',
      `Expand sidebar tooltip should display dynamic shortcut, got: ${focusTooltipCheck.expandSidebarTitle}`
    );
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(80);
    console.log('PASS [WP2 1/4] Separated Read/Live (Ctrl+E in focused WYSIWYG) & Split (Ctrl+Shift+E) view toggles verified');

    // -------------------------------------------------------------------------
    // WP2-2: Capture-phase shortcut recorder safety (Escape, click-away, self-click, reserved/conflict)
    // -------------------------------------------------------------------------
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-shortcut-action="view.toggleSplit"]'))`);

    // Arm view.toggleSplit, then press Escape -> cancels recording WITHOUT closing Settings
    await evalJS(`document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.click()`);
    await until(win, `document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.getAttribute('data-shortcut-recording') === 'true'`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await sleep(80);
    const afterEscState = await evalJS(`({
      settingsOpen: Boolean(document.querySelector('.settings-popover')),
      stillRecording: Boolean(document.querySelector('[data-shortcut-recording="true"]')),
    })`);
    assert.equal(afterEscState.settingsOpen, true, 'Escape during shortcut recording must NOT close Settings');
    assert.equal(afterEscState.stillRecording, false, 'Escape must cancel active shortcut recording');

    // Arm view.toggleSplit, then mousedown away on Settings header -> cancels recording cleanly
    await evalJS(`document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.click()`);
    await until(win, `document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.getAttribute('data-shortcut-recording') === 'true'`);
    await evalJS(`(() => {
      const hdr = document.querySelector('.settings-header-title');
      hdr.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      hdr.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    })()`);
    await sleep(60);
    const afterClickAway = await evalJS(`({
      stillRecording: Boolean(document.querySelector('[data-shortcut-recording="true"]')),
      text: document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.textContent || '',
    })`);
    assert.equal(afterClickAway.stillRecording, false, 'Click-away mousedown must cancel armed capture immediately');
    assert.equal(afterClickAway.text, 'Ctrl+Shift+E', 'Click-away must preserve original binding');

    // Arm view.toggleSplit, then click the same button (mousedown + mouseup + click) -> cancels without re-arming
    await evalJS(`document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.click()`);
    await until(win, `document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.getAttribute('data-shortcut-recording') === 'true'`);
    await evalJS(`(() => {
      const btn = document.querySelector('[data-shortcut-action="view.toggleSplit"]');
      btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      btn.click();
    })()`);
    await sleep(60);
    const afterSelfClick = await evalJS(`Boolean(document.querySelector('[data-shortcut-recording="true"]'))`);
    assert.equal(afterSelfClick, false, 'Clicking the armed button again must cancel without re-arming');

    // Reserved shortcut (Ctrl+C) and conflicting shortcut (Ctrl+S) must show error feedback and stay unchanged
    await evalJS(`document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.click()`);
    await until(win, `document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.getAttribute('data-shortcut-recording') === 'true'`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(60);
    const reservedErr = await evalJS(`({
      feedback: document.querySelector('[data-shortcut-feedback="true"]')?.textContent || '',
      isError: document.querySelector('[data-shortcut-feedback="true"]')?.classList.contains('is-error') || false,
      stillRecording: Boolean(document.querySelector('[data-shortcut-recording="true"]')),
    })`);
    assert.equal(reservedErr.isError, true, 'Reserved shortcut Ctrl+C must display error feedback');
    assert.ok(reservedErr.feedback.length > 0, 'Reserved error feedback must be non-empty');
    assert.equal(reservedErr.stillRecording, true, 'Recorder stays armed after rejected key so user can press another');

    // Conflicting observable global shortcut (Ctrl+E) must show conflict error AND NOT toggle viewMode!
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(60);
    const conflictErr = await evalJS(`({
      feedback: document.querySelector('[data-shortcut-feedback="true"]')?.textContent || '',
      viewMode: JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}').viewMode,
    })`);
    assert.ok(conflictErr.feedback.includes('Ctrl+E'), `Conflict message should mention Ctrl+E, got: ${conflictErr.feedback}`);
    assert.equal(conflictErr.viewMode, 'read', 'Armed shortcut recorder must block observable global Ctrl+E from firing');
    console.log('PASS [WP2 2/4] Capture-phase recorder safety (Escape, click-away, self-click, reserved/conflict) verified');

    // -------------------------------------------------------------------------
    // WP2-3: Rebind persistence, live UI hints, old/new dispatch, reset conflict guard & Reset All
    // -------------------------------------------------------------------------
    // Still armed on view.toggleSplit -> press Alt+S to rebind
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', altKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(80);
    const afterRebind = await evalJS(`(() => {
      const saved = JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}');
      return {
        btnText: document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.textContent || '',
        splitTitle: document.querySelector('button[data-view-mode="split"]')?.getAttribute('title') || '',
        persisted: saved.shortcuts?.['view.toggleSplit'] || '',
        hasResetAll: Boolean(document.querySelector('[data-action="reset-all-shortcuts"]')),
      };
    })()`);
    assert.equal(afterRebind.btnText, 'Alt+S', 'Shortcut button should show rebound Alt+S');
    assert.ok(afterRebind.splitTitle.includes('Alt+S'), `TitleBar split tooltip must update live, got: ${afterRebind.splitTitle}`);
    assert.equal(afterRebind.persisted, 'Alt+S', 'Rebound shortcut must persist to localStorage');
    assert.equal(afterRebind.hasResetAll, true, 'Reset All button must appear when custom overrides exist');

    // Close Settings and verify CommandPalette live hint + old Ctrl+Shift+E inert + new Alt+S works
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.settings-popover')`);

    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.palette-modal'))`);
    const paletteShortcut = await evalJS(`(() => {
      const splitItem = document.querySelector('[data-palette-id="action:toggle-split"]');
      return splitItem?.querySelector('.palette-item-kbd')?.textContent || '';
    })()`);
    assert.equal(paletteShortcut, 'Alt+S', 'CommandPalette must reflect live custom shortcut Alt+S');
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.palette-modal')`);

    // Reload the window and confirm Alt+S persists and continues to work while old Ctrl+Shift+E stays inert
    await win.reload();
    await until(
      win,
      `Boolean(document.querySelector('.md-body')?.textContent?.includes('alpha-needle'))`
    );
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(100);
    st = await getViewState();
    assert.equal(st.viewMode, 'read', 'Old Ctrl+Shift+E must remain inert after reload');

    // New Alt+S enters Split and toggles back to Read post-reload
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', altKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    st = await getViewState();
    assert.equal(st.viewMode, 'split', 'Custom Alt+S must toggle into Split mode after reload');
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', altKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.editor-textarea')`);

    // Reopen Settings -> General, assign view.toggleFocus to Ctrl+Shift+E, then test single-row Reset conflict guard
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-shortcut-action="view.toggleFocus"]'))`);

    await evalJS(`document.querySelector('[data-shortcut-action="view.toggleFocus"]')?.click()`);
    await until(win, `document.querySelector('[data-shortcut-action="view.toggleFocus"]')?.getAttribute('data-shortcut-recording') === 'true'`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(80);

    // Now attempting to reset view.toggleSplit back to Ctrl+Shift+E must be blocked by conflict with view.toggleFocus
    await evalJS(`document.querySelector('[data-shortcut-reset="view.toggleSplit"]')?.click()`);
    await sleep(60);
    const resetConflict = await evalJS(`({
      isError: document.querySelector('[data-shortcut-feedback="true"]')?.classList.contains('is-error') || false,
      splitText: document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.textContent || '',
    })`);
    assert.equal(resetConflict.isError, true, 'Single-row reset into an occupied default must show conflict error');
    assert.equal(resetConflict.splitText, 'Alt+S', 'Blocked single-row reset must preserve Alt+S');

    // Reset All clears all overrides cleanly
    await evalJS(`document.querySelector('[data-action="reset-all-shortcuts"]')?.click()`);
    await sleep(80);
    const afterResetAll = await evalJS(`(() => {
      const saved = JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}');
      return {
        splitText: document.querySelector('[data-shortcut-action="view.toggleSplit"]')?.textContent || '',
        focusText: document.querySelector('[data-shortcut-action="view.toggleFocus"]')?.textContent || '',
        overridesCount: Object.keys(saved.shortcuts || {}).length,
        hasResetAll: Boolean(document.querySelector('[data-action="reset-all-shortcuts"]')),
      };
    })()`);
    assert.equal(afterResetAll.splitText, 'Ctrl+Shift+E', 'Reset All must restore view.toggleSplit default');
    assert.equal(afterResetAll.focusText, 'Ctrl+Shift+F', 'Reset All must restore view.toggleFocus default');
    assert.equal(afterResetAll.overridesCount, 0, 'Reset All must clear persisted shortcut overrides');
    assert.equal(afterResetAll.hasResetAll, false, 'Reset All button must hide when no custom bindings remain');

    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.settings-popover')`);
    console.log('PASS [WP2 3/4] Rebind persistence, live UI hints, dispatch swap, reset conflict & Reset All verified');

    // -------------------------------------------------------------------------
    // WP2-4: B14 FindBar re-focus & text selection when Ctrl+F pressed while already open
    // -------------------------------------------------------------------------
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'alpha');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
    })()`);
    await sleep(80);
    const blurredBeforeRefocus = await evalJS(
      `document.activeElement !== document.querySelector('.find-input')`
    );
    assert.equal(blurredBeforeRefocus, true, 'Find input should be blurred before re-focus test');

    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(80);
    const afterRefocus = await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      return {
        isFocused: document.activeElement === input,
        selectionStart: input?.selectionStart ?? -1,
        selectionEnd: input?.selectionEnd ?? -1,
        value: input?.value || '',
      };
    })()`);
    assert.equal(afterRefocus.isFocused, true, 'Ctrl+F while FindBar is open must re-focus .find-input');
    assert.equal(afterRefocus.selectionStart, 0, 'Re-focused FindBar input must select query from start');
    assert.equal(afterRefocus.selectionEnd, 5, 'Re-focused FindBar input must select entire query');
    console.log('PASS [WP2 4/4] FindBar re-focus & selection on repeated Ctrl+F (B14) verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
};
