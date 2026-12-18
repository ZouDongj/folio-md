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

const VALID_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAALUlEQVR42u3BMQEAAADCoPVPbQ0PoAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAvwF+AAABzV1v0QAAAABJRU5ErkJggg==';

function buildDocA() {
  const lines = [
    '# S5 Primary Document',
    '',
    'Cross-document jump: [Jump to Section 6](doc-b.md#Target-Section-6) and [Missing](missing-doc.md#nope).',
    '',
    `![Valid Diagram](${VALID_PNG_DATA_URI})`,
    '',
    '![Broken Image](folio-file://local?path=C%3A%2Fnonexistent%2Fbroken-s5.png)',
    '',
  ];
  for (let s = 1; s <= 12; s += 1) {
    lines.push(`## Alpha Chapter ${s}`);
    lines.push('');
    for (let p = 1; p <= 4; p += 1) {
      lines.push(
        `Chapter ${s} Paragraph ${p}: Editorial filler content for deterministic scrolling, single-match search, and split-mode sync validation.`
      );
      lines.push('');
    }
  }
  lines.push('Bottom paragraph containing UniqueSingleHitToken for PV-20 single-match Enter check.');
  lines.push('');
  return lines.join('\n');
}

function buildDocB() {
  const lines = ['# Target Document B', ''];
  for (let s = 1; s <= 10; s += 1) {
    lines.push(`## Target Section ${s}`);
    lines.push('');
    for (let p = 1; p <= 6; p += 1) {
      lines.push(
        `Doc B Section ${s} Paragraph ${p}: Long prose content ensuring Section 6 sits well below the initial viewport fold.`
      );
      lines.push('');
    }
  }
  return lines.join('\n');
}

