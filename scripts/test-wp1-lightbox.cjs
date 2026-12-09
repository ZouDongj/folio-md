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

// Valid 4x4 PNG data URI (renders cleanly with non-zero dimensions)
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR4nGNgGAWjAAMAABwAAU8i7X8AAAAASUVORK5CYII=';

module.exports = async function testWp1Lightbox({ url, tmpDir }) {
  const preloadPath = path.join(tmpDir, 'wp1-mock-preload.cjs');
  const docPath = path.join(tmpDir, 'wp1-images.md');
  const iconBytes = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'));
  const iconDataUri = `data:image/png;base64,${iconBytes.toString('base64')}`;

  const docContent = [
    '# Image Lightbox Test',
    '',
    `![Architecture Diagram](${iconDataUri})`,
    '',
    `[![Linked Badge](${TINY_PNG_DATA_URI})](https://example.com/badge)`,
    '',
    'Searchable marker phrase alpha-beta.',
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
  openedExternal: [],
};

contextBridge.exposeInMainWorld('__WP1__', {
  getOpenedExternal: () => state.openedExternal.slice(),
});

contextBridge.exposeInMainWorld('folioAPI', {
  platform: process.platform,
  getInitialPath: async () => state.docPath,
  readFile: async (p) => ({
    ok: true,
    filePath: p,
    dir: state.docDir,
    name: 'wp1-images.md',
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
  openExternal: async (u) => {
    state.openedExternal.push(u);
    return true;
  },
  openLocalPath: async () => true,
  revealInFolder: async () => true,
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
    show: false,
    width: 1280,
    height: 820,
    webPreferences: {
      partition: `wp1-lightbox-${Date.now()}`,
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
    await until(win, `document.querySelectorAll('.preview-pane article img').length === 2`);

    // 1. Read mode: clicking standalone image opens MediaLightbox; linked image opens external URL instead
    await evalJS(`document.querySelector('.preview-pane article a img').click()`);
    await sleep(80);
    const afterBadgeClick = await evalJS(`({
      lightboxOpen: Boolean(document.querySelector('.lightbox-modal')),
      openedExternal: window.__WP1__.getOpenedExternal(),
    })`);
    assert.equal(afterBadgeClick.lightboxOpen, false, 'Clicking linked badge image must NOT open lightbox');
    assert.deepEqual(afterBadgeClick.openedExternal, ['https://example.com/badge']);

    await evalJS(`document.querySelector('.preview-pane article img[alt="Architecture Diagram"]').click()`);
    const opened = await until(win, `(() => {
      const backdrop = document.querySelector('.lightbox-backdrop[data-lightbox-kind="image"]');
      const img = document.querySelector('.lightbox-stage img.lightbox-image');
      if (!backdrop || !img) return null;
      return {
        title: document.querySelector('.lightbox-title')?.textContent?.trim() || '',
        zoomPill: document.querySelector('[data-lightbox-action="zoom-reset"]')?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(opened.title, 'Architecture Diagram', 'Image lightbox title must show image alt text');
    const initialZoomNum = parseInt(opened.zoomPill, 10);
    assert.ok(initialZoomNum >= 25, `Expected valid initial zoom %, got ${opened.zoomPill}`);

    // 2. Non-passive wheel zoom in & out
    const wheelResult = await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const rect = body.getBoundingClientRect();
      const ev = new WheelEvent('wheel', {
        deltaY: -120,
        clientX: rect.left + rect.width / 2 + 40,
        clientY: rect.top + rect.height / 2 - 20,
        bubbles: true,
        cancelable: true,
      });
      body.dispatchEvent(ev);
      return { defaultPrevented: ev.defaultPrevented };
    })()`);
    assert.equal(wheelResult.defaultPrevented, true, 'Lightbox wheel listener must be non-passive and preventDefault');
    await sleep(60);
    const zoomAfterWheelIn = parseInt(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent`),
      10
    );
    assert.ok(zoomAfterWheelIn > initialZoomNum, `Wheel up must zoom in (${zoomAfterWheelIn}% > ${initialZoomNum}%)`);

    // Wheel down zooms out; horizontal wheel (deltaY === 0) keeps zoom unchanged
    await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const rect = body.getBoundingClientRect();
      body.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, deltaX: 60, clientX: rect.left + 100, clientY: rect.top + 100, bubbles: true, cancelable: true }));
    })()`);
    await sleep(40);
    const zoomAfterHorizontalWheel = parseInt(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent`),
      10
    );
    assert.equal(zoomAfterHorizontalWheel, zoomAfterWheelIn, 'Horizontal wheel scroll (deltaY === 0) must not zoom');

    await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const rect = body.getBoundingClientRect();
      body.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }));
    })()`);
    await sleep(60);
    const zoomAfterWheelOut = parseInt(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent`),
      10
    );
    assert.ok(zoomAfterWheelOut < zoomAfterWheelIn, `Wheel down must zoom out (${zoomAfterWheelOut}% < ${zoomAfterWheelIn}%)`);

    // Keyboard zoom shortcuts (+, -, 1, 0)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }))`);
    await sleep(40);
    assert.equal(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim()`),
      '100%',
      'Pressing 1 must reset zoom to 100%'
    );
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))`);
    await sleep(40);
    assert.equal(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim()`),
      '125%',
      'Pressing + must step zoom in by 25%'
    );
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }))`);
    await sleep(40);
    assert.equal(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim()`),
      '100%',
      'Pressing - must step zoom out by 25%'
    );

    // Pre-threshold pointerdown inside body followed by window pointerup outside must NOT get stuck panning
    await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const r = body.getBoundingClientRect();
      body.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 10, clientX: r.left + 12, clientY: r.top + 12, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 10, clientX: r.left + 12, clientY: r.top - 40, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 10, clientX: r.left + 80, clientY: r.top + 80, bubbles: true }));
    })()`);
    await sleep(40);
    const stuckCheck = await evalJS(`({
      isPanning: document.querySelector('.lightbox-body')?.classList.contains('is-panning'),
      transform: document.querySelector('.lightbox-stage')?.style?.transform || '',
    })`);
    assert.equal(stuckCheck.isPanning, false, 'Pre-threshold release outside lightbox-body must not leave isPanning stuck');
    assert.ok(stuckCheck.transform.startsWith('translate(0px, 0px)'), 'Hovering after outside release must not pan');

    // Drag starting on blank .lightbox-body space must pan and NOT dismiss
    await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const r = body.getBoundingClientRect();
      const sx = r.left + 14;
      const sy = r.top + 14;
      body.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 11, clientX: sx, clientY: sy, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 11, clientX: sx + 40, clientY: sy + 20, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 11, clientX: sx + 40, clientY: sy + 20, bubbles: true }));
      body.dispatchEvent(new MouseEvent('click', { clientX: sx + 40, clientY: sy + 20, bubbles: true }));
    })()`);
    await sleep(40);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.lightbox-modal'))`),
      true,
      'Dragging from blank .lightbox-body space must NOT dismiss lightbox'
    );

    // 3. Drag pan moves stage transform & releasing drag does NOT close lightbox
    await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const img = document.querySelector('.lightbox-stage img.lightbox-image');
      const r = img.getBoundingClientRect();
      const sx = r.left + r.width / 2;
      const sy = r.top + r.height / 2;
      img.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: sx, clientY: sy, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 1, clientX: sx + 75, clientY: sy + 35, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: sx + 75, clientY: sy + 35, bubbles: true }));
      body.dispatchEvent(new MouseEvent('click', { clientX: sx + 75, clientY: sy + 35, bubbles: true }));
    })()`);
    await sleep(60);
    const afterDrag = await evalJS(`({
      stillOpen: Boolean(document.querySelector('.lightbox-modal')),
      transform: document.querySelector('.lightbox-stage')?.style?.transform || '',
    })`);
    assert.equal(afterDrag.stillOpen, true, 'Releasing a drag pan must NOT dismiss lightbox');
    assert.match(afterDrag.transform, /translate\([^0]/, `Drag must pan stage transform, got: ${afterDrag.transform}`);

    // 4. Clicking directly on the image does NOT dismiss; double-click resets pan to (0, 0)
    await evalJS(`(() => {
      const img = document.querySelector('.lightbox-stage img.lightbox-image');
      const r = img.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      img.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 2, clientX: x, clientY: y, bubbles: true }));
      img.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 2, clientX: x, clientY: y, bubbles: true }));
      img.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
    })()`);
    await sleep(60);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.lightbox-modal'))`),
      true,
      'Single-clicking on the zoomed image itself must NOT dismiss lightbox'
    );

    await evalJS(`document.querySelector('.lightbox-stage').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await sleep(60);
    const transformAfterDblClick = await evalJS(`document.querySelector('.lightbox-stage')?.style?.transform || ''`);
    assert.ok(
      transformAfterDblClick.startsWith('translate(0px, 0px)'),
      `Double-clicking zoomed image must reset pan to (0px, 0px), got: ${transformAfterDblClick}`
    );

    // 5. Clicking blank area inside .lightbox-body dismisses & restores
    await evalJS(`(() => {
      const body = document.querySelector('.lightbox-body');
      const r = body.getBoundingClientRect();
      body.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 3, clientX: r.left + 8, clientY: r.top + 8, bubbles: true }));
      body.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 3, clientX: r.left + 8, clientY: r.top + 8, bubbles: true }));
      body.dispatchEvent(new MouseEvent('click', { clientX: r.left + 8, clientY: r.top + 8, bubbles: true }));
    })()`);
    await until(win, `!document.querySelector('.lightbox-modal')`);
    console.log('PASS [WP1 1/3] Read preview image lightbox open, wheel zoom, drag pan, double-click reset & blank-area dismiss verified');

    // 6. LIFO Escape stacking: Focus Mode + FindBar + Lightbox -> 3 sequential Escapes peel 1 layer each
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `document.querySelector('.app-shell')?.classList.contains('focus-mode')`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-bar'))`);
    await evalJS(`document.querySelector('.preview-pane article img[alt="Architecture Diagram"]').click()`);
    await until(win, `Boolean(document.querySelector('.lightbox-modal'))`);

    // Opening CommandPalette ON TOP of Lightbox: typing '-' in palette must NOT zoom Lightbox,
    // and Escape #0 must close CommandPalette FIRST while keeping Lightbox open!
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.palette-input'))`);
    const zoomBeforePaletteType = await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim()`);
    await evalJS(`(() => {
      const input = document.querySelector('.palette-input');
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true, cancelable: true }));
    })()`);
    await sleep(40);
    assert.equal(
      await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]').textContent.trim()`),
      zoomBeforePaletteType,
      'Typing "-" inside CommandPalette above Lightbox must NOT zoom the hidden Lightbox'
    );
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.palette-modal')`);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.lightbox-modal'))`),
      true,
      'Escape with CommandPalette above Lightbox must close CommandPalette first (LIFO)'
    );

    // Esc #1: closes ONLY Lightbox
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.lightbox-modal')`);
    const afterEsc1 = await evalJS(`({
      findOpen: Boolean(document.querySelector('.find-bar')),
      focusMode: Boolean(document.querySelector('.app-shell')?.classList.contains('focus-mode')),
    })`);
    assert.deepEqual(afterEsc1, { findOpen: true, focusMode: true }, 'Esc #1 must close only Lightbox');

    // Esc #2: closes ONLY FindBar
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.find-bar')`);
    assert.equal(
      await evalJS(`document.querySelector('.app-shell')?.classList.contains('focus-mode')`),
      true,
      'Esc #2 must close only FindBar, keeping Focus Mode active'
    );

    // Settings popover inside Focus Mode -> Esc closes Settings first, then Focus Mode
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.settings-popover')`);
    assert.equal(
      await evalJS(`document.querySelector('.app-shell')?.classList.contains('focus-mode')`),
      true,
      'Esc on Settings inside Focus Mode must close Settings without exiting Focus Mode'
    );

    // Final Esc exits Focus Mode
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.app-shell')?.classList.contains('focus-mode')`);
    console.log('PASS [WP1 2/3] LIFO Escape stack across Lightbox, Settings, FindBar, and Focus Mode verified');

    // 7. WYSIWYG Rich Text mode: single-click does NOT open lightbox; double-click and Ctrl+Click DO open lightbox
    await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="wysiwyg"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]').click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror img[alt="Architecture Diagram"]'))`);

    await evalJS(`document.querySelector('.rich-editor-prosemirror img[alt="Architecture Diagram"]').click()`);
    await sleep(80);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.lightbox-modal'))`),
      false,
      'Single-clicking image in WYSIWYG must keep image selectable for editing (no lightbox)'
    );

    await evalJS(`document.querySelector('.rich-editor-prosemirror img[alt="Architecture Diagram"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.lightbox-backdrop[data-lightbox-kind="image"]'))`);
    assert.equal(
      await evalJS(`document.activeElement === document.querySelector('.lightbox-modal')`),
      true,
      'Opening MediaLightbox from WYSIWYG must move focus into the modal dialog'
    );
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.lightbox-modal')`);

    await evalJS(`document.querySelector('.rich-editor-prosemirror img[alt="Architecture Diagram"]').dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.lightbox-backdrop[data-lightbox-kind="image"]'))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.lightbox-modal')`);
    console.log('PASS [WP1 3/3] WYSIWYG image double-click & Ctrl+Click lightbox (without blocking single-click edit) verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
};
