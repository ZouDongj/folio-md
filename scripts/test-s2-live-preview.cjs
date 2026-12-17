'use strict';

const { BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function until(win, expr, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const val = await win.webContents.executeJavaScript(expr, true);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`Timed out waiting for: ${expr}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCROLL_TO_POS_HELPER = `
  async function scrollToPos(cmView, scroller, pos, offsetY = 260) {
    for (let i = 0; i < 8; i++) {
      const blk = cmView.lineBlockAt(pos);
      const target = Math.max(0, blk.top - offsetY);
      if (Math.abs(scroller.scrollTop - target) > 2) {
        scroller.scrollTop = target;
        scroller.dispatchEvent(new Event('scroll'));
      }
      cmView.requestMeasure();
      await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => requestAnimationFrame(r));
      const coords = cmView.coordsAtPos(pos);
      if (coords) {
        const sRect = scroller.getBoundingClientRect();
        if (coords.top >= sRect.top + 20 && coords.bottom <= sRect.bottom - 20) {
          return coords;
        }
        scroller.scrollTop = Math.max(0, scroller.scrollTop + (coords.top - sRect.top) - offsetY);
        scroller.dispatchEvent(new Event('scroll'));
        cmView.requestMeasure();
        await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => requestAnimationFrame(r));
        const settled = cmView.coordsAtPos(pos);
        if (settled) return settled;
      }
    }
    return cmView.coordsAtPos(pos);
  }
`;

function buildS2Document(iconDataUri, tallSvgDataUri) {
  const tallCodeLines = Array.from(
    { length: 34 },
    (_, i) => `const tallLine_${i + 1} = "block-padding-value-${i + 1}";`
  );
  const fillerParagraphs = Array.from(
    { length: 18 },
    (_, i) =>
      `Filler paragraph ${i + 1}: Archival prose testing caret stability, scroll preservation, and layout shift compensation across Live Preview.`
  );

  return [
    '# S2 Live Preview Stabilization',
    '',
    'Top line with toggleword, [Jump to Bottom](#s2-bottom-anchor), [Broken Anchor](#does-not-exist), and [Ref Docs][folio-ref].',
    '',
    'Find contrast line: [needlelink](https://example.com) and `needlecode` and needlebottom.',
    '',
    `[![Linked Badge](${iconDataUri})](https://example.com/badge)`,
    '',
    '> > Nested quote line',
    '> ## Quoted Heading',
    '> - [ ] Quoted live task',
    '',
    '| Configuration Key | Default Setting | Production Value | Staging Override | Fallback Policy | Validation Rule | Audit Category | Release Milestone |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    '| WideCellAlphaOne | WideCellBetaTwo | WideCellGammaThree | WideCellDeltaFour | WideCellEpsilonFive | WideCellZetaSix | WideCellEtaSeven | WideCellThetaEight |',
    '| 101 | 102 | 103 | 104 | 105 | 106 | 107 | 108 |',
    '',
    '```mermaid',
    'flowchart LR',
    '  Start[Start Node] --> End[End Node]',
    '```',
    '',
    '```mermaid',
    'flowchart LR',
    '  Bad[Broken --> --> Syntax',
    '```',
    '',
    '![](missing-s2-image.png)',
    '',
    '---',
    '',
    `![Tall Shift Banner](${tallSvgDataUri})`,
    '',
    '```ts',
    ...tallCodeLines,
    '```',
    '',
    ...fillerParagraphs.flatMap((p) => [p, '']),
    'LOWER_CLICK_TARGET line for UB-02 layout shift and 2px jitter verification.',
    '',
    '| BottomKey | BottomVal |',
    '| :--- | :--- |',
    '| Alpha | Beta |',
    '| Gamma | Delta |',
    '',
    '- [ ] Bottom offscreen task checkbox',
    '',
    '```js',
    'const bottomCopyPayload = "copied-from-bottom";',
    '```',
    '',
    `![Bottom Lightbox Image](${iconDataUri})`,
    '',
    '## S2 Bottom Anchor',
    '',
    'Tail paragraph with needlebottom at the end.',
    '',
    '[folio-ref]: https://folio.dev "Folio Ref"',
    '',
  ].join('\n');
}

