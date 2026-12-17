'use strict';

const { BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(win, expr, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const val = await win.webContents.executeJavaScript(expr, true);
    if (val) return val;
    await sleep(50);
  }
  assert.fail(`Timed out waiting for: ${expr}`);
}

function buildLongDoc(title, prefix) {
  const lines = [
    `# ${title}`,
    '',
    'Searchable alpha-token and ![Diagram](./diagram.png) for S1 verification.',
    '',
  ];
  for (let s = 1; s <= 10; s += 1) {
    lines.push(`## ${prefix} Section ${s}`);
    lines.push('');
    for (let p = 1; p <= 5; p += 1) {
      lines.push(
        `${prefix} S${s}P${p}: Archival prose with alpha-token to produce reliable multi-screen scroll height for layout and scroll isolation checks.`
      );
      lines.push('');
    }
  }
  return lines.join('\n');
}

module.exports = async function testS1Stability({ url, tmpDir }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 's1-stability-'));
  const docAPath = path.join(workDir, 'doc-alpha-very-long-filename-for-narrow-check.md');
  const docBPath = path.join(workDir, 'doc-beta.md');
  const conflictPath = path.join(workDir, 'conflict-doc.md');
  const imgPath = path.join(workDir, 'diagram.png');

  // Minimal valid 1x1 PNG
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  fs.writeFileSync(imgPath, pngBytes);
  const docAContent = buildLongDoc('Alpha Stability Doc', 'Alpha');
  const docBContent = buildLongDoc('Beta Stability Doc', 'Beta');
  const conflictContent = '# Conflict Base\n\nOriginal v1\n';
  fs.writeFileSync(docAPath, docAContent, 'utf8');
  fs.writeFileSync(docBPath, docBContent, 'utf8');
  fs.writeFileSync(conflictPath, conflictContent, 'utf8');

  const preloadPath = path.join(workDir, 's1-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge } = require('electron');

const workDir = ${JSON.stringify(workDir)};
const docAPath = ${JSON.stringify(docAPath)};
const docBPath = ${JSON.stringify(docBPath)};
const conflictPath = ${JSON.stringify(conflictPath)};
const norm = (p) => String(p || '').replace(/\\\\/g, '/').toLowerCase();

const diskFiles = new Map([
  [norm(docAPath), { filePath: docAPath, dir: workDir, name: ${JSON.stringify(path.basename(docAPath))}, content: ${JSON.stringify(docAContent)}, mtimeMs: 1000, encoding: 'utf-8', lineEnding: '\\n', hasBom: false }],
  [norm(docBPath), { filePath: docBPath, dir: workDir, name: ${JSON.stringify(path.basename(docBPath))}, content: ${JSON.stringify(docBContent)}, mtimeMs: 1000, encoding: 'utf-8', lineEnding: '\\n', hasBom: false }],
  [norm(conflictPath), { filePath: conflictPath, dir: workDir, name: ${JSON.stringify(path.basename(conflictPath))}, content: ${JSON.stringify(conflictContent)}, mtimeMs: 1000, encoding: 'utf-8', lineEnding: '\\n', hasBom: false }],
]);

const state = {
  writes: [],
  openFileQueue: [],
  externalChangeCb: null,
  requestCloseCb: null,
  closeConfirmed: 0,
  overwritePrompts: 0,
};

contextBridge.exposeInMainWorld('__S1__', {
  setDiskFile: (filePath, patch) => {
    const k = norm(filePath);
    const prev = diskFiles.get(k);
    if (prev) diskFiles.set(k, { ...prev, ...patch });
  },
  emitExternalChange: (payload) => {
    const k = norm(payload.filePath);
    const prev = diskFiles.get(k);
    if (prev) {
      diskFiles.set(k, {
        ...prev,
        content: payload.content,
        mtimeMs: payload.mtimeMs,
        encoding: payload.encoding ?? prev.encoding,
        lineEnding: payload.lineEnding ?? prev.lineEnding,
        hasBom: payload.hasBom !== undefined ? payload.hasBom : prev.hasBom,
      });
    }
    state.externalChangeCb?.(payload);
  },
  queueOpenFiles: (paths) => {
    state.openFileQueue.push(paths);
  },
  getState: () => ({
    writes: state.writes,
    closeConfirmed: state.closeConfirmed,
    overwritePrompts: state.overwritePrompts,
  }),
  clearWrites: () => {
    state.writes = [];
  },
  triggerRequestClose: () => state.requestCloseCb?.(),
  paths: { docAPath, docBPath, conflictPath, workDir },
});

contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => docAPath,
  readFile: async (p) => {
    const f = diskFiles.get(norm(p));
    if (!f) return { ok: false, error: 'not found' };
    return {
      ok: true,
      filePath: f.filePath,
      dir: f.dir,
      name: f.name,
      content: f.content,
      mtimeMs: f.mtimeMs,
      encoding: f.encoding,
      lineEnding: f.lineEnding,
      hasBom: f.hasBom,
    };
  },
  writeFile: async (filePath, content, options) => {
    const k = norm(filePath);
    const f = diskFiles.get(k);
    state.writes.push({ filePath, content, options });
    if (f) {
      f.content = content;
      f.mtimeMs = (f.mtimeMs || 1000) + 1000;
      if (options?.lineEnding) f.lineEnding = options.lineEnding;
      if (options?.hasBom !== undefined) f.hasBom = Boolean(options.hasBom);
      return { ok: true, filePath, mtimeMs: f.mtimeMs };
    }
    return { ok: true, filePath, mtimeMs: Date.now() };
  },
  statPath: async (p) => {
    if (norm(p) === norm(workDir)) return { ok: true, isDirectory: true, isFile: false, ext: '' };
    const f = diskFiles.get(norm(p));
    return { ok: Boolean(f), isDirectory: false, isFile: Boolean(f), ext: '.md' };
  },
  openFileDialog: async () => state.openFileQueue.shift() || null,
  saveAsDialog: async () => ({ ok: false, canceled: true }),
  openFolderDialog: async () => null,
  readFolderTree: async () => ({ ok: false }),
  watchFile: async () => true,
  watchFolder: async () => true,
  exportPdf: async () => ({ ok: false, canceled: true }),
  exportHtml: async () => ({ ok: false, canceled: true }),
  exportPng: async () => ({ ok: false, canceled: true }),
  openExternal: async () => true,
  openLocalPath: async () => true,
  revealInExplorer: async () => true,
  setThemeOverlay: async () => {},
  setLanguage: async () => {},
  checkForUpdate: async () => null,
  listCustomThemes: async () => [],
  pinGetState: async () => ({
    items: [],
    activeId: null,
    bounds: { width: 390, height: 430, expandedHeight: 430, collapsed: false, alwaysOnTop: true, opacity: 1 },
    visible: false,
  }),
  pinSyncAppearance: async () => {},
  confirmOverwriteConflict: async () => {
    state.overwritePrompts += 1;
    return true;
  },
  confirmClose: async () => {
    state.closeConfirmed += 1;
  },
  getPathForFile: () => '',
  onFileExternalChange: (cb) => {
    state.externalChangeCb = cb;
    return () => {
      if (state.externalChangeCb === cb) state.externalChangeCb = null;
    };
  },
  onFolderChanged: () => () => {},
  onOpenPathFromOS: () => () => {},
  onRequestClose: (cb) => {
    state.requestCloseCb = cb;
    return () => {
      if (state.requestCloseCb === cb) state.requestCloseCb = null;
    };
  },
  onUpdateProgress: () => () => {},
  onPinStateChanged: () => () => {},
  onJumpToSource: () => () => {},
});
`,
    'utf8'
  );

  const winOptions = {
    show: false,
    width: 1280,
    height: 820,
    minWidth: 780,
    minHeight: 540,
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#FAF9F5',
            symbolColor: '#3D3929',
            height: 44,
          },
        }
      : {}),
    webPreferences: {
      partition: `s1-stability-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  };

  const win = new BrowserWindow(winOptions);
  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[S1 RENDERER]', details.message);
  });

  try {
    await win.loadURL(`${url}/?lang=en`);
    await evalJS(`(() => {
      localStorage.setItem('folio-md-settings-v2', JSON.stringify({
        theme: 'claude-light',
        fontStyle: 'editorial',
        fontSize: 16,
        contentWidth: 'comfortable',
        language: 'en',
        showLeftSidebar: true,
        showRightOutline: true,
        leftSidebarTab: 'files',
        viewMode: 'read',
        editorMode: 'live',
        focusMode: false,
        lastFolderPath: null,
        recentFiles: [],
        shortcuts: {},
      }));
      localStorage.removeItem('folio-md-session-v1');
    })()`);
    await win.reload();
    await until(win, `Boolean(document.querySelector('.md-body')?.textContent?.includes('Alpha Stability Doc'))`);

    // -------------------------------------------------------------------------
    // [S1 1/7] UB-01: Topbar right drag shoulder, medium/narrow drag gap & .tabbar drag
    // -------------------------------------------------------------------------
    const measureTopbar = () =>
      evalJS(`(() => {
        const vw = window.innerWidth;
        const wcoRect = navigator.windowControlsOverlay?.getTitlebarAreaRect?.();
        const overlayLeft = wcoRect && wcoRect.width > 0 ? wcoRect.x + wcoRect.width : vw - 138;
        const topbar = document.querySelector('.topbar');
        const left = document.querySelector('.topbar-left');
        const crumb = document.querySelector('.doc-title-crumb');
        const center = document.querySelector('.topbar-center');
        const pill = document.querySelector('.mode-pill');
        const right = document.querySelector('.topbar-right');
        const actions = document.querySelector('.topbar-right-actions');
        const saveBtn = document.querySelector('.topbar-save-btn');
        const saveLabel = document.querySelector('.topbar-save-label');
        const actionButtons = Array.from(actions.querySelectorAll(':scope > button, :scope > .popover-anchor > button'));
        const maxBtnRight = Math.max(...actionButtons.map((b) => b.getBoundingClientRect().right));
        const tbR = topbar.getBoundingClientRect();
        const crR = crumb ? crumb.getBoundingClientRect() : null;
        const pR = pill.getBoundingClientRect();
        const aR = actions.getBoundingClientRect();
        const saveStyle = saveBtn ? getComputedStyle(saveBtn) : null;
        const saveRect = saveBtn ? saveBtn.getBoundingClientRect() : null;
        return {
          vw,
          overlayLeft,
          topbarWidth: tbR.width,
          topbarPaddingRight: parseFloat(getComputedStyle(topbar).paddingRight),
          topbarDrag: getComputedStyle(topbar).webkitAppRegion,
          rightDrag: getComputedStyle(right).webkitAppRegion,
          actionsDrag: getComputedStyle(actions).webkitAppRegion,
          shoulderWidth: overlayLeft - aR.right,
          leftDragGap: aR.left - pR.right,
          crumbRight: crR ? crR.right : 0,
          pillLeft: pR.left,
          actionsRight: aR.right,
          maxBtnRight,
          saveLabelDisplay: saveLabel ? getComputedStyle(saveLabel).display : null,
          saveBtnPaddingLeft: saveStyle ? parseFloat(saveStyle.paddingLeft) : null,
          saveBtnPaddingRight: saveStyle ? parseFloat(saveStyle.paddingRight) : null,
          saveBtnWidth: saveRect ? saveRect.width : null,
          hasSaveBtn: Boolean(saveBtn),
        };
      })()`);

    // Check clean state across widths with sidebar open
    for (const width of [1280, 1024, 960, 882, 780]) {
      win.setContentSize(width, 720);
      await sleep(80);
      const m = await measureTopbar();
      assert.equal(m.topbarDrag, 'drag', `Topbar must be draggable at W=${width}`);
      assert.equal(m.rightDrag, 'drag', `.topbar-right must be draggable at W=${width}`);
      assert.equal(m.actionsDrag, 'no-drag', `.topbar-right-actions must stay no-drag at W=${width}`);
      assert.ok(
        m.topbarPaddingRight >= 172,
        `Topbar padding-right must reserve >=172px at W=${width}, got ${m.topbarPaddingRight}`
      );
      assert.ok(
        m.shoulderWidth >= 32,
        `Clear right drag shoulder before Windows Minimize must be >=32px at W=${width} (clean), got ${m.shoulderWidth.toFixed(1)}`
      );
      assert.ok(
        m.leftDragGap >= 24,
        `Draggable gap between mode pill and right actions must be >=24px at W=${width} (clean), got ${m.leftDragGap.toFixed(1)}`
      );
      assert.ok(
        m.crumbRight <= m.pillLeft + 1,
        `Doc title crumb must not overlap mode pill at W=${width} (clean): ${m.crumbRight} > ${m.pillLeft}`
      );
      assert.ok(
        m.maxBtnRight <= m.actionsRight + 1,
        `Action buttons must not overflow .topbar-right-actions at W=${width} (clean)`
      );
    }

    // Dirty the tab via Source editor so the Save button appears, return to Read (so Outline button is ALSO visible -> maximum button count!)
    win.setContentSize(1280, 720);
    await sleep(60);
    await evalJS(`document.querySelector('[data-view-mode="split"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, ta.value + '\\nDirty line for UB-01\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.topbar-save-btn'))`);
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-action="toggle-outline"]'))`);

    for (const width of [1280, 1024, 960, 882, 780]) {
      win.setContentSize(width, 720);
      await sleep(80);
      const m = await measureTopbar();
      assert.equal(m.hasSaveBtn, true, `Save button must be rendered in dirty state at W=${width}`);
      assert.ok(
        m.shoulderWidth >= 32,
        `Clear right drag shoulder before Windows Minimize must be >=32px at W=${width} (dirty), got ${m.shoulderWidth.toFixed(1)}`
      );
      assert.ok(
        m.leftDragGap >= 24,
        `Draggable gap between mode pill and right actions must be >=24px at W=${width} (dirty), got ${m.leftDragGap.toFixed(1)}`
      );
      assert.ok(
        m.crumbRight <= m.pillLeft + 1,
        `Doc title crumb must not overlap mode pill at W=${width} (dirty): ${m.crumbRight} > ${m.pillLeft}`
      );
      assert.ok(
        m.maxBtnRight <= m.actionsRight + 1,
        `Action buttons must not overflow .topbar-right-actions at W=${width} (dirty)`
      );
      if (width === 780) {
        assert.equal(
          m.saveLabelDisplay,
          'none',
          'Save button label must compact to icon-only at narrow minimum width W=780'
        );
        assert.ok(
          m.saveBtnPaddingLeft <= 5 && m.saveBtnPaddingRight <= 5 && m.saveBtnWidth <= 28,
          `Save button compaction CSS must actually apply at W=780 (got pad=${m.saveBtnPaddingLeft}/${m.saveBtnPaddingRight}, width=${m.saveBtnWidth})`
        );
      }
      if (width === 882) {
        assert.equal(
          m.saveLabelDisplay,
          'none',
          'Save button label must compact at narrow container width W=882 (topbarWidth<=680)'
        );
        assert.ok(
          m.saveBtnPaddingLeft <= 8 && m.saveBtnPaddingRight <= 8,
          `Save button padding must compact to <=7px at W=882 (got ${m.saveBtnPaddingLeft}/${m.saveBtnPaddingRight})`
        );
      }
      if (width === 1280) {
        assert.notEqual(
          m.saveLabelDisplay,
          'none',
          'Save button label must remain visible at wide width W=1280'
        );
        assert.equal(
          m.saveBtnPaddingLeft,
          11,
          `Save button keeps default 11px horizontal padding at W=1280, got ${m.saveBtnPaddingLeft}`
        );
      }
    }

    // Open Doc B so .tabbar renders and verify .tabbar drag & zero right-edge dead zone
    win.setContentSize(1280, 820);
    await sleep(60);
    await evalJS(`window.__S1__.queueOpenFiles([window.__S1__.paths.docBPath])`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, bubbles: true }))`);
    await until(win, `document.querySelectorAll('.doc-tab').length === 2`);

    const tabbarDrag = await evalJS(`(() => {
      const tb = document.querySelector('.tabbar');
      const spacer = document.querySelector('.tabbar-drag-spacer');
      const tabs = Array.from(document.querySelectorAll('.doc-tab'));
      const addBtn = document.querySelector('.tab-add-btn');
      const tbR = tb.getBoundingClientRect();
      const spR = spacer.getBoundingClientRect();
      return {
        tabbarDrag: getComputedStyle(tb).webkitAppRegion,
        tabbarPaddingRight: parseFloat(getComputedStyle(tb).paddingRight),
        spacerDrag: getComputedStyle(spacer).webkitAppRegion,
        spacerReachesRightEdge: Math.abs(spR.right - tbR.right) <= 1.5,
        allTabsNoDrag: tabs.every((t) => getComputedStyle(t).webkitAppRegion === 'no-drag'),
        addBtnNoDrag: getComputedStyle(addBtn).webkitAppRegion === 'no-drag',
      };
    })()`);
    assert.deepEqual(tabbarDrag, {
      tabbarDrag: 'drag',
      tabbarPaddingRight: 0,
      spacerDrag: 'drag',
      spacerReachesRightEdge: true,
      allTabsNoDrag: true,
      addBtnNoDrag: true,
    });
    console.log('PASS [S1 1/7] UB-01 topbar drag shoulder/gap across 780..1280px (clean & dirty) and .tabbar drag verified');

    // -------------------------------------------------------------------------
    // [S1 2/7] UX-01/SH-02 (Topbar stacking > FindBar) & RT-02 (FindBar clears .editor-toolbar)
    // -------------------------------------------------------------------------
    // Open FindBar and then Settings popover in Read mode
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-bar'))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);

    const stackingRead = await evalJS(`(() => {
      const topbar = document.querySelector('.topbar');
      const pop = document.querySelector('.settings-popover');
      const find = document.querySelector('.find-bar');
      const pR = pop.getBoundingClientRect();
      const fR = find.getBoundingClientRect();
      const ox1 = Math.max(pR.left, fR.left);
      const oy1 = Math.max(pR.top, fR.top);
      const ox2 = Math.min(pR.right, fR.right);
      const oy2 = Math.min(pR.bottom, fR.bottom);
      const overlaps = ox2 > ox1 && oy2 > oy1;
      const cx = overlaps ? (ox1 + ox2) / 2 : pR.left + pR.width / 2;
      const cy = overlaps ? (oy1 + oy2) / 2 : pR.top + 16;
      const hit = document.elementFromPoint(cx, cy);
      return {
        topbarZ: parseInt(getComputedStyle(topbar).zIndex, 10),
        findZ: parseInt(getComputedStyle(find).zIndex, 10),
        overlaps,
        hitInsidePopover: Boolean(hit && pop.contains(hit)),
        hitInsideFindBar: Boolean(hit && find.contains(hit)),
      };
    })()`);
    assert.ok(stackingRead.topbarZ > stackingRead.findZ, `Topbar z-index (${stackingRead.topbarZ}) must exceed FindBar (${stackingRead.findZ})`);
    assert.equal(stackingRead.hitInsidePopover, true, 'Settings popover must hit-test ABOVE FindBar at overlapping region');
    assert.equal(stackingRead.hitInsideFindBar, false, 'FindBar must NOT intercept clicks over Settings popover');

    // Escape #1 closes Settings popover (topmost visually), Escape #2 closes FindBar
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.settings-popover')`);
    assert.equal(await evalJS(`Boolean(document.querySelector('.find-bar'))`), true, 'Escape #1 must close only Settings popover');

    // Also verify Export .popover-menu paints/hit-tests above FindBar while modal overlays stay above Topbar
    await evalJS(`document.querySelector('[data-action="export-menu"]').click()`);
    await until(win, `Boolean(document.querySelector('.popover-menu.compact'))`);
    const exportStacking = await evalJS(`(() => {
      const pop = document.querySelector('.popover-menu.compact');
      const find = document.querySelector('.find-bar');
      const pR = pop.getBoundingClientRect();
      const fR = find.getBoundingClientRect();
      const ox1 = Math.max(pR.left, fR.left);
      const oy1 = Math.max(pR.top, fR.top);
      const ox2 = Math.min(pR.right, fR.right);
      const oy2 = Math.min(pR.bottom, fR.bottom);
      const overlaps = ox2 > ox1 && oy2 > oy1;
      const cx = overlaps ? (ox1 + ox2) / 2 : pR.left + pR.width / 2;
      const cy = overlaps ? (oy1 + oy2) / 2 : pR.top + 16;
      const hit = document.elementFromPoint(cx, cy);
      return {
        hitInsideExport: Boolean(hit && pop.contains(hit)),
        hitInsideFindBar: Boolean(hit && find.contains(hit)),
      };
    })()`);
    assert.equal(exportStacking.hitInsideExport, true, 'Export popover must hit-test ABOVE FindBar');
    assert.equal(exportStacking.hitInsideFindBar, false, 'FindBar must NOT intercept Export popover');
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.popover-menu')`);

    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.find-bar')`);

    // RT-02: Verify FindBar clears .editor-toolbar & .editor-mode-switch across Live, WYSIWYG, and Source at wide & narrow widths
    await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-toolbar'))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-bar'))`);

    for (const editorMode of ['live', 'wysiwyg', 'source']) {
      await evalJS(`document.querySelector('[data-editor-mode="${editorMode}"]')?.click()`);
      if (editorMode === 'live') await until(win, `Boolean(document.querySelector('.live-editor-cm'))`);
      if (editorMode === 'wysiwyg') await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);
      if (editorMode === 'source') await until(win, `Boolean(document.querySelector('.editor-textarea'))`);

      for (const w of [1280, 780]) {
        win.setContentSize(w, 680);
        await sleep(120);
        const geo = await evalJS(`(() => {
          const toolbar = document.querySelector('.editor-toolbar');
          const switcher = document.querySelector('.editor-mode-switch');
          const findBar = document.querySelector('.find-bar');
          const tR = toolbar.getBoundingClientRect();
          const sR = switcher.getBoundingClientRect();
          const fR = findBar.getBoundingClientRect();
          const hit = document.elementFromPoint(sR.left + sR.width / 2, sR.top + sR.height / 2);
          return {
            toolbarBottom: tR.bottom,
            findBarTop: fR.top,
            modeSwitchClickable: Boolean(hit && switcher.contains(hit)),
          };
        })()`);
        assert.ok(
          geo.findBarTop >= geo.toolbarBottom - 0.5,
          `RT-02: FindBar (top=${geo.findBarTop}) must sit below .editor-toolbar (bottom=${geo.toolbarBottom}) in ${editorMode} @ W=${w}`
        );
        assert.equal(
          geo.modeSwitchClickable,
          true,
          `RT-02: .editor-mode-switch must remain clickable in ${editorMode} @ W=${w}`
        );
      }
    }

    // Close FindBar & restore width + Read mode
    win.setContentSize(1280, 820);
    await sleep(60);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.find-bar')`);
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane'))`);
    console.log('PASS [S1 2/7] UX-01/SH-02 popover stacking above FindBar & RT-02 FindBar clearing .editor-toolbar verified');

    // -------------------------------------------------------------------------
    // [S1 3/7] UX-02/SH-03: Focus Mode Settings & Export popover opacity
    // -------------------------------------------------------------------------
    const flushOpacity = () =>
      evalJS(`(() => {
        const tb = document.querySelector('.topbar');
        const pop = document.querySelector('.popover-menu');
        for (const anim of tb.getAnimations()) anim.finish();
        if (pop) {
          for (const anim of pop.getAnimations()) anim.finish();
        }
        return {
          className: tb.className,
          hasMenuOpen: tb.classList.contains('menu-open'),
          topbarOpacity: parseFloat(getComputedStyle(tb).opacity),
          popOpacity: pop ? parseFloat(getComputedStyle(pop).opacity) : null,
          matchesOpenRule: tb.matches('.app-shell.focus-mode .topbar:is(:hover, :focus-within, .menu-open)'),
        };
      })()`);

    win.webContents.sendInputEvent({ type: 'mouseMove', x: 640, y: 400 });
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `document.querySelector('.app-shell')?.classList.contains('focus-mode')`);
    await evalJS(`document.activeElement?.blur?.()`);
    await sleep(60);
    const idleFocus = await flushOpacity();
    assert.ok(
      idleFocus.topbarOpacity < 0.25,
      `Focus mode idle topbar should dim to 0.08, got ${JSON.stringify(idleFocus)}`
    );

    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`document.activeElement?.blur?.()`);
    await sleep(60);
    const settingsFocusState = await flushOpacity();
    assert.equal(settingsFocusState.hasMenuOpen, true, 'Topbar must carry .menu-open while Settings popover is open');
    assert.equal(settingsFocusState.topbarOpacity, 1, 'Focus mode topbar must stay opacity: 1 while Settings popover is open');
    assert.equal(settingsFocusState.popOpacity, 1, 'Settings popover must stay fully opaque in Focus mode');

    // Close Settings, open Export menu, blur, verify opacity stays 1
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.settings-popover')`);
    await evalJS(`document.querySelector('[data-action="export-menu"]').click()`);
    await until(win, `Boolean(document.querySelector('.popover-menu.compact'))`);
    await evalJS(`document.activeElement?.blur?.()`);
    await sleep(60);
    const exportFocusState = await flushOpacity();
    assert.equal(exportFocusState.hasMenuOpen, true, 'Topbar must carry .menu-open while Export popover is open');
    assert.equal(exportFocusState.topbarOpacity, 1, 'Focus mode topbar must stay opacity: 1 while Export popover is open');
    assert.equal(exportFocusState.popOpacity, 1, 'Export popover must stay fully opaque in Focus mode');

    // Close Export menu & exit Focus Mode
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.popover-menu')`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.app-shell')?.classList.contains('focus-mode')`);
    console.log('PASS [S1 3/7] UX-02/SH-03 Focus Mode Settings & Export popover opacity verified');

    // -------------------------------------------------------------------------
    // [S1 4/7] UX-04/SH-12: Modal shortcut isolation & Ctrl+K closing CommandPalette
    // -------------------------------------------------------------------------
    // Open MediaLightbox on the image in Doc B
    await until(win, `Boolean(document.querySelector('.preview-pane article img'))`);
    await evalJS(`document.querySelector('.preview-pane article img').click()`);
    await until(win, `Boolean(document.querySelector('.lightbox-modal'))`);

    const beforeLightboxShortcuts = await evalJS(`({
      tabCount: document.querySelectorAll('.doc-tab').length,
      fontSize: JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}').fontSize,
    })`);

    // Dispatch background shortcuts while Lightbox is open -> ALL must be blocked
    await evalJS(`(() => {
      const combos = [
        { key: 'f', code: 'KeyF', ctrlKey: true },
        { key: ',', code: 'Comma', ctrlKey: true },
        { key: 'e', code: 'KeyE', ctrlKey: true },
        { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true },
        { key: 'w', code: 'KeyW', ctrlKey: true },
        { key: 'n', code: 'KeyN', ctrlKey: true },
        { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true },
        { key: '=', code: 'Equal', ctrlKey: true },
      ];
      for (const c of combos) {
        window.dispatchEvent(new KeyboardEvent('keydown', { ...c, bubbles: true, cancelable: true }));
      }
    })()`);
    await sleep(100);
    const afterLightboxShortcuts = await evalJS(`({
      lightboxOpen: Boolean(document.querySelector('.lightbox-modal')),
      findOpen: Boolean(document.querySelector('.find-bar')),
      settingsOpen: Boolean(document.querySelector('.settings-popover')),
      focusMode: Boolean(document.querySelector('.app-shell')?.classList.contains('focus-mode')),
      viewMode: JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}').viewMode,
      tabCount: document.querySelectorAll('.doc-tab').length,
      fontSize: JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}').fontSize,
    })`);
    assert.deepEqual(afterLightboxShortcuts, {
      lightboxOpen: true,
      findOpen: false,
      settingsOpen: false,
      focusMode: false,
      viewMode: 'read',
      tabCount: beforeLightboxShortcuts.tabCount,
      fontSize: beforeLightboxShortcuts.fontSize,
    });

    // Lightbox's own keyboard zoom (+ / 1) still works cleanly
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))`);
    await sleep(40);
    assert.equal(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim()`),
      '125%',
      'Lightbox zoom shortcut + must keep working after blocked background shortcuts'
    );
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.lightbox-modal')`);

    // CommandPalette: open via Ctrl+K, verify background shortcuts blocked while open, then toggle CLOSED via Ctrl+K while .palette-input is focused
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `document.activeElement === document.querySelector('.palette-input')`);

    await evalJS(`(() => {
      const input = document.querySelector('.palette-input');
      const combos = [
        { key: 'f', code: 'KeyF', ctrlKey: true },
        { key: ',', code: 'Comma', ctrlKey: true },
        { key: 'e', code: 'KeyE', ctrlKey: true },
        { key: 'w', code: 'KeyW', ctrlKey: true },
      ];
      for (const c of combos) {
        input.dispatchEvent(new KeyboardEvent('keydown', { ...c, bubbles: true, cancelable: true }));
      }
    })()`);
    await sleep(80);
    const duringPalette = await evalJS(`({
      paletteOpen: Boolean(document.querySelector('.palette-modal')),
      findOpen: Boolean(document.querySelector('.find-bar')),
      settingsOpen: Boolean(document.querySelector('.settings-popover')),
      viewMode: JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}').viewMode,
      tabCount: document.querySelectorAll('.doc-tab').length,
    })`);
    assert.deepEqual(duringPalette, {
      paletteOpen: true,
      findOpen: false,
      settingsOpen: false,
      viewMode: 'read',
      tabCount: beforeLightboxShortcuts.tabCount,
    });

    // Press Ctrl+K directly on focused .palette-input -> must close CommandPalette!
    await evalJS(`document.querySelector('.palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `!document.querySelector('.palette-modal')`);

    // Verify modal overlay z-index stays strictly above Topbar (z-index 80) and Ctrl+K toggles closed even if dispatched on another editable input (10ms focus race)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.palette-backdrop'))`);
    const modalZOrder = await evalJS(`({
      topbarZ: parseInt(getComputedStyle(document.querySelector('.topbar')).zIndex, 10),
      paletteZ: parseInt(getComputedStyle(document.querySelector('.palette-backdrop')).zIndex, 10),
    })`);
    assert.ok(modalZOrder.paletteZ > modalZOrder.topbarZ, 'CommandPalette backdrop must stack strictly above Topbar');
    await evalJS(`(() => {
      const dummy = document.createElement('textarea');
      document.body.appendChild(dummy);
      dummy.focus();
      dummy.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
      dummy.remove();
    })()`);
    await until(win, `!document.querySelector('.palette-modal')`);

    console.log('PASS [S1 4/7] UX-04/SH-12 modal shortcut isolation & Ctrl+K closing CommandPalette verified');

    // -------------------------------------------------------------------------
    // [S1 5/7] PV-04/SH-04: TitleBar Find button toggle clears highlights across panes
    // -------------------------------------------------------------------------
    await evalJS(`document.querySelector('[data-action="find"]').click()`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'alpha-token');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.querySelectorAll('.preview-pane mark.folio-find-hit').length > 0`);

    // Click TitleBar Find button again to close -> highlights must vanish immediately
    await evalJS(`document.querySelector('[data-action="find"]').click()`);
    await until(win, `!document.querySelector('.find-bar')`);
    assert.equal(
      await evalJS(`document.querySelectorAll('.preview-pane mark.folio-find-hit').length`),
      0,
      'Closing FindBar via TitleBar button must clear all preview find highlights'
    );

    // Re-opening FindBar via TitleBar button must start with an empty query
    await evalJS(`document.querySelector('[data-action="find"]').click()`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    assert.equal(await evalJS(`document.querySelector('.find-input').value`), '');

    // Also verify Live Preview clears find highlights on TitleBar Find toggle
    await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="live"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="live"]').click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'alpha-token');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.querySelectorAll('.live-editor-cm .folio-find-hit').length > 0`);
    await evalJS(`document.querySelector('[data-action="find"]').click()`);
    await until(win, `!document.querySelector('.find-bar')`);
    await until(win, `document.querySelectorAll('.live-editor-cm .folio-find-hit').length === 0`);
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane'))`);
    console.log('PASS [S1 5/7] PV-04/SH-04 TitleBar Find toggle clears highlights across Read & Live Preview verified');

    // -------------------------------------------------------------------------
    // [S1 6/7] PV-05/SH-05 (Outline jump consumption) & PV-06/SH-06 (Tab scroll isolation)
    // -------------------------------------------------------------------------
    // Switch to Doc A in Read mode, click Section 8 in Outline -> scroll -> reset to 0 -> WYSIWYG -> Read -> must NOT replay jump!
    await evalJS(`document.querySelectorAll('.doc-tab')[0].click()`);
    await until(win, `document.querySelector('.md-body')?.textContent?.includes('Alpha Stability Doc')`);
    await until(win, `document.querySelectorAll('.outline-rail .toc-item').length >= 8`);

    await evalJS(`(() => {
      const items = Array.from(document.querySelectorAll('.outline-rail .toc-item'));
      const target = items.find((b) => b.textContent.includes('Section 8'));
      target.click();
    })()`);
    await until(win, `(document.querySelector('.preview-pane')?.scrollTop || 0) > 250`);

    // Scroll back to top, visit Edit (WYSIWYG) so PreviewPane unmounts, then return to Read
    await evalJS(`document.querySelector('.preview-pane').scrollTo({ top: 0, behavior: 'instant' })`);
    await sleep(120);
    await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="wysiwyg"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]').click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane'))`);
    await sleep(200);
    const scrollAfterRoundTrip = await evalJS(`document.querySelector('.preview-pane')?.scrollTop || 0`);
    assert.ok(
      scrollAfterRoundTrip < 80,
      `PV-05: Stale previewScrollRequest must NOT replay after WYSIWYG -> Read, got scrollTop=${scrollAfterRoundTrip}`
    );

    // PV-06/SH-06: Scroll Doc A to 80%, switch to Edit (unmount PreviewPane), switch Doc B -> Doc A -> Doc B, switch to Read -> Doc B must stay at top (0)!
    await evalJS(`(() => {
      const p = document.querySelector('.preview-pane');
      p.scrollTo({ top: Math.round((p.scrollHeight - p.clientHeight) * 0.8), behavior: 'instant' });
      p.dispatchEvent(new Event('scroll'));
    })()`);
    await sleep(140);
    const docASavedScroll = await evalJS(`document.querySelector('.preview-pane').scrollTop`);
    assert.ok(docASavedScroll > 400, `Doc A must be deeply scrolled first, got ${docASavedScroll}`);

    // Make sure Doc B is recorded at 0 (unscrolled)
    await evalJS(`document.querySelectorAll('.doc-tab')[1].click()`);
    await until(win, `document.querySelector('.md-body')?.textContent?.includes('Beta Stability Doc')`);
    await evalJS(`document.querySelector('.preview-pane').scrollTo({ top: 0, behavior: 'instant' })`);
    await sleep(100);

    // Enter Edit (WYSIWYG) so PreviewPane unmounts
    await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);

    // Switch to Doc A (queues restoreScrollRequest for Doc A while PreviewPane is unmounted)
    await evalJS(`document.querySelectorAll('.doc-tab')[0].click()`);
    await sleep(100);
    // Switch to Doc B (unscrolled! Must clear Doc A's unconsumed restoreScrollRequest)
    await evalJS(`document.querySelectorAll('.doc-tab')[1].click()`);
    await sleep(100);

    // Return to Read mode on Doc B -> Doc B MUST stay at scrollTop 0!
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane')) && document.querySelector('.md-body')?.textContent?.includes('Beta Stability Doc')`);
    await sleep(200);
    const docBScroll = await evalJS(`document.querySelector('.preview-pane').scrollTop`);
    assert.equal(docBScroll, 0, `PV-06: Doc A's 80% scroll must NOT leak to unscrolled Doc B, got ${docBScroll}`);
    console.log('PASS [S1 6/7] PV-05/SH-05 consumed outline jump & PV-06/SH-06 tab-scoped scroll restore verified');

    // -------------------------------------------------------------------------
    // [S1 7/7] SH-07 (false conflict & revert), VC-01 (Reload EOL/BOM), SH-01 (Keep Local baseline)
    // -------------------------------------------------------------------------
    await evalJS(`window.__S1__.queueOpenFiles([window.__S1__.paths.conflictPath])`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, bubbles: true }))`);
    await until(win, `document.title.includes('conflict-doc.md')`);

    // Switch to Split Source mode for deterministic editing
    await evalJS(`document.querySelector('[data-view-mode="split"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);

    const setSourceValue = (text) =>
      evalJS(`(() => {
        const ta = document.querySelector('.editor-textarea');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, ${JSON.stringify(text)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);

    // Make local edit -> tab is now dirty
    await setSourceValue('# Conflict Base\n\nLocal draft v1\n');
    await until(win, `document.title.includes('● conflict-doc.md')`);

    // SH-07 (a): External mtime-only touch with SAME content as savedContent must NOT show conflict banner
    await evalJS(`window.__S1__.emitExternalChange({
      filePath: window.__S1__.paths.conflictPath,
      content: '# Conflict Base\\n\\nOriginal v1\\n',
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
      mtimeMs: 2000,
    })`);
    await sleep(80);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.conflict-banner'))`),
      false,
      'SH-07: Same-content external mtime change while dirty must NOT trigger false conflict banner'
    );

    // SH-07 (b): Real external change triggers banner; external revert back to savedContent clears banner!
    await evalJS(`window.__S1__.emitExternalChange({
      filePath: window.__S1__.paths.conflictPath,
      content: '# Conflict Base\\n\\nExternal temp change\\n',
      encoding: 'utf-8',
      lineEnding: '\\r\\n',
      hasBom: true,
      mtimeMs: 3000,
    })`);
    await until(win, `Boolean(document.querySelector('.conflict-banner'))`);

    await evalJS(`window.__S1__.emitExternalChange({
      filePath: window.__S1__.paths.conflictPath,
      content: '# Conflict Base\\n\\nOriginal v1\\n',
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
      mtimeMs: 4000,
    })`);
    await until(win, `!document.querySelector('.conflict-banner')`);

    // SH-07 (c): Tab-switch readFile check with same content + newer mtime must NOT trigger false conflict
    await evalJS(`window.__S1__.setDiskFile(window.__S1__.paths.conflictPath, { mtimeMs: 4500 })`);
    await evalJS(`document.querySelectorAll('.doc-tab')[1].click()`);
    await until(win, `document.title.includes('doc-beta.md')`);
    await evalJS(`document.querySelectorAll('.doc-tab')[2].click()`);
    await until(win, `document.title.includes('conflict-doc.md')`);
    await sleep(100);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.conflict-banner'))`),
      false,
      'SH-07: Tab-switch readFile with same content and newer mtime must NOT trigger false conflict'
    );

    // VC-01: External change switches file to CRLF + BOM -> Click Reload -> Next edit + Save preserves CRLF + BOM!
    await evalJS(`window.__S1__.emitExternalChange({
      filePath: window.__S1__.paths.conflictPath,
      content: '# Conflict Base\\n\\nExternal CRLF BOM\\n',
      encoding: 'utf-8',
      lineEnding: '\\r\\n',
      hasBom: true,
      mtimeMs: 5000,
    })`);
    await until(win, `Boolean(document.querySelector('.conflict-banner'))`);
    // Button 0 = Reload
    await evalJS(`document.querySelectorAll('.conflict-actions button')[0].click()`);
    await until(win, `!document.querySelector('.conflict-banner') && !document.title.includes('●')`);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      '# Conflict Base\n\nExternal CRLF BOM\n'
    );

    await evalJS(`window.__S1__.clearWrites()`);
    await setSourceValue('# Conflict Base\n\nExternal CRLF BOM + local\n');
    await until(win, `document.title.includes('● conflict-doc.md')`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }))`);
    await until(win, `window.__S1__.getState().writes.length === 1`);
    const vc01Write = await evalJS(`window.__S1__.getState().writes[0]`);
    assert.equal(vc01Write.options.lineEnding, '\r\n', 'VC-01: Reload must apply external CRLF lineEnding');
    assert.equal(vc01Write.options.hasBom, true, 'VC-01: Reload must apply external hasBom: true');

    // SH-01: Keep Local advances disk baseline so undo stays dirty, Save works, and tab switch never resurrects banner or overwrites
    const baseAfterSave = '# Conflict Base\n\nExternal CRLF BOM + local\n';
    await setSourceValue('# Conflict Base\n\nNew local draft\n');
    await until(win, `document.title.includes('● conflict-doc.md')`);

    await evalJS(`window.__S1__.emitExternalChange({
      filePath: window.__S1__.paths.conflictPath,
      content: '# Conflict Base\\n\\nExternal v2 on disk\\n',
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
      mtimeMs: 9000,
    })`);
    await until(win, `Boolean(document.querySelector('.conflict-banner'))`);

    // Button 1 = Keep Local
    await evalJS(`document.querySelectorAll('.conflict-actions button')[1].click()`);
    await until(win, `!document.querySelector('.conflict-banner')`);

    // (B) Switching away and back while still editing must NOT resurrect the dismissed conflict banner
    await evalJS(`document.querySelectorAll('.doc-tab')[1].click()`);
    await until(win, `document.title.includes('doc-beta.md')`);
    await evalJS(`document.querySelectorAll('.doc-tab')[2].click()`);
    await until(win, `document.title.includes('conflict-doc.md')`);
    await sleep(120);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.conflict-banner'))`),
      false,
      'SH-01: Switching back after Keep Local must NOT resurrect dismissed conflict banner'
    );
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      '# Conflict Base\n\nNew local draft\n',
      'SH-01: Switching back after Keep Local must preserve local draft'
    );

    // (A) Undoing back to pre-conflict text must REMAIN DIRTY (disk has External v2), never silently overwrite on tab switch, and Ctrl+S must write!
    await setSourceValue(baseAfterSave);
    await sleep(80);
    assert.equal(
      await evalJS(`document.title.includes('● conflict-doc.md')`),
      true,
      'SH-01: Undoing back to old pre-conflict text after Keep Local MUST remain dirty because disk holds External v2'
    );

    // Switch away and back -> must NOT silently overwrite local text with External v2!
    await evalJS(`document.querySelectorAll('.doc-tab')[1].click()`);
    await until(win, `document.title.includes('doc-beta.md')`);
    await evalJS(`document.querySelectorAll('.doc-tab')[2].click()`);
    await until(win, `document.title.includes('conflict-doc.md')`);
    await sleep(120);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      baseAfterSave,
      'SH-01: Tab switch after undoing to old text must NOT silently overwrite local text with disk External v2'
    );
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.conflict-banner'))`),
      false,
      'SH-01: Tab switch after undoing to old text must NOT resurrect dismissed conflict banner'
    );

    // Pressing Ctrl+S MUST write local text to disk (NOT no-op!) and inherit acknowledged disk EOL/BOM (LF, false)
    await evalJS(`window.__S1__.clearWrites()`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }))`);
    await until(win, `window.__S1__.getState().writes.length === 1`);
    const sh01Write = await evalJS(`window.__S1__.getState().writes[0]`);
    assert.equal(sh01Write.content, baseAfterSave, 'SH-01: Save after Keep Local + undo must write local content');
    assert.equal(
      sh01Write.options.expectedSavedContent,
      '# Conflict Base\n\nExternal v2 on disk\n',
      'SH-01: Save must pass advanced disk baseline as expectedSavedContent'
    );
    assert.equal(sh01Write.options.lineEnding, '\n', 'SH-01: Keep Local must advance acknowledged disk lineEnding');
    assert.equal(sh01Write.options.hasBom, false, 'SH-01: Keep Local must advance acknowledged disk hasBom');

    // EL-01 renderer side: Verify RootErrorBoundary handles app:request-close by calling confirmClose()
    const crashPreload = path.join(workDir, 's1-crash-preload.cjs');
    fs.writeFileSync(
      crashPreload,
      `'use strict';