module.exports = async function testS5MainUx({ url, tmpDir }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 's5-main-ux-'));
  const docAPath = path.join(workDir, 'very-long-workspace-document-title-for-s5-narrow-layout-testing.md');
  const docBPath = path.join(workDir, 'doc-b.md');
  const docAContent = buildDocA();
  const docBContent = buildDocB();
  fs.writeFileSync(docAPath, docAContent, 'utf8');
  fs.writeFileSync(docBPath, docBContent, 'utf8');

  const preloadPath = path.join(workDir, 's5-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge } = require('electron');

const workDir = ${JSON.stringify(workDir)};
const docAPath = ${JSON.stringify(docAPath)};
const docBPath = ${JSON.stringify(docBPath)};
const norm = (p) => String(p || '').replace(/\\\\/g, '/').toLowerCase();

const diskFiles = new Map([
  [norm(docAPath), { filePath: docAPath, dir: workDir, name: ${JSON.stringify(path.basename(docAPath))}, content: ${JSON.stringify(docAContent)}, mtimeMs: 1000, encoding: 'utf-8', lineEnding: '\\n', hasBom: false }],
  [norm(docBPath), { filePath: docBPath, dir: workDir, name: 'doc-b.md', content: ${JSON.stringify(docBContent)}, mtimeMs: 1000, encoding: 'utf-8', lineEnding: '\\n', hasBom: false }],
]);

const state = {
  folderReadError: null,
  externalChangeCb: null,
  openFileQueue: [],
};

function buildTree() {
  return Array.from(diskFiles.values()).map((f) => ({
    type: 'file',
    name: f.name,
    path: f.filePath,
    ext: '.md',
  }));
}

contextBridge.exposeInMainWorld('__S5__', {
  setFolderReadError: (msg) => {
    state.folderReadError = msg;
  },
  emitExternalChange: (payload) => {
    state.externalChangeCb?.(payload);
  },
  paths: { workDir, docAPath, docBPath },
});

contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => docAPath,
  readFile: async (p) => {
    const f = diskFiles.get(norm(p));
    if (!f) return { ok: false, error: 'File not found' };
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
  writeFile: async (filePath, content) => {
    const k = norm(filePath);
    const prev = diskFiles.get(k);
    if (prev) {
      prev.content = content;
      prev.mtimeMs += 1000;
    }
    return { ok: true, filePath, mtimeMs: prev ? prev.mtimeMs : Date.now() };
  },
  statPath: async (p) => {
    if (norm(p) === norm(workDir)) return { ok: true, isDirectory: true, isFile: false, ext: '' };
    const f = diskFiles.get(norm(p));
    return { ok: Boolean(f), isDirectory: false, isFile: Boolean(f), ext: '.md' };
  },
  openFileDialog: async () => state.openFileQueue.shift() || null,
  saveAsDialog: async () => ({ ok: false, canceled: true }),
  openFolderDialog: async () => null,
  readFolderTree: async (fp) => {
    if (state.folderReadError) {
      return { ok: false, error: state.folderReadError };
    }
    if (norm(fp) === norm(workDir)) {
      return {
        ok: true,
        folderPath: workDir,
        name: 's5-workspace',
        tree: buildTree(),
      };
    }
    return { ok: false, error: 'Folder does not exist' };
  },
  createFileInFolder: async (folderPath, fileName) => {
    const cleanName = /\\.md$/i.test(fileName) ? fileName : fileName + '.md';
    const full = folderPath + '\\\\' + cleanName;
    const content = '# ' + cleanName.replace(/\\.md$/i, '') + '\\n\\n';
    diskFiles.set(norm(full), {
      filePath: full,
      dir: folderPath,
      name: cleanName,
      content,
      mtimeMs: Date.now(),
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
    });
    return { ok: true, filePath: full, name: cleanName, content };
  },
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
  checkForUpdate: async () => ({
    version: '1.10.0',
    releaseUrl: 'https://github.com/ZouDongj/folio-md/releases/tag/v1.10.0',
    canInstallInApp: true,
    assetName: 'Folio-Setup-1.10.0.exe',
    downloadUrl: 'https://github.com/ZouDongj/folio-md/releases/download/v1.10.0/Folio-Setup-1.10.0.exe',
  }),
  listCustomThemes: async () => [],
  pinGetState: async () => ({
    items: [],
    activeId: null,
    bounds: { width: 390, height: 430, expandedHeight: 430, collapsed: false, alwaysOnTop: true, opacity: 1 },
    visible: false,
  }),
  pinSyncAppearance: async () => {},
  confirmClose: async () => {},
  getPathForFile: () => '',
  onFileExternalChange: (cb) => {
    state.externalChangeCb = cb;
    return () => {
      if (state.externalChangeCb === cb) state.externalChangeCb = null;
    };
  },
  onFolderChanged: () => () => {},
  onOpenPathFromOS: () => () => {},
  onRequestClose: () => () => {},
  onUpdateProgress: () => () => {},
  onPinStateChanged: () => () => {},
  onJumpToSource: () => () => {},
});
`,
    'utf8'
  );

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 780,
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
      partition: `s5-main-ux-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[S5 RENDERER]', details.message);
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
        lastFolderPath: window.__S5__.paths.workDir,
        recentFiles: [],
        shortcuts: {},
      }));
      localStorage.removeItem('folio-md-session-v1');
    })()`);
    await win.reload();
    await until(win, `Boolean(document.querySelector('.md-body')?.textContent?.includes('S5 Primary Document'))`);
    await until(win, `Boolean(document.querySelector('.sidebar-search-input'))`);
    await until(win, `Boolean(document.querySelector('button.status-update'))`);

    // -------------------------------------------------------------------------
    // [S5 1/5] Multi-width (780x540, 900x650, 1280x780) layout geometry guardrails:
    // UX-09, UX-10, UX-11, UX-15, RT-08
    // -------------------------------------------------------------------------
    const checkLayoutAtWidths = async (label, lang) => {
      for (const [w, h] of [[780, 540], [900, 650], [1280, 780]]) {
        win.setContentSize(w, h);
        await sleep(90);
        const geo = await evalJS(`(() => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const wcoRect = navigator.windowControlsOverlay?.getTitlebarAreaRect?.();
          const overlayLeft = wcoRect && wcoRect.width > 0 ? wcoRect.x + wcoRect.width : vw - 138;
          const crumb = document.querySelector('.doc-title-crumb');
          const pill = document.querySelector('.mode-pill');
          const actions = document.querySelector('.topbar-right-actions');
          const actionBtns = Array.from(actions.querySelectorAll(':scope > button, :scope > .popover-anchor > button'));
          const maxBtnRight = Math.max(...actionBtns.map((b) => b.getBoundingClientRect().right));
          const cR = crumb ? crumb.getBoundingClientRect() : null;
          const pR = pill.getBoundingClientRect();
          const aR = actions.getBoundingClientRect();

          const footer = document.querySelector('.quiet-footer');
          const groups = footer.querySelectorAll('.status-group');
          const leftGroup = groups[0];
          const rightGroup = groups[1];
          const statusPath = footer.querySelector('.status-path');
          const updateBtn = footer.querySelector('.status-update');
          const lgR = leftGroup.getBoundingClientRect();
          const rgR = rightGroup.getBoundingClientRect();
          const spR = statusPath ? statusPath.getBoundingClientRect() : null;
          const ubR = updateBtn ? updateBtn.getBoundingClientRect() : null;
          const rgStyle = getComputedStyle(rightGroup);
          return {
            vw,
            vh,
            crumbRight: cR ? cR.right : 0,
            pillLeft: pR.left,
            leftDragGap: aR.left - pR.right,
            shoulderWidth: overlayLeft - aR.right,
            actionsRight: aR.right,
            maxBtnRight,
            rightGroupFlexShrink: rgStyle.flexShrink,
            rightGroupWhiteSpace: rgStyle.whiteSpace,
            rightGroupHeight: rgR.height,
            leftGroupRight: lgR.right,
            rightGroupLeft: rgR.left,
            statusPathRight: spR ? spR.right : 0,
            updateBtnRight: ubR ? ubR.right : 0,
            updateBtnBottom: ubR ? ubR.bottom : 0,
          };
        })()`);

        assert.ok(
          geo.crumbRight <= geo.pillLeft + 1,
          `UX-09 (${label}/${lang} ${w}x${h}): crumb (${geo.crumbRight}) overlaps mode-pill (${geo.pillLeft})`
        );
        assert.ok(
          geo.shoulderWidth >= 32,
          `UX-09 (${label}/${lang} ${w}x${h}): shoulderWidth ${geo.shoulderWidth.toFixed(1)} < 32`
        );
        assert.ok(
          geo.leftDragGap >= 24,
          `UX-09 (${label}/${lang} ${w}x${h}): leftDragGap ${geo.leftDragGap.toFixed(1)} < 24`
        );
        assert.ok(
          geo.maxBtnRight <= geo.actionsRight + 1,
          `UX-09 (${label}/${lang} ${w}x${h}): button overflowed .topbar-right-actions`
        );
        assert.equal(geo.rightGroupFlexShrink, '0', `UX-11 (${w}x${h}): right status-group must not shrink`);
        assert.equal(geo.rightGroupWhiteSpace, 'nowrap', `UX-11 (${w}x${h}): right status-group must not wrap`);
        assert.ok(
          geo.rightGroupHeight <= 26,
          `UX-11 (${label}/${lang} ${w}x${h}): right status-group wrapped to height=${geo.rightGroupHeight}`
        );
        assert.ok(
          geo.leftGroupRight <= geo.rightGroupLeft + 1,
          `UX-11 (${label}/${lang} ${w}x${h}): left status-group collided with right status-group`
        );
        assert.ok(
          geo.updateBtnRight <= geo.vw - 1 && geo.updateBtnBottom <= geo.vh,
          `UX-11 (${label}/${lang} ${w}x${h}): update button clipped viewport (right=${geo.updateBtnRight}, vw=${geo.vw})`
        );
      }
    };

    // Clean EN
    await checkLayoutAtWidths('clean', 'en');

    // Dirty EN (triggers Save button alongside Outline button = max topbar action count)
    await evalJS(`document.querySelector('[data-view-mode="split"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, ta.value + '\\nDirty S5 line\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.topbar-save-btn'))`);
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-action="toggle-outline"]'))`);
    await checkLayoutAtWidths('dirty', 'en');

    // Switch language to ZH-CN and verify dirty ZH layout at all widths
    await evalJS(`document.querySelector('[data-action="appearance-menu"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-settings-tab="general"]'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-lang-id="zh-CN"]'))`);
    await evalJS(`document.querySelector('[data-lang-id="zh-CN"]').click()`);
    await sleep(60);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.settings-popover')`);
    await checkLayoutAtWidths('dirty', 'zh-CN');

    // Switch back to EN
    await evalJS(`document.querySelector('[data-action="appearance-menu"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-settings-tab="general"]'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-lang-id="en"]'))`);
    await evalJS(`document.querySelector('[data-lang-id="en"]').click()`);
    await sleep(60);

    // UX-15: Settings tab buttons must stay single-line and within .settings-tabs even at 780x540
    win.setContentSize(780, 540);
    await sleep(80);
    const settingsTabsGeo = await evalJS(`(() => {
      const container = document.querySelector('.settings-tabs');
      const cR = container.getBoundingClientRect();
      const btns = Array.from(container.querySelectorAll('.settings-tab-btn'));
      return btns.map((b) => {
        const r = b.getBoundingClientRect();
        const st = getComputedStyle(b);
        const span = b.querySelector('span');
        const spSt = span ? getComputedStyle(span) : null;
        return {
          whiteSpace: st.whiteSpace,
          overflow: st.overflow,
          height: r.height,
          withinContainer: r.left >= cR.left - 1 && r.right <= cR.right + 1,
          spanEllipsis: spSt ? spSt.textOverflow : null,
        };
      });
    })()`);
    for (const tab of settingsTabsGeo) {
      assert.equal(tab.whiteSpace, 'nowrap');
      assert.equal(tab.overflow, 'hidden');
      assert.equal(tab.withinContainer, true);
      assert.ok(tab.height <= 30, `Settings tab button wrapped vertically: height=${tab.height}`);
      assert.equal(tab.spanEllipsis, 'ellipsis');
    }
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.settings-popover')`);

    // UX-15: Conflict banner actions stay single-line and within viewport at 780x540
    await evalJS(`window.__S5__.emitExternalChange({
      filePath: window.__S5__.paths.docAPath,
      content: '# External Conflict Content\\n',
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
      mtimeMs: 5000,
    })`);
    await until(win, `Boolean(document.querySelector('.conflict-banner'))`);
    const conflictGeo = await evalJS(`(() => {
      const vw = window.innerWidth;
      const actions = document.querySelector('.conflict-actions');
      const aStyle = getComputedStyle(actions);
      const btns = Array.from(actions.querySelectorAll('.icon-btn'));
      return {
        vw,
        flexShrink: aStyle.flexShrink,
        whiteSpace: aStyle.whiteSpace,
        btns: btns.map((b) => {
          const r = b.getBoundingClientRect();
          const st = getComputedStyle(b);
          return { height: r.height, right: r.right, whiteSpace: st.whiteSpace, flexShrink: st.flexShrink };
        }),
      };
    })()`);
    assert.equal(conflictGeo.flexShrink, '0');
    assert.equal(conflictGeo.whiteSpace, 'nowrap');
    for (const btn of conflictGeo.btns) {
      assert.equal(btn.whiteSpace, 'nowrap');
      assert.equal(btn.flexShrink, '0');
      assert.ok(btn.height <= 30, `Conflict action button wrapped: height=${btn.height}`);
      assert.ok(btn.right <= conflictGeo.vw, `Conflict action button clipped viewport: ${btn.right} > ${conflictGeo.vw}`);
    }
    // Dismiss conflict banner by clicking Keep Local
    await evalJS(`document.querySelectorAll('.conflict-actions .icon-btn')[1].click()`);
    await until(win, `!document.querySelector('.conflict-banner')`);

    // UX-10: Sidebar search input right padding >= 28px clears x button
    await evalJS(`(() => {
      const inp = document.querySelector('.sidebar-search-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'very-long-search-query-that-previously-collided-with-clear-x');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.sidebar-search-clear'))`);
    const searchGeo = await evalJS(`(() => {
      const inp = document.querySelector('.sidebar-search-input');
      const clearBtn = document.querySelector('.sidebar-search-clear');
      const iR = inp.getBoundingClientRect();
      const cR = clearBtn.getBoundingClientRect();
      const padRight = parseFloat(getComputedStyle(inp).paddingRight);
      return {
        padRight,
        textRightLimit: iR.right - padRight,
        clearLeft: cR.left,
      };
    })()`);
    assert.ok(searchGeo.padRight >= 28, `UX-10: padding-right must be >= 28px, got ${searchGeo.padRight}`);
    assert.ok(
      searchGeo.textRightLimit <= searchGeo.clearLeft,
      `UX-10: text area (${searchGeo.textRightLimit}) collides with clear button (${searchGeo.clearLeft})`
    );
    await evalJS(`document.querySelector('.sidebar-search-clear').click()`);

    // RT-08: Open 11 extra tabs (12 total) and verify '+' button stays pinned & clickable across widths
    for (let i = 0; i < 11; i += 1) {
      await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true }))`);
    }
    await until(win, `document.querySelectorAll('.doc-tab').length >= 12`);
    for (const [w, h] of [[780, 540], [900, 650], [1280, 780]]) {
      win.setContentSize(w, h);
      await sleep(80);
      const addGeo = await evalJS(`(() => {
        const tb = document.querySelector('.tabbar');
        tb.scrollLeft = 0;
        const btn = document.querySelector('.tab-add-btn');
        const tbR = tb.getBoundingClientRect();
        const bR = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(bR.left + bR.width / 2, bR.top + bR.height / 2);
        return {
          overflowing: tb.scrollWidth > tb.clientWidth,
          inBounds: bR.left >= tbR.left && bR.right <= tbR.right + 0.5 && bR.right <= window.innerWidth,
          clickable: Boolean(hit && btn.contains(hit)),
        };
      })()`);
      assert.equal(addGeo.overflowing, true, `RT-08 (${w}x${h}): 12 tabs must overflow .tabbar`);
      assert.equal(addGeo.inBounds, true, `RT-08 (${w}x${h}): .tab-add-btn must remain visible inside .tabbar`);
      assert.equal(addGeo.clickable, true, `RT-08 (${w}x${h}): .tab-add-btn must be hit-testable`);
    }
    const beforeClickTabs = await evalJS(`document.querySelectorAll('.doc-tab').length`);
    await evalJS(`document.querySelector('.tab-add-btn').click()`);
    await until(win, `document.querySelectorAll('.doc-tab').length === ${beforeClickTabs + 1}`);

    // Close extra untitled tabs back down to Doc A only (yielding between React state updates)
    win.setContentSize(1280, 780);
    await sleep(60);
    await evalJS(`(() => { window.__origConfirmS5 = window.confirm; window.confirm = () => true; })()`);
    try {
      for (let i = 0; i < 20; i += 1) {
        const remaining = await evalJS(`document.querySelectorAll('.doc-tab').length`);
        if (remaining <= 1) break;
        await evalJS(`(() => {
          const tabs = document.querySelectorAll('.doc-tab');
          if (tabs.length > 1) tabs[tabs.length - 1].querySelector('.tab-close')?.click();
        })()`);
        await sleep(30);
      }
    } finally {
      await evalJS(`(() => { if (window.__origConfirmS5) { window.confirm = window.__origConfirmS5; delete window.__origConfirmS5; } })()`);
    }
    await until(win, `!document.querySelector('.tabbar')`);
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane'))`);
    console.log('PASS [S5 1/5] Multi-width (780/900/1280) UX-09/10/11/15 & RT-08 geometry guardrails verified');

    // -------------------------------------------------------------------------
    // [S5 2/5] MediaLightbox: UX-05 focus trap & preventScroll, UX-12 broken img, UX-13 pan scaling
    // -------------------------------------------------------------------------
    await until(win, `document.querySelectorAll('.preview-pane article img').length >= 2`);
    await until(win, `(() => {
      const imgs = Array.from(document.querySelectorAll('.preview-pane article img'));
      return imgs.every((img) => img.complete);
    })()`);

    // UX-12 (part 1): Clicking already-broken image must NOT open Lightbox
    await evalJS(`(() => {
      const broken = Array.from(document.querySelectorAll('.preview-pane article img')).find((img) => img.naturalWidth === 0);
      if (!broken) throw new Error('Broken test image missing');
      broken.click();
    })()`);
    await sleep(100);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.lightbox-modal'))`),
      false,
      'UX-12: Clicking broken image (complete && naturalWidth === 0) must not open Lightbox'
    );

    // UX-05: Focus link at top of article, scroll preview down to 500px, open Lightbox ->
    // Tab stays trapped inside modal, and Escape restores focus with preventScroll (scrollTop stays ~500, not snapped to 0)
    await evalJS(`(() => {
      const link = document.querySelector('.preview-pane article a');
      link.focus({ preventScroll: true });
      const pane = document.querySelector('.preview-pane');
      pane.scrollTo({ top: 500, behavior: 'instant' });
    })()`);
    const scrollBeforeLightbox = await evalJS(`document.querySelector('.preview-pane').scrollTop`);
    assert.ok(scrollBeforeLightbox >= 400, `Expected preview scrolled down, got ${scrollBeforeLightbox}`);
    await evalJS(`(() => {
      const good = Array.from(document.querySelectorAll('.preview-pane article img')).find((img) => img.naturalWidth > 0);
      if (!good) throw new Error('Valid test image missing');
      good.click();
    })()`);
    await until(win, `Boolean(document.querySelector('.lightbox-modal'))`);

    // Tab 10 times forward and 5 times backward -> focus never escapes .lightbox-modal
    const focusTrapOk = await evalJS(`(() => {
      const modal = document.querySelector('.lightbox-modal');
      for (let i = 0; i < 10; i++) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true }));
        if (!modal.contains(document.activeElement)) return false;
      }
      for (let i = 0; i < 5; i++) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        if (!modal.contains(document.activeElement)) return false;
      }
      return true;
    })()`);
    assert.equal(focusTrapOk, true, 'UX-05: Tab / Shift+Tab must remain trapped inside MediaLightbox');

    // UX-13: Set 200% zoom, drag-pan, zoom out via '-' button -> pan scales by nextZoom / prevZoom
    await evalJS(`document.querySelector('[data-lightbox-action="zoom-actual"]').click()`);
    for (let i = 0; i < 4; i++) {
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-in"]').click()`);
    }
    await until(win, `document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim() === '200%'`);
    await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const r = body.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      body.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: cx, clientY: cy, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 1, clientX: cx + 160, clientY: cy - 80, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: cx + 160, clientY: cy - 80, bubbles: true }));
    })()`);
    await sleep(40);
    const beforeStepOut = await evalJS(`document.querySelector('.lightbox-stage').style.transform`);
    assert.match(beforeStepOut, /translate\(160px,\s*-80px\)\s*scale\(2\)/);

    await evalJS(`document.querySelector('[data-lightbox-action="zoom-out"]').click()`);
    await until(win, `document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim() === '175%'`);
    const afterStepOut = await evalJS(`document.querySelector('.lightbox-stage').style.transform`);
    assert.match(
      afterStepOut,
      /translate\(140px,\s*-70px\)\s*scale\(1\.75\)/,
      `UX-13: Pan must scale by 1.75/2 = 0.875 to (140, -70), got: ${afterStepOut}`
    );

    // UX-12 (part 2): If lightbox image errors after opening, fallback notice renders, zoom disables & wheel zoom is inert
    await evalJS(`document.querySelector('.lightbox-image').dispatchEvent(new Event('error'))`);
    await until(win, `Boolean(document.querySelector('[data-lightbox-error="true"]'))`);
    assert.equal(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-in"]').disabled`),
      true,
      'UX-12: Zoom controls must disable when lightbox image fails to load'
    );
    const wheelOnError = await evalJS(`(() => {
      const pill = document.querySelector('[data-lightbox-action="zoom-reset"]');
      const before = pill.textContent.trim();
      const body = document.querySelector('.lightbox-body');
      const evt = new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true });
      body.dispatchEvent(evt);
      return { before, after: pill.textContent.trim(), prevented: evt.defaultPrevented };
    })()`);
    assert.equal(wheelOnError.prevented, true, 'UX-12: Wheel over error screen must still prevent background scroll');
    assert.equal(
      wheelOnError.after,
      wheelOnError.before,
      `UX-12: Wheel over error screen must not mutate zoom pill (${wheelOnError.before} -> ${wheelOnError.after})`
    );

    // Close lightbox via Escape and verify background preview scrollTop stayed intact (preventScroll: true)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.lightbox-modal')`);
    const scrollAfterLightbox = await evalJS(`document.querySelector('.preview-pane').scrollTop`);
    assert.ok(
      Math.abs(scrollAfterLightbox - scrollBeforeLightbox) <= 2,
      `UX-05: Closing lightbox must restore focus with preventScroll (before=${scrollBeforeLightbox}, after=${scrollAfterLightbox})`
    );
    console.log('PASS [S5 2/5] MediaLightbox UX-05 focus trap, UX-12 broken-image guard & UX-13 pan scaling verified');

    // -------------------------------------------------------------------------
    // [S5 3/5] Fonts & IME: UX-07 code font in system/custom Source mode, UX-08 FontComboInput IME commit
    // -------------------------------------------------------------------------
    await evalJS(`(() => {
      window.queryLocalFonts = async () => [
        { family: 'Arial' },
        { family: 'Consolas' },
        { family: 'Fira Code' },
        { family: '微软雅黑' },
        { family: '霞鹜文楷等宽' },
      ];
    })()`);
    await evalJS(`document.querySelector('[data-view-mode="split"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`document.querySelector('[data-action="appearance-menu"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-settings-tab="typography"]'))`);
    await evalJS(`document.querySelector('[data-settings-tab="typography"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-font-id="system"]'))`);

    // Load local fonts via the fallback link button
    await evalJS(`document.querySelector('[data-action="load-local-fonts"]').click()`);
    await until(win, `document.querySelector('[data-font-chain-section="prose"]')?.dataset.localFontsReady === 'true'`);

    // UX-08 (part 1): CJK IME composition in prose FontComboInput opens & filters dropdown on compositionend
    await evalJS(`(() => {
      const inp = document.querySelector('[data-font-chain-input="prose"]');
      inp.focus();
      inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '微软');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(40);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('[data-font-dropdown="prose"]'))`),
      false,
      'Dropdown should remain closed during active IME composition'
    );
    await evalJS(`(() => {
      const inp = document.querySelector('[data-font-chain-input="prose"]');
      inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '微软' }));
    })()`);
    await until(win, `Boolean(document.querySelector('[data-font-dropdown="prose"]'))`);
    const imeFilteredOptions = await evalJS(`
      Array.from(document.querySelectorAll('[data-font-dropdown="prose"] [data-font-option]')).map((el) => el.dataset.fontOption)
    `);
    assert.deepEqual(imeFilteredOptions, ['微软雅黑']);

    // UX-08 (part 2): CJK IME exact-match commit in code-primary updates codeFontFamily canonically
    await evalJS(`(() => {
      const inp = document.querySelector('[data-font-chain-input="code-primary"]');
      inp.focus();
      inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '霞鹜文楷等宽');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(30);
    await evalJS(`(() => {
      const inp = document.querySelector('[data-font-chain-input="code-primary"]');
      inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '霞鹜文楷等宽' }));
    })()`);
    await until(win, `JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}').codeFontFamily === '霞鹜文楷等宽'`);

    // UX-07: In 'system' AND 'custom' modes, configured codeFontFamily takes effect on .editor-textarea!
    await evalJS(`document.querySelector('[data-font-id="system"]').click()`);
    await until(win, `document.documentElement.dataset.font === 'system'`);
    const systemSourceFont = await evalJS(`getComputedStyle(document.querySelector('.editor-textarea')).fontFamily`);
    assert.ok(
      systemSourceFont.includes('霞鹜文楷等宽'),
      `UX-07: System mode Source editor must honor configured code font, got: ${systemSourceFont}`
    );

    // Switch to custom prose font 'Arial' while keeping codeFontFamily
    await evalJS(`(() => {
      const sel = document.querySelector('#local-font-family');
      sel.value = 'Arial';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(win, `document.documentElement.dataset.font === 'custom'`);
    const customFonts = await evalJS(`({
      prose: getComputedStyle(document.querySelector('.md-body p')).fontFamily,
      source: getComputedStyle(document.querySelector('.editor-textarea')).fontFamily,
    })`);
    assert.equal(customFonts.prose.split(',')[0].replace(/^"|"$/g, ''), 'Arial');
    assert.ok(
      customFonts.source.includes('霞鹜文楷等宽'),
      `UX-07: Custom mode Source editor must honor configured code font, got: ${customFonts.source}`
    );

    // Reset code font -> .editor-textarea reverts to Arial (matching upstream test-fonts.cjs contract!)
    await evalJS(`document.querySelector('[data-action="reset-code-fonts"]').click()`);
    await until(win, `!document.documentElement.style.getPropertyValue('--user-font-mono')`);
    const revertedSourceFont = await evalJS(`getComputedStyle(document.querySelector('.editor-textarea')).fontFamily`);
    assert.equal(revertedSourceFont.split(',')[0].replace(/^"|"$/g, ''), 'Arial');

    // Close settings and restore editorial font
    await evalJS(`document.querySelector('[data-font-id="editorial"]').click()`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.settings-popover')`);
    console.log('PASS [S5 3/5] UX-07 code font in system/custom Source mode & UX-08 FontComboInput IME verified');

    // -------------------------------------------------------------------------
    // [S5 4/5] PV-10 Split scroll sync instant, PV-12/SH-08 cross-doc #hash jump, PV-20 single-match Enter
    // -------------------------------------------------------------------------
    // PV-10: Split editor scroll sync must use instant scrollTo despite preview smooth scroll-behavior
    const pv10 = await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const pv = document.querySelector('.preview-pane');
      pv.scrollTo({ top: 0, behavior: 'instant' });
      const behavior = getComputedStyle(pv).scrollBehavior;
      const taMax = ta.scrollHeight - ta.clientHeight;
      const pvMax = pv.scrollHeight - pv.clientHeight;
      ta.scrollTop = Math.round(taMax * 0.7);
      ta.dispatchEvent(new Event('scroll'));
      return {
        behavior,
        expectedTop: 0.7 * pvMax,
        actualTopImmediate: pv.scrollTop,
      };
    })()`);
    assert.equal(pv10.behavior, 'smooth');
    assert.ok(
      Math.abs(pv10.actualTopImmediate - pv10.expectedTop) <= 40,
      `PV-10: Split scroll sync must jump immediately without smooth lag (expected ~${pv10.expectedTop.toFixed(0)}, got ${pv10.actualTopImmediate})`
    );

    // PV-20: Single-match FindBar Enter scrolls back to the single match when scrolled away
    await evalJS(`document.querySelector('[data-view-mode="read"]').click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane'))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'UniqueSingleHitToken');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.querySelector('.find-count')?.textContent?.trim() === '1 / 1'`);
    // Scroll manually back to top so the single match is off-screen
    await evalJS(`document.querySelector('.preview-pane').scrollTo({ top: 0, behavior: 'instant' })`);
    assert.equal(await evalJS(`document.querySelector('.preview-pane').scrollTop`), 0);
    // Press Enter on .find-input -> must scroll back down to the single hit
    await evalJS(`document.querySelector('.find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))`);
    await until(win, `document.querySelector('.preview-pane').scrollTop > 200`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.find-bar')`);

    // PV-12 / SH-08 (Read mode): Click cross-doc mixed-case hash link doc-b.md#Target-Section-6
    await evalJS(`document.querySelector('.preview-pane').scrollTo({ top: 0, behavior: 'instant' })`);
    await evalJS(`(() => {
      const link = Array.from(document.querySelectorAll('.preview-pane article a')).find((a) =>
        (a.getAttribute('href') || '').includes('doc-b.md#Target-Section-6')
      );
      if (!link) throw new Error('Relative hash link not found');
      link.click();
    })()`);
    await until(win, `document.querySelector('.md-body')?.textContent?.includes('Target Document B')`);
    await until(win, `(() => {
      const h = document.getElementById('target-section-6');
      const pane = document.querySelector('.preview-pane');
      if (!h || !pane) return false;
      const dist = Math.abs(h.getBoundingClientRect().top - pane.getBoundingClientRect().top);
      return pane.scrollTop > 200 && dist < 120;
    })()`);

    // PV-12 / SH-08 (Live Preview mode): Switch back to Doc A in Live Preview and Ctrl+Click doc-b.md#Target-Section-6
    await evalJS(`document.querySelectorAll('.doc-tab')[0].click()`);
    await until(win, `document.querySelector('.md-body')?.textContent?.includes('S5 Primary Document')`);
    await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm'))`);
    // Scroll Doc A to top in Live Preview and put cursor on line 0 so line 2 link is rendered inactive in viewport,
    // then Ctrl+Click doc-b.md#Target-Section-6
    await evalJS(`(() => {
      const scroller = document.querySelector('.live-preview-scroll');
      if (scroller) scroller.scrollTo({ top: 0, behavior: 'instant' });
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      if (!cmView) throw new Error('Missing CM6 view');
      cmView.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
    })()`);
    await until(win, `Array.from(document.querySelectorAll('.live-editor-cm .cm-lp-link')).some((el) => (el.getAttribute('data-lp-href') || '').includes('doc-b.md#Target-Section-6'))`);
    await evalJS(`(() => {
      const link = Array.from(document.querySelectorAll('.live-editor-cm .cm-lp-link')).find((el) =>
        (el.getAttribute('data-lp-href') || '').includes('doc-b.md#Target-Section-6')
      );
      if (!link) throw new Error('Live Preview relative hash link not found');
      link.dispatchEvent(new MouseEvent('mousedown', { button: 0, ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `document.querySelector('.live-editor-cm')?.textContent?.includes('Target Section 6')`);
    await until(win, `(document.querySelector('.live-preview-scroll')?.scrollTop || 0) > 100`);
    console.log('PASS [S5 4/5] PV-10 Split instant sync, PV-12/SH-08 cross-doc #hash (Read & Live) & PV-20 single-match Enter verified');

    // -------------------------------------------------------------------------
    // [S5 5/5] SH-09 Focus Mode sidebar 1-click, SH-10 Refresh toast guard, SH-11 Create file stays in Live Preview
    // -------------------------------------------------------------------------
    // SH-11: Creating a file while in Live Preview MUST stay in Live Preview (viewMode === 'edit', editorMode === 'live')
    await evalJS(`document.querySelector('.sidebar-actions button[title]').click()`);
    await until(win, `Boolean(document.querySelector('.new-file-input'))`);
    await evalJS(`(() => {
      const inp = document.querySelector('.new-file-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'live-created-note');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Array.from(document.querySelectorAll('.doc-tab-title')).some((el) => el.textContent.includes('live-created-note'))`);
    const afterCreateMode = await evalJS(`(() => {
      const s = JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}');
      return { viewMode: s.viewMode, editorMode: s.editorMode, hasLiveCm: Boolean(document.querySelector('.live-editor-cm')) };
    })()`);
    assert.deepEqual(afterCreateMode, { viewMode: 'edit', editorMode: 'live', hasLiveCm: true });

    // SH-10: Failed folder refresh must NOT emit "Folder refreshed" success toast
    await evalJS(`window.__S5__.setFolderReadError('Simulated deleted workspace')`);
    // Wait for prior toast to clear or inspect current toast snapshot delta
    await evalJS(`document.querySelectorAll('.sidebar-actions button')[1].click()`);
    await until(win, `Array.from(document.querySelectorAll('.toast.error')).some((el) => el.textContent.includes('Simulated deleted workspace'))`);
    const hasFalseRefreshToast = await evalJS(`
      Array.from(document.querySelectorAll('.toast:not(.error)')).some((el) => /Folder refreshed/i.test(el.textContent || ''))
    `);
    assert.equal(hasFalseRefreshToast, false, 'SH-10: Failed refresh must NOT show Folder refreshed success toast');

    // Successful folder refresh DOES emit "Folder refreshed" toast
    await evalJS(`window.__S5__.setFolderReadError(null)`);
    await evalJS(`document.querySelectorAll('.sidebar-actions button')[1].click()`);
    await until(win, `Array.from(document.querySelectorAll('.toast:not(.error)')).some((el) => /Folder refreshed/i.test(el.textContent || ''))`);

    // SH-09: Collapse sidebar -> enter Focus Mode -> click expand-sidebar ONCE -> sidebar immediately opens & Focus Mode exits
    await evalJS(`document.querySelector('[data-action="collapse-sidebar"]').click()`);
    await until(win, `!document.querySelector('.sidebar')`);
    await evalJS(`document.querySelector('[data-action="focus-mode"]').click()`);
    await until(win, `document.querySelector('.app-shell')?.classList.contains('focus-mode')`);
    await evalJS(`document.querySelector('[data-action="expand-sidebar"]').click()`);
    await until(win, `Boolean(document.querySelector('.sidebar'))`);
    assert.equal(
      await evalJS(`document.querySelector('.app-shell')?.classList.contains('focus-mode')`),
      false,
      'SH-09: Clicking expand-sidebar in Focus Mode must exit Focus Mode and reveal sidebar in 1 click'
    );
    console.log('PASS [S5 5/5] SH-09 Focus Mode 1-click sidebar, SH-10 refresh toast guard & SH-11 Live Preview new-file mode verified');
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
};