module.exports = async function testS2LivePreview({ url, tmpDir }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 's2-live-'));
  const docPath = path.join(workDir, 's2-live-preview.md');
  const iconBytes = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'));
  const iconDataUri = `data:image/png;base64,${iconBytes.toString('base64')}`;
  const tallSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="360" viewBox="0 0 600 360"><rect width="600" height="360" fill="#d97757"/></svg>`;
  const tallSvgDataUri = `data:image/svg+xml;base64,${Buffer.from(tallSvg, 'utf8').toString('base64')}`;
  const docContent = buildS2Document(iconDataUri, tallSvgDataUri);
  fs.writeFileSync(docPath, docContent, 'utf8');

  const preloadPath = path.join(workDir, 's2-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge } = require('electron');

const state = {
  docPath: ${JSON.stringify(docPath)},
  docDir: ${JSON.stringify(workDir)},
  docContent: ${JSON.stringify(docContent)},
  externalChangeCb: null,
  savedImages: [],
  openedExternal: [],
  openedLocal: [],
  statRequests: [],
};

contextBridge.exposeInMainWorld('__S2__', {
  setDiskContent: (nextContent) => {
    state.docContent = nextContent;
  },
  triggerExternalChange: () => {
    state.externalChangeCb?.({
      filePath: state.docPath,
      content: state.docContent,
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
      mtimeMs: Date.now() + 1000,
    });
  },
  getSavedImages: () => JSON.parse(JSON.stringify(state.savedImages)),
  getOpenedExternal: () => state.openedExternal.slice(),
  getOpenedLocal: () => state.openedLocal.slice(),
  getStatRequests: () => state.statRequests.slice(),
});

contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => state.docPath,
  readFile: async (p) => ({
    ok: true,
    filePath: p,
    dir: state.docDir,
    name: 's2-live-preview.md',
    content: state.docContent,
    mtimeMs: Date.now(),
    encoding: 'utf-8',
    lineEnding: '\\n',
    hasBom: false,
  }),
  writeFile: async (_p, content) => {
    state.docContent = content;
    return { ok: true, mtimeMs: Date.now() };
  },
  statPath: async (p) => {
    state.statRequests.push(p);
    if (/abs-note\\.pdf$/i.test(String(p))) {
      return { ok: true, isFile: true, isDirectory: false, ext: '.pdf' };
    }
    return { ok: true, isFile: true, isDirectory: false, ext: '.md' };
  },
  readFolderTree: async () => ({ ok: false }),
  openFolderDialog: async () => null,
  openFileDialog: async () => null,
  saveAsDialog: async () => ({ canceled: true }),
  exportPdf: async () => ({ canceled: true }),
  exportHtml: async () => ({ canceled: true }),
  exportPng: async () => ({ canceled: true }),
  openExternal: async (href) => {
    state.openedExternal.push(href);
    return true;
  },
  openLocalPath: async (p) => {
    state.openedLocal.push(p);
    return true;
  },
  revealInFolder: async () => true,
  revealInExplorer: async () => true,
  watchFile: () => {},
  watchFolder: () => {},
  setThemeOverlay: () => {},
  setLanguage: () => {},
  getPathForFile: () => '',
  getAttachmentDir: async () => null,
  confirmSaveBeforeImage: async () => true,
  saveImageAsset: async (payload) => {
    const idx = state.savedImages.length + 1;
    const rec = {
      ok: true,
      fileName: 'drop-' + idx + '.png',
      relativePath: './assets/s2-live-preview/drop-' + idx + '.png',
      absolutePath: state.docDir + '\\\\assets\\\\s2-live-preview\\\\drop-' + idx + '.png',
      alt: 'drop-' + idx,
      byteLength: payload.bytes ? payload.bytes.length : 0,
    };
    state.savedImages.push(rec);
    return rec;
  },
  pickImageDialog: async () => null,
  onFileExternalChange: (cb) => {
    state.externalChangeCb = cb;
    return () => {};
  },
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
      partition: `s2-live-preview-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[S2 RENDERER ERROR]', details.message);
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
        showLeftSidebar: false,
        showRightOutline: false,
        leftSidebarTab: 'files',
        viewMode: 'edit',
        editorMode: 'live',
        focusMode: false,
        lastFolderPath: null,
        recentFiles: [],
        shortcuts: {},
      }));
      localStorage.removeItem('folio-md-session-v1');
    })()`);
    await win.reload();
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-mermaid svg'))`, 12000);
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-mermaid .mermaid-error'))`, 12000);

    // -------------------------------------------------------------------------
    // [S2 1/5] UX-03 (CM6 Escape yields to active Escape layers) + LP-16 (Ctrl+B toggle off)
    // -------------------------------------------------------------------------
    const ux03Result = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      if (!cmView) throw new Error('Missing CM6 view');
      const text = cmView.state.doc.toString();
      const idx = text.indexOf('toggleword');
      cmView.dispatch({ selection: { anchor: idx, head: idx + 'toggleword'.length } });
      cmView.focus();

      // Open Settings popover via Ctrl+, while keeping CM6 focused with non-empty selection
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const popoverOpenBefore = Boolean(document.querySelector('.settings-popover'));

      // Re-focus CM6 so Escape fires inside .cm-content with active selection
      cmView.focus();
      const selLenBeforeEsc = cmView.state.selection.main.to - cmView.state.selection.main.from;
      cmContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const popoverOpenAfter = Boolean(document.querySelector('.settings-popover'));
      const selLenAfterPopoverEsc = cmView.state.selection.main.to - cmView.state.selection.main.from;

      // With no Escape layer active, Escape inside CM6 still runs simplifySelection
      cmView.focus();
      cmContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 40));
      const selLenAfterSimplify = cmView.state.selection.main.to - cmView.state.selection.main.from;

      // LP-16: Select toggleword -> Ctrl+B wraps -> Ctrl+B unwraps cleanly
      cmView.dispatch({ selection: { anchor: idx, head: idx + 'toggleword'.length } });
      cmView.focus();
      cmContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true, cancelable: true }));
      const afterWrap1 = cmView.state.doc.lineAt(idx).text;
      cmContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true, cancelable: true }));
      const afterWrap2 = cmView.state.doc.lineAt(idx).text;

      return {
        popoverOpenBefore,
        popoverOpenAfter,
        selLenBeforeEsc,
        selLenAfterPopoverEsc,
        selLenAfterSimplify,
        afterWrap1,
        afterWrap2,
      };
    })()`);
    assert.equal(ux03Result.popoverOpenBefore, true, 'Settings popover must open');
    assert.equal(ux03Result.popoverOpenAfter, false, 'UX-03: Escape inside CM6 with active selection must close Settings popover');
    assert.equal(ux03Result.selLenAfterPopoverEsc, ux03Result.selLenBeforeEsc, 'UX-03: Escape closing popover must NOT clear CM6 selection');
    assert.equal(ux03Result.selLenAfterSimplify, 0, 'UX-03: Escape with no active UI layer must still run CM6 simplifySelection');
    assert.ok(ux03Result.afterWrap1.includes('**toggleword**'), `LP-16: First Ctrl+B must wrap word, got: ${ux03Result.afterWrap1}`);
    assert.ok(
      ux03Result.afterWrap2.includes('toggleword') && !ux03Result.afterWrap2.includes('**toggleword**'),
      `LP-16: Second Ctrl+B must toggle off bold instead of producing ****toggleword****, got: ${ux03Result.afterWrap2}`
    );
    console.log('PASS [S2 1/5] UX-03 CM6 Escape yielding + LP-16 Ctrl+B toggle-off verified');

    // -------------------------------------------------------------------------
    // [S2 2/5] UB-02 (All 5 Caret-vs-Input / Jump-Back triggers!)
    // -------------------------------------------------------------------------
    // 2.1: No invisible multi-cursor on Ctrl+Click & broken anchor link Ctrl+Click never creates multi-cursor
    const multiCursorCheck = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      cmView.dispatch({ selection: { anchor: 2 } });
      cmView.focus();

      // Ctrl+Click a link pointing to non-existent anchor -> preventDefault always runs, ranges stay 1
      const brokenAnchor = document.querySelector('.cm-lp-link[data-lp-href="#does-not-exist"]');
      if (brokenAnchor) {
        const r = brokenAnchor.getBoundingClientRect();
        brokenAnchor.dispatchEvent(new MouseEvent('mousedown', {
          button: 0, ctrlKey: true, clientX: r.left + 6, clientY: r.top + r.height / 2, bubbles: true, cancelable: true,
        }));
      }
      const rangesAfterLink = cmView.state.selection.ranges.length;

      // Scroll down and Ctrl+Click a lower line -> must stay single selection (no invisible upper cursor)
      ${SCROLL_TO_POS_HELPER}
      const lowerIdx = cmView.state.doc.toString().indexOf('LOWER_CLICK_TARGET');
      const coords = await scrollToPos(cmView, scroller, lowerIdx + 6, 260);
      if (!coords) throw new Error('Failed to measure LOWER_CLICK_TARGET coordinates after scroll');
      return {
        rangesAfterLink,
        clickX: Math.round(coords.left + 4),
        clickY: Math.round(coords.top + 6),
        scrollTop: scroller.scrollTop,
      };
    })()`);
    assert.equal(multiCursorCheck.rangesAfterLink, 1, 'UB-02: Ctrl+Click on unresolved .cm-lp-link must not add second cursor');
    win.webContents.sendInputEvent({ type: 'mouseDown', x: multiCursorCheck.clickX, y: multiCursorCheck.clickY, button: 'left', modifiers: ['control'], clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: multiCursorCheck.clickX, y: multiCursorCheck.clickY, button: 'left', modifiers: ['control'], clickCount: 1 });
    await sleep(60);
    const afterCtrlClick = await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      return {
        rangeCount: cmView.state.selection.ranges.length,
        headLineText: cmView.state.doc.lineAt(cmView.state.selection.main.head).text,
      };
    })()`);
    assert.equal(afterCtrlClick.rangeCount, 1, 'UB-02: Ctrl+Click must never create invisible multi-cursor');
    assert.ok(afterCtrlClick.headLineText.includes('LOWER_CLICK_TARGET'), `UB-02: Caret must land on clicked lower line, got: ${afterCtrlClick.headLineText}`);

    // 2.2: Upper block refold (+360px Tall Image expansion) layout shift compensation + 2px jitter suppression
    const shiftSetup = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      const doc = cmView.state.doc.toString();
      // Place cursor on the 1-line Tall Shift Banner image so it unfolds from 360px -> 1 raw line!
      const tallImgIdx = doc.indexOf('![Tall Shift Banner]');
      cmView.dispatch({ selection: { anchor: tallImgIdx + 3 } });
      await new Promise((r) => setTimeout(r, 80));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      // Scroll down to LOWER_CLICK_TARGET while upper image remains unfolded as 1 line
      ${SCROLL_TO_POS_HELPER}
      const lowerIdx = doc.indexOf('LOWER_CLICK_TARGET');
      const coords = await scrollToPos(cmView, scroller, lowerIdx + 6, 300);
      if (!coords) throw new Error('Failed to measure LOWER_CLICK_TARGET before refold test');
      const sRect = scroller.getBoundingClientRect();
      return {
        tallUnfoldedBefore: document.querySelectorAll('.cm-lp-active-block-line').length >= 1,
        clickX: Math.round(coords.left + 4),
        clickY: Math.round(coords.top + 6),
        beforeRelY: Math.round(coords.top - sRect.top),
        beforeScrollTop: scroller.scrollTop,
      };
    })()`);
    assert.equal(shiftSetup.tallUnfoldedBefore, true, 'Tall upper image block must be unfolded before clicking lower line');

    // Click LOWER_CLICK_TARGET with a 2px hand jitter mouseMove before mouseUp
    win.webContents.sendInputEvent({ type: 'mouseDown', x: shiftSetup.clickX, y: shiftSetup.clickY, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseMove', x: shiftSetup.clickX + 1, y: shiftSetup.clickY + 2, modifiers: ['leftButtonDown'] });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: shiftSetup.clickX + 1, y: shiftSetup.clickY + 2, button: 'left', clickCount: 1 });
    await sleep(160);

    const afterShiftClick = await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      const sRect = scroller.getBoundingClientRect();
      const sel = cmView.state.selection.main;
      const coords = cmView.coordsAtPos(sel.head);
      return {
        emptySelection: sel.empty,
        selLength: sel.to - sel.from,
        lineText: cmView.state.doc.lineAt(sel.head).text,
        tallRefolded: document.querySelectorAll('.cm-lp-active-block-line').length === 0,
        afterRelY: coords ? Math.round(coords.top - sRect.top) : null,
        afterScrollTop: scroller.scrollTop,
        inViewport: coords ? coords.top >= sRect.top - 4 && coords.bottom <= sRect.bottom + 4 : false,
      };
    })()`);
    assert.equal(afterShiftClick.tallRefolded, true, 'Upper tall image block must refold when lower line is clicked');
    assert.equal(afterShiftClick.emptySelection, true, `UB-02: 2px mouse jitter after +360px layout shift must NOT drag-select text (selLength=${afterShiftClick.selLength})`);
    assert.ok(afterShiftClick.lineText.includes('LOWER_CLICK_TARGET'), `UB-02: Cursor must stay on LOWER_CLICK_TARGET, got: ${afterShiftClick.lineText}`);
    assert.equal(afterShiftClick.inViewport, true, `UB-02: Clicked line must remain visible in viewport after upper refold (afterRelY=${afterShiftClick.afterRelY})`);
    assert.ok(
      afterShiftClick.afterRelY !== null && Math.abs(afterShiftClick.afterRelY - shiftSetup.beforeRelY) <= 45,
      `UB-02: Scroll compensation must keep clicked line pinned near pointer despite +360px refold (before=${shiftSetup.beforeRelY}, after=${afterShiftClick.afterRelY}, scroll=${shiftSetup.beforeScrollTop}->${afterShiftClick.afterScrollTop})`
    );

    // 2.3: Margin click fallback (`posAtCoords(..., false)`) relocates caret to clicked vertical level
    const marginCheck = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      // Put cursor at line 1 while scrolled down near LOWER_CLICK_TARGET
      cmView.dispatch({ selection: { anchor: 2 } });
      ${SCROLL_TO_POS_HELPER}
      const lowerIdx = cmView.state.doc.toString().indexOf('LOWER_CLICK_TARGET');
      const coords = await scrollToPos(cmView, scroller, lowerIdx, 220);
      if (!coords) throw new Error('Failed to measure LOWER_CLICK_TARGET for margin click');
      const sRect = scroller.getBoundingClientRect();
      // Click blank left margin of .live-preview-scroll
      scroller.dispatchEvent(new MouseEvent('mousedown', {
        button: 0,
        clientX: sRect.left + 8,
        clientY: coords.top + 6,
        bubbles: true,
        cancelable: true,
      }));
      const headLine = cmView.state.doc.lineAt(cmView.state.selection.main.head).number;
      const lowerLine = cmView.state.doc.lineAt(lowerIdx).number;
      return { headLine, lowerLine };
    })()`);
    assert.ok(
      Math.abs(marginCheck.headLine - marginCheck.lowerLine) <= 2,
      `UB-02: Clicking .live-preview-scroll margin must move caret to lower line (got head=${marginCheck.headLine}, expected~${marginCheck.lowerLine})`
    );

    // 2.4: Off-screen caret blurred on TaskCheckboxWidget, Copy button, and Lightbox clicks
    const offscreenWidgetsCheck = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');

      // Put focused caret at top line 1, then scroll to very bottom
      cmView.dispatch({ selection: { anchor: 2 } });
      cmView.focus();
      scroller.scrollTop = scroller.scrollHeight;
      await new Promise((r) => setTimeout(r, 120));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const focusedBeforeTask = document.activeElement === cmContent;

      // Click bottom TaskCheckboxWidget
      const checkboxes = Array.from(document.querySelectorAll('.cm-lp-task-checkbox'));
      const bottomCb = checkboxes[checkboxes.length - 1];
      bottomCb.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 40));
      const blurredAfterTask = document.activeElement !== cmContent;
      const taskToggled = cmView.state.doc.toString().includes('- [x] Bottom offscreen task checkbox');

      // Re-focus off-screen caret at top while staying scrolled at bottom, then click bottom Copy button
      cmContent.focus({ preventScroll: true });
      const copyBtns = Array.from(document.querySelectorAll('.cm-lp-kind-codeblock .code-copy-btn'));
      const bottomCopy = copyBtns[copyBtns.length - 1];
      bottomCopy.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 40));
      const blurredAfterCopy = document.activeElement !== cmContent;

      // Re-focus off-screen caret at top while scrolled at bottom, click bottom Image -> Lightbox -> Escape
      const scrollBeforeLightbox = scroller.scrollTop;
      cmContent.focus({ preventScroll: true });
      const imgs = Array.from(document.querySelectorAll('.cm-lp-kind-image img.cm-lp-block-img'));
      const bottomImg = imgs[imgs.length - 1];
      bottomImg.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const lightboxOpened = Boolean(document.querySelector('.lightbox-backdrop[data-lightbox-kind="image"]'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const scrollAfterLightboxClose = scroller.scrollTop;
      const blurredAfterLightbox = document.activeElement !== cmContent;

      return {
        focusedBeforeTask,
        blurredAfterTask,
        taskToggled,
        blurredAfterCopy,
        lightboxOpened,
        scrollBeforeLightbox,
        scrollAfterLightboxClose,
        blurredAfterLightbox,
      };
    })()`);
    assert.equal(offscreenWidgetsCheck.focusedBeforeTask, true);
    assert.equal(offscreenWidgetsCheck.taskToggled, true, 'Bottom task checkbox must toggle');
    assert.equal(offscreenWidgetsCheck.blurredAfterTask, true, 'UB-02: Clicking off-screen task checkbox must blur off-screen caret');
    assert.equal(offscreenWidgetsCheck.blurredAfterCopy, true, 'UB-02: Clicking off-screen Copy button must blur off-screen caret');
    assert.equal(offscreenWidgetsCheck.lightboxOpened, true, 'Bottom image click must open Lightbox');
    assert.equal(offscreenWidgetsCheck.blurredAfterLightbox, true, 'UB-02: Closing Lightbox opened while caret was off-screen must not restore focus to off-screen caret');
    assert.ok(
      Math.abs(offscreenWidgetsCheck.scrollAfterLightboxClose - offscreenWidgetsCheck.scrollBeforeLightbox) <= 20,
      `UB-02: Closing Lightbox must not jump scroll back to top (before=${offscreenWidgetsCheck.scrollBeforeLightbox}, after=${offscreenWidgetsCheck.scrollAfterLightboxClose})`
    );

    // 2.5: Active IME composition ends cleanly on mousedown before relocating selection
    const imeCoords = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      cmView.dispatch({ selection: { anchor: 2 } });
      cmView.focus();
      cmContent.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      cmContent.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'ni' }));
      const startedBefore = cmView.compositionStarted || cmView.composing;

      ${SCROLL_TO_POS_HELPER}
      const lowerIdx = cmView.state.doc.toString().indexOf('LOWER_CLICK_TARGET');
      const coords = await scrollToPos(cmView, scroller, lowerIdx + 5, 240);
      if (!coords) throw new Error('Failed to measure LOWER_CLICK_TARGET for IME click');
      return {
        startedBefore,
        clickX: Math.round(coords.left + 4),
        clickY: Math.round(coords.top + 6),
      };
    })()`);
    assert.equal(imeCoords.startedBefore, true, 'Synthetic IME composition must set compositionStarted');
    win.webContents.sendInputEvent({ type: 'mouseDown', x: imeCoords.clickX, y: imeCoords.clickY, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: imeCoords.clickX, y: imeCoords.clickY, button: 'left', clickCount: 1 });
    await sleep(60);
    const afterImeClick = await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      return {
        composing: cmView.composing,
        compositionStarted: cmView.compositionStarted,
        lineText: cmView.state.doc.lineAt(cmView.state.selection.main.head).text,
      };
    })()`);
    assert.equal(afterImeClick.composing, false, 'UB-02: Clicking while IME composing must clear view.composing');
    assert.equal(afterImeClick.compositionStarted, false, 'UB-02: Clicking while IME composing must clear view.compositionStarted');
    assert.ok(afterImeClick.lineText.includes('LOWER_CLICK_TARGET'), `UB-02: Selection must relocate cleanly after ending IME, got: ${afterImeClick.lineText}`);
    console.log('PASS [S2 2/5] UB-02 all 5 Live Preview caret-vs-input / jump-back paths verified');

    // -------------------------------------------------------------------------
    // [S2 3/5] RT-01 (Wide table constraint at narrow 780x540 + sidebar) & RT-05 (Non-overlapping </> & Mermaid header)
    // -------------------------------------------------------------------------
    win.setContentSize(780, 540);
    await evalJS(`(() => {
      // Open left sidebar to create tight viewport (~500px) and move cursor to line 1 so all widgets collapse
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      cmView.dispatch({ selection: { anchor: 2 } });
      const scroller = document.querySelector('.live-preview-scroll');
      if (scroller) scroller.scrollTop = 0;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.sidebar'))`);
    await sleep(160);

    const geom = await evalJS(`(async () => {
      ${SCROLL_TO_POS_HELPER}
      const scroller = document.querySelector('.live-preview-scroll');
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const doc = cmView.state.doc.toString();

      // Measure Table at top (wide 8-col table at 780x540 + sidebar)
      await scrollToPos(cmView, scroller, doc.indexOf('| Configuration Key |'), 120);
      const tableWidget = document.querySelector('.cm-lp-kind-table');
      const tableScroll = tableWidget?.querySelector('.table-scroll');
      const tableEditBtn = tableWidget?.querySelector('[data-lp-edit-source="true"]');
      const firstTh = tableWidget?.querySelector('th');
      if (!tableWidget || !tableScroll || !tableEditBtn || !firstTh) {
        throw new Error('Missing rendered table widget elements at 780x540');
      }
      const sRect = scroller.getBoundingClientRect();
      const cRect = cmContent.getBoundingClientRect();
      const twRect = tableWidget.getBoundingClientRect();
      const teRect = tableEditBtn.getBoundingClientRect();
      const thRect = firstTh.getBoundingClientRect();
      const tableHasInternalHScroll = tableScroll.scrollWidth > tableScroll.clientWidth + 10;
      const tableToolbarCount = document.querySelectorAll('.live-editor-cm .table-toolbar').length;

      // Measure Mermaid header vs SVG
      await scrollToPos(cmView, scroller, doc.indexOf('Start[Start Node]'), 140);
      const mermaidWidget = document.querySelector('.cm-lp-kind-mermaid');
      const mermaidHeader = mermaidWidget?.querySelector('.mermaid-card-header');
      const mermaidSvg = mermaidWidget?.querySelector('.mermaid-canvas svg');
      if (!mermaidWidget || !mermaidHeader || !mermaidSvg) {
        throw new Error('Missing rendered mermaid widget elements at 780x540');
      }
      const mhRect = mermaidHeader.getBoundingClientRect();
      const msRect = mermaidSvg.getBoundingClientRect();

      // Measure HR </> chip vs HR widget bounds
      await scrollToPos(cmView, scroller, doc.indexOf('\\n---\\n') + 1, 140);
      const hrWidget = document.querySelector('.cm-lp-kind-hr');
      const hrEditBtn = hrWidget?.querySelector('[data-lp-edit-source="true"]');
      if (!hrWidget || !hrEditBtn) {
        throw new Error('Missing rendered HR widget elements at 780x540');
      }
      const hwRect = hrWidget.getBoundingClientRect();
      const heRect = hrEditBtn.getBoundingClientRect();

      return {
        scrollerWidth: Math.round(sRect.width),
        cmContentFlexShrink: getComputedStyle(cmContent).flexShrink,
        cmContentRight: Math.round(cRect.right),
        scrollerRight: Math.round(sRect.right),
        tableWidgetRight: Math.round(twRect.right),
        tableHasInternalHScroll,
        tableToolbarCount,
        tableEditBottom: Math.round(teRect.bottom),
        thTop: Math.round(thRect.top),
        mermaidHeaderBottom: Math.round(mhRect.bottom),
        mermaidSvgTop: Math.round(msRect.top),
        hrEditTop: Math.round(heRect.top),
        hrEditBottom: Math.round(heRect.bottom),
        hrWidgetTop: Math.round(hwRect.top),
        hrWidgetBottom: Math.round(hwRect.bottom),
      };
    })()`);
    assert.equal(
      geom.cmContentFlexShrink,
      '1',
      `RT-01: .cm-content flex-shrink must beat CM6 base theme 0 (got ${geom.cmContentFlexShrink})`
    );
    assert.ok(
      geom.cmContentRight <= geom.scrollerRight + 1,
      `RT-01: Wide table must NOT stretch .cm-content past viewport (cmContent.right=${geom.cmContentRight}, scroller.right=${geom.scrollerRight})`
    );
    assert.ok(
      geom.tableWidgetRight <= geom.scrollerRight + 1,
      `RT-01: Table widget must stay within viewport (tableWidget.right=${geom.tableWidgetRight}, scroller.right=${geom.scrollerRight})`
    );
    assert.equal(geom.tableHasInternalHScroll, true, 'RT-01: Wide table must preserve internal horizontal scrolling on .table-scroll');
    assert.equal(geom.tableToolbarCount, 0, 'WP7 compatibility: .live-editor-cm must still strip .table-toolbar');
    assert.ok(
      geom.tableEditBottom <= geom.thTop + 1,
      `RT-05: Table </> button must sit above <th> with zero overlap (btn.bottom=${geom.tableEditBottom}, th.top=${geom.thTop})`
    );
    assert.ok(
      geom.mermaidHeaderBottom <= geom.mermaidSvgTop + 1,
      `RT-05: Mermaid header bar must sit above SVG with zero overlap (header.bottom=${geom.mermaidHeaderBottom}, svg.top=${geom.mermaidSvgTop})`
    );
    assert.ok(
      geom.hrEditTop >= geom.hrWidgetTop - 1 && geom.hrEditBottom <= geom.hrWidgetBottom + 1,
      `RT-05: HR </> button must stay strictly inside HR widget bounds (btn=[${geom.hrEditTop},${geom.hrEditBottom}], widget=[${geom.hrWidgetTop},${geom.hrWidgetBottom}])`
    );

    // Close sidebar and restore desktop window size
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', ctrlKey: true, bubbles: true, cancelable: true }))`);
    win.setContentSize(1280, 820);
    await sleep(120);
    console.log('PASS [S2 3/5] RT-01 narrow-window wide-table constraint + RT-05 Table/Mermaid/HR non-overlap geometry verified');

    // -------------------------------------------------------------------------
    // [S2 4/5] LP-01 (Scroll preserved on Live->Read->Live), LP-14 (Off-screen wheel sync),
    //          LP-02 (External reload history reset & widget/margin image drop), LP-06 (FindBar focus guard)
    // -------------------------------------------------------------------------
    // LP-14: Caret at top line 1, wheel-scroll deep down -> Ctrl+E to Read -> Read lands at scrolled position!
    await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      cmView.dispatch({ selection: { anchor: 2 } });
      scroller.scrollTop = 950;
      scroller.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.preview-pane .md-body'))`);
    await sleep(120);
    const readScrollFromWheel = await evalJS(`document.querySelector('.preview-pane')?.scrollTop || 0`);
    assert.ok(
      readScrollFromWheel > 300,
      `LP-14: Switching Live -> Read after wheel scrolling away from line 0 must stay scrolled down (got preview.scrollTop=${readScrollFromWheel})`
    );

    // LP-01: Switch straight back Read -> Live without scrolling Read -> Live Preview must restore scrollTop (NOT 0!)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    await sleep(100);
    const restoredLiveScroll = await evalJS(`document.querySelector('.live-preview-scroll')?.scrollTop || 0`);
    assert.ok(
      restoredLiveScroll > 400,
      `LP-01: Returning to Live Preview must restore saved scrollTop instead of resetting to 0 (got ${restoredLiveScroll})`
    );

    // LP-06: Deleting last find match while CM6 has focus must NOT yank scrollTop back to match #1
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'needlebottom');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.querySelector('.find-count')?.textContent?.includes('2')`);
    // Navigate to match 2 (at the bottom of the document), focus CM6, and edit it
    const lp06Check = await evalJS(`(async () => {
      const input = document.querySelector('.find-input');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 120));
      const scroller = document.querySelector('.live-preview-scroll');
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scrollBeforeEdit = scroller.scrollTop;
      const doc = cmView.state.doc.toString();
      const lastIdx = doc.lastIndexOf('needlebottom');
      cmView.focus();
      cmView.dispatch({ changes: { from: lastIdx, to: lastIdx + 'needlebottom'.length, insert: 'editedtail' } });
      await new Promise((r) => setTimeout(r, 140));
      const scrollAfterEdit = scroller.scrollTop;
      // Close FindBar cleanly
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      return { scrollBeforeEdit, scrollAfterEdit };
    })()`);
    await until(win, `!document.querySelector('.find-bar')`);
    assert.ok(lp06Check.scrollBeforeEdit > 500, `Expected bottom match scroll > 500, got ${lp06Check.scrollBeforeEdit}`);
    assert.ok(
      Math.abs(lp06Check.scrollAfterEdit - lp06Check.scrollBeforeEdit) <= 120,
      `LP-06: Deleting last match while CM6 has focus must not yank scroll back to match #1 (before=${lp06Check.scrollBeforeEdit}, after=${lp06Check.scrollAfterEdit})`
    );

    // LP-02 part B: Image drop on blank margin & collapsed table widget inserts cleanly with single-step Ctrl+Z
    const dropCheck = await evalJS(`(async () => {
      ${SCROLL_TO_POS_HELPER}
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      cmView.dispatch({ selection: { anchor: 2 } });
      scroller.scrollTop = 0;
      await new Promise((r) => setTimeout(r, 60));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      // 1) Drop PNG on blank margin of .live-preview-scroll
      const sRect = scroller.getBoundingClientRect();
      const dt1 = new DataTransfer();
      dt1.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'margin.png', { type: 'image/png' }));
      scroller.dispatchEvent(new DragEvent('drop', { dataTransfer: dt1, clientX: sRect.left + 6, clientY: sRect.top + 40, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 140));
      const hasMarginImg = cmView.state.doc.toString().includes('drop-1.png');

      // Single-step Ctrl+Z removes margin-dropped image cleanly
      cmView.focus();
      cmContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const marginImgUndone = !cmView.state.doc.toString().includes('drop-1.png');

      // 2) Drop PNG directly on collapsed .cm-lp-kind-table widget
      cmView.dispatch({ selection: { anchor: 2 } });
      await scrollToPos(cmView, scroller, cmView.state.doc.toString().indexOf('| Configuration Key |'), 180);
      const tbl = document.querySelector('.cm-lp-kind-table');
      if (!tbl) throw new Error('Collapsed .cm-lp-kind-table not found before widget drop');
      const tRect = tbl.getBoundingClientRect();
      const dt2 = new DataTransfer();
      dt2.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'widget.png', { type: 'image/png' }));
      tbl.dispatchEvent(new DragEvent('drop', { dataTransfer: dt2, clientX: tRect.left + 20, clientY: tRect.top + 30, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 140));
      const hasWidgetImg = cmView.state.doc.toString().includes('drop-2.png');

      cmView.focus();
      cmContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const widgetImgUndone = !cmView.state.doc.toString().includes('drop-2.png');

      return { hasMarginImg, marginImgUndone, hasWidgetImg, widgetImgUndone };
    })()`);
    assert.equal(dropCheck.hasMarginImg, true, 'LP-02: Dropping image onto blank margin must insert image markdown');
    assert.equal(dropCheck.marginImgUndone, true, 'LP-02: Single Ctrl+Z must undo margin-dropped image');
    assert.equal(dropCheck.hasWidgetImg, true, 'LP-02: Dropping image onto collapsed block widget must insert image markdown');
    assert.equal(dropCheck.widgetImgUndone, true, 'LP-02: Single Ctrl+Z must undo widget-dropped image');

    // LP-02 part A: External reload resets undo history so Ctrl+Z never splices pre-reload text
    // Save current edits cleanly first so external reload auto-applies without conflict prompt, then make a fresh edit + reload
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `!document.title.startsWith('● ')`);
    const reloadUndoCheck = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      // Make a local edit then save so undo history holds a pre-reload change, then trigger clean external disk update
      cmView.dispatch({ changes: { from: 0, to: 0, insert: 'PRE_RELOAD_TOKEN ' } });
      await new Promise((r) => setTimeout(r, 60));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 120));

      const freshExternal = '# Fresh Disk Reload Content\\n\\nExternal paragraph intact.\\n';
      window.__S2__.setDiskContent(freshExternal);
      window.__S2__.triggerExternalChange();
      await new Promise((r) => setTimeout(r, 160));
      const afterReloadDoc = cmView.state.doc.toString();

      // Press Ctrl+Z after reload -> must NOT splice PRE_RELOAD_TOKEN back
      cmView.focus();
      cmContent.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const afterUndoDoc = cmView.state.doc.toString();

      // Restore original rich S2 document for step 5
      window.__S2__.setDiskContent(${JSON.stringify(docContent)});
      window.__S2__.triggerExternalChange();
      await new Promise((r) => setTimeout(r, 160));
      return { afterReloadDoc, afterUndoDoc };
    })()`);
    assert.ok(reloadUndoCheck.afterReloadDoc.includes('Fresh Disk Reload Content'), 'External reload must update CM6 document');
    assert.equal(
      reloadUndoCheck.afterUndoDoc,
      reloadUndoCheck.afterReloadDoc,
      `LP-02: Ctrl+Z after external reload must NOT splice pre-reload text (got=${JSON.stringify(reloadUndoCheck.afterUndoDoc)})`
    );
    console.log('PASS [S2 4/5] LP-01 scroll preservation, LP-02 reload undo reset & image drops, LP-06 find focus guard, & LP-14 offscreen sync verified');

    // -------------------------------------------------------------------------
    // [S2 5/5] LP-04, LP-05, LP-07, LP-11, LP-13, LP-15, LP-17 live DOM & interaction checks
    // -------------------------------------------------------------------------
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-table') && document.querySelector('.cm-lp-kind-image.is-broken') && document.querySelector('.cm-lp-kind-mermaid .mermaid-error'))`, 12000);
    const s2DomCheck = await evalJS(`(async () => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const scroller = document.querySelector('.live-preview-scroll');
      cmView.dispatch({ selection: { anchor: 2 } });
      scroller.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      // LP-04: Linked badge renders as .cm-lp-linked-badge with link href
      const badgeEl = document.querySelector('.cm-lp-linked-badge[data-lp-href="https://example.com/badge"]');

      // LP-11: Nested blockquote, quoted heading, and quoted interactive task checkbox
      const hasDeepQuote = Boolean(document.querySelector('.cm-lp-blockquote-line.cm-lp-blockquote-d2'));
      const hasQuotedHeading = Boolean(document.querySelector('.cm-lp-blockquote-line.cm-lp-h2'));
      const quotedCb = document.querySelector('.cm-lp-blockquote-line .cm-lp-task-checkbox');
      let quotedTaskToggled = false;
      if (quotedCb) {
        quotedCb.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 40));
        quotedTaskToggled = cmView.state.doc.toString().includes('> - [x] Quoted live task');
      }

      // LP-17: Reference link [Ref Docs][folio-ref] resolves to https://folio.dev
      const refLink = document.querySelector('.cm-lp-link[data-lp-href="https://folio.dev"]');

      // LP-13: Broken image has visible non-zero fallback and non-zoom-in cursor; Mermaid error has styled background
      const brokenImgWrap = document.querySelector('.cm-lp-kind-image.is-broken');
      const brokenRect = brokenImgWrap?.getBoundingClientRect();
      const brokenCursor = brokenImgWrap ? getComputedStyle(brokenImgWrap).cursor : '';
      const mermaidErr = document.querySelector('.cm-lp-kind-mermaid .mermaid-error');
      const mermaidErrBg = mermaidErr ? getComputedStyle(mermaidErr).backgroundColor : '';

      // LP-07: Mousedown on horizontal scrollbar track of wide table must NOT unfold the table
      const tableScroll = document.querySelector('.cm-lp-kind-table .table-scroll');
      let tableStillFoldedAfterScrollbarDrag = false;
      if (tableScroll) {
        // Shrink momentarily if needed so scrollbar is present
        tableScroll.style.maxWidth = '320px';
        await new Promise((r) => requestAnimationFrame(r));
        const r = tableScroll.getBoundingClientRect();
        const trackY = r.top + tableScroll.clientTop + tableScroll.clientHeight + 4;
        tableScroll.dispatchEvent(new MouseEvent('mousedown', {
          button: 0,
          clientX: r.left + 40,
          clientY: trackY,
          bubbles: true,
          cancelable: true,
        }));
        await new Promise((r) => setTimeout(r, 40));
        tableStillFoldedAfterScrollbarDrag = Boolean(document.querySelector('.cm-lp-kind-table'));
        tableScroll.style.maxWidth = '';
      }

      // LP-05: Active .folio-find-hit.current over link and inline code must have contrasting text vs background
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 60));
      const findInput = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(findInput, 'needlelink');
      findInput.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      const linkHit = document.querySelector('.live-editor-cm .folio-find-hit.current');
      const linkHitStyle = linkHit ? getComputedStyle(linkHit) : null;
      const linkHitContrastOk = Boolean(linkHitStyle && linkHitStyle.color !== linkHitStyle.backgroundColor);

      setter.call(findInput, 'needlecode');
      findInput.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      const codeHit = document.querySelector('.live-editor-cm .folio-find-hit.current');
      const codeHitStyle = codeHit ? getComputedStyle(codeHit) : null;
      const codeHitContrastOk = Boolean(
        codeHitStyle &&
          codeHitStyle.color !== codeHitStyle.backgroundColor &&
          codeHitStyle.backgroundColor !== 'rgba(0, 0, 0, 0)'
      );
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 60));

      // LP-15: Ctrl+Click #s2-bottom-anchor jumps cursor & scrolls to ## S2 Bottom Anchor
      cmView.dispatch({ selection: { anchor: 2 } });
      scroller.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const anchorLink = document.querySelector('.cm-lp-link[data-lp-href="#s2-bottom-anchor"]');
      if (anchorLink) {
        const r = anchorLink.getBoundingClientRect();
        anchorLink.dispatchEvent(new MouseEvent('mousedown', {
          button: 0, ctrlKey: true, clientX: r.left + 8, clientY: r.top + r.height / 2, bubbles: true, cancelable: true,
        }));
      }
      await new Promise((r) => setTimeout(r, 120));
      const jumpedLineText = cmView.state.doc.lineAt(cmView.state.selection.main.head).text;

      // LP-15 part 2: Unsaved tab (dirPath === null) opens Windows absolute local path on Ctrl+Click
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 160));
      const unsavedCm = document.querySelector('.live-editor-cm .cm-content');
      const unsavedView = unsavedCm?.cmTile?.root?.view || unsavedCm?.cmView?.view;
      unsavedView.dispatch({
        changes: { from: 0, to: unsavedView.state.doc.length, insert: '# Draft\\n\\nOpen [PDF](C:/docs/abs-note.pdf)\\n' },
        selection: { anchor: 0 },
      });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const absLink = document.querySelector('.cm-lp-link[data-lp-href="C:/docs/abs-note.pdf"]');
      if (absLink) {
        const r = absLink.getBoundingClientRect();
        absLink.dispatchEvent(new MouseEvent('mousedown', {
          button: 0, ctrlKey: true, clientX: r.left + 6, clientY: r.top + r.height / 2, bubbles: true, cancelable: true,
        }));
      }
      await new Promise((r) => setTimeout(r, 120));
      const openedLocalPaths = window.__S2__.getOpenedLocal();

      return {
        hasBadge: Boolean(badgeEl),
        hasDeepQuote,
        hasQuotedHeading,
        quotedTaskToggled,
        hasRefLink: Boolean(refLink),
        brokenImgVisible: Boolean(brokenRect && brokenRect.height >= 28 && brokenRect.width >= 40),
        brokenCursor,
        mermaidErrBg,
        tableStillFoldedAfterScrollbarDrag,
        linkHitContrastOk,
        codeHitContrastOk,
        jumpedLineText,
        openedLocalPaths,
      };
    })()`);

    assert.equal(s2DomCheck.hasBadge, true, 'LP-04: Linked badge image must render with .cm-lp-linked-badge and link href');
    assert.equal(s2DomCheck.hasDeepQuote, true, 'LP-11: Nested > > blockquote must render .cm-lp-blockquote-d2');
    assert.equal(s2DomCheck.hasQuotedHeading, true, 'LP-11: Quoted heading > ## must render heading styling');
    assert.equal(s2DomCheck.quotedTaskToggled, true, 'LP-11: Clicking quoted task checkbox must toggle > - [ ] to > - [x]');
    assert.equal(s2DomCheck.hasRefLink, true, 'LP-17: Reference link [Ref Docs][folio-ref] must resolve href');
    assert.equal(s2DomCheck.brokenImgVisible, true, 'LP-13: Broken image with empty alt must render visible non-zero fallback');
    assert.notEqual(s2DomCheck.brokenCursor, 'zoom-in', 'LP-13: Broken image must not show zoom-in cursor');
    assert.ok(
      s2DomCheck.mermaidErrBg && s2DomCheck.mermaidErrBg !== 'rgba(0, 0, 0, 0)',
      `LP-13: Mermaid error must render with styled background, got: ${s2DomCheck.mermaidErrBg}`
    );
    assert.equal(s2DomCheck.tableStillFoldedAfterScrollbarDrag, true, 'LP-07: Mousedown on table scrollbar track must NOT unfold table');
    assert.equal(s2DomCheck.linkHitContrastOk, true, 'LP-05: Active find hit over link must have distinct text and background colors');
    assert.equal(s2DomCheck.codeHitContrastOk, true, 'LP-05: Active find hit over inline code must have distinct accent background and contrasting text');
    assert.ok(
      s2DomCheck.jumpedLineText.includes('S2 Bottom Anchor'),
      `LP-15: Ctrl+Click #s2-bottom-anchor must jump to ## S2 Bottom Anchor, got: ${s2DomCheck.jumpedLineText}`
    );
    assert.ok(
      s2DomCheck.openedLocalPaths.some((p) => /abs-note\.pdf$/i.test(p)),
      `LP-15: Unsaved tab must open Windows absolute local path on Ctrl+Click, got: ${JSON.stringify(s2DomCheck.openedLocalPaths)}`
    );
    console.log('PASS [S2 5/5] LP-04/05/07/11/13/15/17 live DOM, contrast, scrollbar, broken media, anchors & ref links verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup error
    }
  }
};