const { contextBridge } = require('electron');
let requestCloseCb = null;
let closeConfirmed = 0;
contextBridge.exposeInMainWorld('__S1_CRASH__', {
  triggerClose: () => requestCloseCb?.(),
  getCloseConfirmed: () => closeConfirmed,
});
contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => null,
  readFile: async () => ({ ok: false }),
  writeFile: async () => ({ ok: false }),
  statPath: async () => ({ ok: false }),
  openFileDialog: async () => null,
  saveAsDialog: async () => ({ ok: false, canceled: true }),
  openFolderDialog: async () => null,
  readFolderTree: async () => ({
    ok: true,
    folderPath: ${JSON.stringify(workDir)},
    name: 'crash-ws',
    // Malformed node triggers a genuine React render crash inside Sidebar -> caught by RootErrorBoundary
    tree: [{ type: 'file', name: { broken: true }, path: 'broken' }],
  }),
  watchFile: async () => true,
  watchFolder: async () => true,
  exportPdf: async () => ({ ok: false, canceled: true }),
  exportHtml: async () => ({ ok: false, canceled: true }),
  openExternal: async () => true,
  setThemeOverlay: async () => {},
  setLanguage: async () => {},
  checkForUpdate: async () => null,
  listCustomThemes: async () => [],
  confirmClose: async () => { closeConfirmed += 1; },
  getPathForFile: () => '',
  onFileExternalChange: () => () => {},
  onFolderChanged: () => () => {},
  onOpenPathFromOS: () => () => {},
  onRequestClose: (cb) => {
    requestCloseCb = cb;
    return () => { if (requestCloseCb === cb) requestCloseCb = null; };
  },
});
`,
      'utf8'
    );

    const crashWin = new BrowserWindow({
      show: false,
      width: 900,
      height: 600,
      webPreferences: {
        partition: `s1-crash-${Date.now()}`,
        preload: crashPreload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    try {
      await crashWin.loadURL(`${url}/?lang=en`);
      await crashWin.webContents.executeJavaScript(
        `localStorage.setItem('folio-md-settings-v2', JSON.stringify({
          theme: 'claude-light',
          fontStyle: 'editorial',
          fontSize: 16,
          contentWidth: 'comfortable',
          language: 'en',
          showLeftSidebar: true,
          showRightOutline: false,
          leftSidebarTab: 'files',
          viewMode: 'read',
          editorMode: 'live',
          focusMode: false,
          lastFolderPath: ${JSON.stringify(workDir)},
          recentFiles: []
        }))`,
        true
      );
      await crashWin.reload();
      await until(
        crashWin,
        `Boolean(document.querySelector('[role="alert"]')?.textContent?.includes('unexpected error'))`
      );
      await crashWin.webContents.executeJavaScript(`window.__S1_CRASH__.triggerClose()`, true);
      await until(crashWin, `window.__S1_CRASH__.getCloseConfirmed() === 1`);
    } finally {
      if (!crashWin.isDestroyed()) crashWin.destroy();
    }

    console.log('PASS [S1 7/7] SH-07 false conflict, VC-01 Reload EOL/BOM, SH-01 Keep Local baseline & EL-01 RootErrorBoundary close fallback verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
};
