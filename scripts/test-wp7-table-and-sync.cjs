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

function buildLongSyncDoc() {
  const lines = [
    '# Scroll Sync & Table Toolbar Verification',
    '',
    '## Section 1: Tables',
    '',
    '| Feature | Mode | Status |',
    '| :--- | :--- | :--- |',
    '| Compact 3-col table | Comfortable | Ready for non-overlap check |',
    '| Action toolbar | Sticky flex | Never overlaps header |',
    '',
    '| Configuration Key | Default Setting | Production Value | Staging Override | Fallback Policy | Validation Rule | Audit Category | Release Milestone |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    '| Alpha-Long-Value | Beta-Long-Value | Gamma-Long-Value | Delta-Long-Value | Epsilon-Long-Value | Zeta-Long-Value | Eta-Long-Value | Theta-Long-Value |',
    '| 1001 | 1002 | 1003 | 1004 | 1005 | 1006 | 1007 | 1008 |',
    '',
    '| Key | Value |',
    '| :--- | :--- |',
    '| Narrow | Two columns |',
    '',
  ];

  for (let s = 2; s <= 7; s += 1) {
    lines.push(`## Section ${s}: Narrative Block ${s}`);
    lines.push('');
    for (let p = 1; p <= 4; p += 1) {
      lines.push(
        `Paragraph S${s}P${p}: Archival prose line for testing deterministic scroll synchronization between Obsidian-style Live Preview and Read preview mode.`
      );
      lines.push('');
    }
  }

  lines.push('## Section 8: Long Checklist');
  lines.push('');
  for (let i = 1; i <= 24; i += 1) {
    lines.push(`- [ ] Checklist item ${i} marker-item-${i}`);
  }
  lines.push('');
  lines.push('## Section 9: Deep Anchor Target');
  lines.push('');
  lines.push('TARGET_ANCHOR_ALPHA: Cursor lands right here before switching to Read mode.');
  lines.push('');
  for (let p = 1; p <= 6; p += 1) {
    lines.push(`Trailing filler paragraph ${p} to keep Section 9 comfortably scrollable.`);
    lines.push('');
  }
  lines.push('## Section 10: Final Footer Target');
  lines.push('');
  lines.push('TARGET_ANCHOR_OMEGA: Bottom section verification marker.');
  lines.push('');
  return lines.join('\n');
}

module.exports = async function testWp7TableAndSync({ url, tmpDir }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 'wp7-'));
  const docPath = path.join(workDir, 'wp7-doc.md');
  const docContent = buildLongSyncDoc();
  fs.writeFileSync(docPath, docContent, 'utf8');

  const preloadPath = path.join(workDir, 'wp7-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `
    const { contextBridge } = require('electron');
    const fs = require('node:fs');
    const path = require('node:path');
    const docPath = ${JSON.stringify(docPath)};
    const state = { exportedHtml: null, pinnedExcerpts: [] };
    contextBridge.exposeInMainWorld('__WP7__', {
      getExportedHtml: () => state.exportedHtml,
      getPinnedExcerpts: () => JSON.parse(JSON.stringify(state.pinnedExcerpts)),
    });
    contextBridge.exposeInMainWorld('folioAPI', {
      platform: 'win32',
      getInitialPath: async () => docPath,
      readFile: async (p) => ({
        ok: true,
        filePath: p,
        dir: path.dirname(p),
        name: path.basename(p),
        content: fs.readFileSync(p, 'utf8'),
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
      onOpenPathFromOS: () => () => {},
      onFileExternalChange: () => () => {},
      onFolderChanged: () => () => {},
      onRequestClose: () => () => {},
      onUpdateProgress: () => () => {},
      onPinStateChanged: () => () => {},
      onJumpToSource: () => () => {},
      confirmClose: () => {},
      setLanguage: () => {},
      setThemeOverlay: () => {},
      watchFile: () => {},
      watchFolder: () => {},
      openExternal: async () => true,
      openLocalPath: async () => true,
      revealInExplorer: async () => true,
      getPathForFile: () => '',
      listCustomThemes: async () => [],
      getAttachmentDir: async () => null,
      pinGetState: async () => ({
        items: [],
        activeId: null,
        bounds: { width: 420, height: 340, expandedHeight: 340, collapsed: false, alwaysOnTop: true, opacity: 1 },
        visible: false,
      }),
      pinAddExcerpt: async (excerpt) => {
        state.pinnedExcerpts.push(excerpt);
        return {
          items: state.pinnedExcerpts.map((item, idx) => ({ id: 'wp7-pin-' + (idx + 1), ...item })),
          activeId: 'wp7-pin-' + state.pinnedExcerpts.length,
          bounds: { width: 420, height: 340, expandedHeight: 340, collapsed: false, alwaysOnTop: true, opacity: 1 },
          visible: true,
        };
      },
      pinSyncAppearance: async () => {},
      exportPdf: async () => ({ canceled: true }),
      exportHtml: async (html) => {
        state.exportedHtml = html;
        return { ok: true, filePath: 'mock.html' };
      },
      exportPng: async () => ({ canceled: true }),
      checkForUpdate: async () => null,
    });
    `,
    'utf8'
  );

  // Use realistic desktop width (1480px) so the comfortable preview column (760px) has >80px
  // room to expand even with both sidebars open, exercising .table-width-btn genuinely.
  const win = new BrowserWindow({
    show: false,
    width: 1480,
    height: 780,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: false,
      partition: `wp7-table-sync-${Date.now()}`,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);

  try {
    // -----------------------------------------------------------------------
    // [WP7 1/2] Table Action Toolbar Non-Overlap (ZH & EN, Compact & H-Scrolled & Expanded)
    // -----------------------------------------------------------------------
    for (const lang of ['zh-CN', 'en']) {
      await win.loadURL(`${url}?lang=${lang}`);
      await until(win, `document.querySelectorAll('.preview-pane .md-body .table-scroll').length === 3`);
      await until(
        win,
        `Boolean(document.querySelectorAll('.preview-pane .md-body .table-scroll')[0]?.querySelector('.table-toolbar .table-width-btn:not([hidden])'))`
      );

      const geom = await evalJS(`(() => {
        const wraps = Array.from(document.querySelectorAll('.preview-pane .md-body .table-scroll'));
        const inspect = (wrap) => {
          const toolbar = wrap.querySelector(':scope > .table-toolbar');
          const pin = toolbar?.querySelector(':scope > .excerpt-pin-btn[data-pin-kind="table"]');
          const widthBtn = toolbar?.querySelector(':scope > .table-width-btn');
          const table = wrap.querySelector('table');
          const wrapRect = wrap.getBoundingClientRect();
          const pinRect = pin?.getBoundingClientRect();
          const widthRect = widthBtn && !widthBtn.hidden ? widthBtn.getBoundingClientRect() : null;
          const tableRect = table?.getBoundingClientRect();
          return {
            hasToolbar: Boolean(toolbar),
            hasHscroll: wrap.classList.contains('has-hscroll'),
            scrollLeft: wrap.scrollLeft,
            scrollWidth: wrap.scrollWidth,
            clientWidth: wrap.clientWidth,
            wrapWidth: Math.round(wrapRect.width),
            widthHidden: Boolean(widthBtn?.hidden),
            pinRect: pinRect ? { left: pinRect.left, right: pinRect.right, top: pinRect.top, bottom: pinRect.bottom, width: pinRect.width } : null,
            widthRect: widthRect ? { left: widthRect.left, right: widthRect.right, top: widthRect.top, bottom: widthRect.bottom, width: widthRect.width } : null,
            tableTop: tableRect ? tableRect.top : null,
            wrapRect: { left: wrapRect.left, right: wrapRect.right },
          };
        };

        // Table 0: compact 3-col without horizontal overflow
        const t0 = inspect(wraps[0]);

        // Table 1: compact 8-col WITH horizontal overflow -> scroll right first and verify sticky non-overlap
        const t1CompactBefore = inspect(wraps[1]);
        wraps[1].scrollLeft = 180;
        const t1Scrolled = inspect(wraps[1]);

        // Now click Expand on Table 1 -> verify width actually expands and buttons still don't overlap
        const t1WidthBtn = wraps[1].querySelector('.table-width-btn');
        if (t1WidthBtn && !t1WidthBtn.hidden) t1WidthBtn.click();
        const t1Expanded = inspect(wraps[1]);

        const t2 = inspect(wraps[2]);
        return { t0, t1CompactBefore, t1Scrolled, t1Expanded, t2 };
      })()`);

      assert.equal(geom.t0.hasHscroll, false, `${lang} Table 0 should test the non-hscroll case`);
      assert.equal(geom.t1Scrolled.hasHscroll, true, `${lang} Table 1 compact must have horizontal overflow`);
      assert.ok(
        geom.t1Scrolled.scrollLeft >= 100,
        `${lang} Table 1 must genuinely scroll horizontally before sticky check, got scrollLeft=${geom.t1Scrolled.scrollLeft}`
      );
      assert.ok(
        geom.t1Expanded.wrapWidth > geom.t1CompactBefore.wrapWidth + 60,
        `${lang} Clicking Expand must widen Table 1 (${geom.t1CompactBefore.wrapWidth} -> ${geom.t1Expanded.wrapWidth})`
      );

      for (const [label, item] of [
        [`${lang} Table 0 (compact 3-col, no hscroll)`, geom.t0],
        [`${lang} Table 1 (8-col compact, h-scrolled)`, geom.t1Scrolled],
        [`${lang} Table 1 (8-col expanded)`, geom.t1Expanded],
      ]) {
        assert.equal(item.hasToolbar, true, `${label} must render .table-toolbar`);
        assert.ok(item.pinRect && item.pinRect.width > 10, `${label} must have visible pin button`);
        assert.ok(item.widthRect && item.widthRect.width > 10, `${label} must have visible width button`);
        assert.ok(
          item.pinRect.right + 4 <= item.widthRect.left,
          `${label} pin & width buttons must never overlap (pin.right=${item.pinRect.right}, width.left=${item.widthRect.left})`
        );
        assert.ok(
          item.pinRect.bottom <= item.tableTop + 1 && item.widthRect.bottom <= item.tableTop + 1,
          `${label} toolbar buttons must sit above table header without covering <th>`
        );
        assert.ok(
          item.pinRect.left >= item.wrapRect.left - 1 && item.widthRect.right <= item.wrapRect.right + 1,
          `${label} sticky toolbar buttons must stay inside visible table wrapper`
        );
      }
      assert.equal(geom.t2.widthHidden, true, `${lang} 2-col table must hide width toggle`);
    }

    // Pinning a table excerpt strips .table-toolbar from the pinned snapshot HTML
    await evalJS(`document.querySelector('.preview-pane .md-body .table-scroll .excerpt-pin-btn[data-pin-kind="table"]')?.click()`);
    await until(win, `window.__WP7__.getPinnedExcerpts().length === 1`);
    const pinnedTableHtml = (await evalJS(`window.__WP7__.getPinnedExcerpts()`))[0].html;
    assert.equal(pinnedTableHtml.includes('table-toolbar'), false, 'Pinned table snapshot must strip .table-toolbar');
    assert.equal(pinnedTableHtml.includes('table-width-btn'), false, 'Pinned table snapshot must strip .table-width-btn');

    // Verify HTML export DOM body strips .table-toolbar cleanly (parsing via DOMParser so inlined CSS does not false-match)
    await evalJS(`document.querySelector('button[data-action="export-menu"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.menu-item[data-export-action="html"]'))`);
    await evalJS(`document.querySelector('.menu-item[data-export-action="html"]')?.click()`);
    await until(win, `Boolean(window.__WP7__.getExportedHtml())`);
    const exportCounts = await evalJS(`(() => {
      const doc = new DOMParser().parseFromString(window.__WP7__.getExportedHtml() || '', 'text/html');
      return {
        toolbars: doc.body.querySelectorAll('.table-toolbar').length,
        widthBtns: doc.body.querySelectorAll('.table-width-btn').length,
        pinBtns: doc.body.querySelectorAll('.excerpt-pin-btn').length,
        tables: doc.body.querySelectorAll('table').length,
      };
    })()`);
    assert.deepEqual(exportCounts, { toolbars: 0, widthBtns: 0, pinBtns: 0, tables: 3 });
    console.log('PASS [WP7 1/2] Table sticky toolbar has zero overlap (ZH/EN, compact/h-scrolled/expanded) & strips cleanly from pins/exports');

    // -----------------------------------------------------------------------
    // [WP7 2/2] Live Preview <-> Read & Split Position Sync (including Read task toggle)
    // -----------------------------------------------------------------------
    // Enter Live Preview via Ctrl+E
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);

    // Verify Live Preview table widgets strip .table-toolbar (zero empty bar height)
    assert.equal(
      await evalJS(`document.querySelectorAll('.live-editor-cm .table-toolbar').length`),
      0,
      'Live Preview table cards must strip .table-toolbar'
    );

    // Move Live Preview cursor directly onto TARGET_ANCHOR_ALPHA (deep in doc) and scroll it into view
    await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      if (!cmView) throw new Error('Missing CM6 view');
      const text = cmView.state.doc.toString();
      const idx = text.indexOf('TARGET_ANCHOR_ALPHA');
      if (idx === -1) throw new Error('Missing TARGET_ANCHOR_ALPHA');
      const targetPos = idx + 8;
      cmView.dispatch({ selection: { anchor: targetPos }, scrollIntoView: true });
      cmView.focus();
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    const liveCursorInfo = await evalJS(`(() => {
      const scroller = document.querySelector('.live-preview-scroll');
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      if (!cmView || !scroller) throw new Error('Missing CM6 view or scroller');
      const targetPos = cmView.state.selection.main.head;
      const coords = cmView.coordsAtPos(targetPos);
      if (coords) {
        const sRect = scroller.getBoundingClientRect();
        scroller.scrollTop += (coords.top - sRect.top) - 220;
      }
      const afterCoords = cmView.coordsAtPos(targetPos);
      const sRectAfter = scroller.getBoundingClientRect();
      return {
        line: cmView.state.doc.lineAt(targetPos).number - 1,
        pos: targetPos,
        relY: afterCoords ? Math.round(afterCoords.top - sRectAfter.top) : null,
        scrollTop: scroller.scrollTop,
      };
    })()`);
    assert.ok(liveCursorInfo.line > 50, `Expected deep cursor line, got ${liveCursorInfo.line}`);
    assert.notEqual(liveCursorInfo.relY, null, 'Cursor must be visible with non-null coordsAtPos before switching');

    // Switch Live Preview -> Read via Ctrl+E
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.preview-pane .md-body'))`);
    await new Promise((r) => setTimeout(r, 120));

    const readAfterCtrlE = await evalJS(`(() => {
      const container = document.querySelector('.preview-pane');
      const targetEl = Array.from(document.querySelectorAll('.preview-pane .md-body p')).find((el) =>
        el.textContent.includes('TARGET_ANCHOR_ALPHA')
      );
      if (!container || !targetEl) return null;
      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      return {
        scrollTop: container.scrollTop,
        relY: Math.round(tRect.top - cRect.top),
        inView: tRect.top >= cRect.top && tRect.bottom <= cRect.bottom,
        highlightCount: document.querySelectorAll('.excerpt-jump-highlight').length,
      };
    })()`);
    assert.ok(readAfterCtrlE && readAfterCtrlE.scrollTop > 400, `Read mode must scroll to cursor position, got: ${JSON.stringify(readAfterCtrlE)}`);
    assert.equal(readAfterCtrlE.inView, true, `TARGET_ANCHOR_ALPHA must be visible in Read viewport, got: ${JSON.stringify(readAfterCtrlE)}`);
    assert.equal(readAfterCtrlE.highlightCount, 0, 'Mode-switch sync must NOT flash PinBoard highlight pulse');
    assert.ok(
      Math.abs(readAfterCtrlE.relY - liveCursorInfo.relY) <= 45,
      `Read target should stay near Live Preview visual offset (live=${liveCursorInfo.relY}, read=${readAfterCtrlE.relY})`
    );

    // Quick round-trip Read -> Live Preview WITHOUT scrolling Read preserves exact cached cursor offset
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    const roundTripPos = await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      return cmView?.state.selection.main.head;
    })()`);
    assert.equal(
      roundTripPos,
      liveCursorInfo.pos,
      'Toggling Live -> Read -> Live without scrolling Read must preserve exact cursor offset'
    );

    // Live -> Split sync (Ctrl+Shift+E) keeps both Preview AND Source aligned to cursor position
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.editor-textarea') && document.querySelector('.preview-pane .md-body'))`);
    await new Promise((r) => setTimeout(r, 120));
    const splitSyncState = await evalJS(`(() => {
      const container = document.querySelector('.preview-pane');
      const targetEl = Array.from(document.querySelectorAll('.preview-pane .md-body p')).find((el) =>
        el.textContent.includes('TARGET_ANCHOR_ALPHA')
      );
      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const ta = document.querySelector('.editor-textarea');
      return {
        previewInView: tRect.top >= cRect.top && tRect.bottom <= cRect.bottom,
        sourceScrollTop: ta.scrollTop,
      };
    })()`);
    assert.equal(splitSyncState.previewInView, true, `Live -> Split must keep preview on cursor target: ${JSON.stringify(splitSyncState)}`);
    assert.ok(splitSyncState.sourceScrollTop > 200, `Live -> Split must scroll source editor down to cursor line: ${JSON.stringify(splitSyncState)}`);

    // Return from Split -> Live Preview
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);

    // Move Live Preview cursor to checklist item 20, switch to Read, toggle its checkbox (modifying doc content!),
    // then return to Live Preview -> must stay near Section 8 instead of snapping back to line 0!
    await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const idx = cmView.state.doc.toString().indexOf('marker-item-20');
      cmView.dispatch({ selection: { anchor: idx }, scrollIntoView: true });
    })()`);
    await new Promise((r) => setTimeout(r, 80));
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.preview-pane .md-body input.task-list-item-checkbox'))`);
    await new Promise((r) => setTimeout(r, 120));
    await evalJS(`(() => {
      const items = Array.from(document.querySelectorAll('.preview-pane .md-body li.task-list-item'));
      const item20 = items.find((li) => li.textContent.includes('marker-item-20'));
      const cb = item20?.querySelector('input.task-list-item-checkbox');
      if (!cb) throw new Error('Missing checkbox for marker-item-20');
      cb.click();
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    const liveAfterTaskToggle = await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      return cmView.state.doc.lineAt(cmView.state.selection.main.head).number - 1;
    })()`);
    assert.ok(
      liveAfterTaskToggle >= 55,
      `Returning to Live Preview after toggling a Read checkbox must stay near Section 8 instead of snapping to line 0, got line ${liveAfterTaskToggle}`
    );

    // Move Live Preview cursor to bottom TARGET_ANCHOR_OMEGA and switch via TitleBar Read button click
    await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const idx = cmView.state.doc.toString().indexOf('TARGET_ANCHOR_OMEGA');
      cmView.dispatch({ selection: { anchor: idx }, scrollIntoView: true });
    })()`);
    await new Promise((r) => setTimeout(r, 80));
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane .md-body'))`);
    await new Promise((r) => setTimeout(r, 120));
    const readAtOmega = await evalJS(`(() => {
      const container = document.querySelector('.preview-pane');
      const targetEl = Array.from(document.querySelectorAll('.preview-pane .md-body p')).find((el) =>
        el.textContent.includes('TARGET_ANCHOR_OMEGA')
      );
      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      return { inView: tRect.top >= cRect.top && tRect.bottom <= cRect.bottom, scrollTop: container.scrollTop };
    })()`);
    assert.equal(readAtOmega.inView, true, `TitleBar Read click must also sync to bottom cursor, got: ${JSON.stringify(readAtOmega)}`);

    // Manually scroll Read mode back up to Section 3 and switch to Live Preview -> Live Preview follows Read!
    const scrollToSec3Info = await evalJS(`(() => {
      const container = document.querySelector('.preview-pane');
      const h2 = Array.from(document.querySelectorAll('.preview-pane .md-body h2')).find((el) =>
        el.textContent.includes('Section 3:')
      );
      const before = container.scrollTop;
      const cRect = container.getBoundingClientRect();
      const hRect = h2.getBoundingClientRect();
      const targetTop = Math.max(0, container.scrollTop + (hRect.top - cRect.top) - 10);
      container.scrollTo({ top: targetTop, behavior: 'instant' });
      return {
        before,
        after: container.scrollTop,
        h2Line: h2?.getAttribute('data-source-line'),
        h2RelTopAfter: Math.round(h2.getBoundingClientRect().top - cRect.top),
      };
    })()`);
    assert.ok(
      scrollToSec3Info.after < scrollToSec3Info.before - 500,
      `Read pane must actually scroll up to Section 3 before testing Read->Live sync: ${JSON.stringify(scrollToSec3Info)}`
    );
    await new Promise((r) => setTimeout(r, 80));
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    const liveAfterReadScroll = await evalJS(`(() => {
      const cmContent = document.querySelector('.live-editor-cm .cm-content');
      const cmView = cmContent?.cmTile?.root?.view || cmContent?.cmView?.view;
      const head = cmView.state.selection.main.head;
      const lineText = cmView.state.doc.lineAt(head).text;
      const lineNo = cmView.state.doc.lineAt(head).number - 1;
      return { lineNo, lineText };
    })()`);
    assert.ok(
      liveAfterReadScroll.lineNo >= 20 && liveAfterReadScroll.lineNo <= 50,
      `Switching Read -> Live after scrolling Read to Section 3 must jump Live Preview to Section 3, got: ${JSON.stringify({ liveAfterReadScroll, scrollToSec3Info })}`
    );
    console.log('PASS [WP7 2/2] Live Preview <-> Read/Split cursor & scroll sync (Ctrl+E, TitleBar, task toggle & reverse Read->Live) verified');
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup error
    }
  }
};
