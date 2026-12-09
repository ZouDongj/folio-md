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

module.exports = async function testWp4LivePreview({ url, tmpDir }) {
  const preloadPath = path.join(tmpDir, 'wp4-mock-preload.cjs');
  const docPath = path.join(tmpDir, 'wp4-live-preview.md');
  const iconBytes = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'));
  const iconDataUri = `data:image/png;base64,${iconBytes.toString('base64')}`;

  const docContent = [
    '---',
    'title: Live Spec',
    'author: Folio',
    '---',
    '',
    '# Obsidian Live Preview',
    '',
    'Intro with **bold**, *italic*, inline math $E = mc^2$, and `code`.',
    '',
    '- [ ] Unchecked live task',
    '',
    '> [!NOTE]',
    '> Callout body alpha-needle',
    '',
    '| Feature | Engine |',
    '| :--- | :--- |',
    '| Live Preview | CodeMirror 6 |',
    '',
    '$$',
    'a^2 + b^2 = c^2',
    '$$',
    '',
    '```ts',
    'const answer = 42;',
    '```',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[Source] --> B[Preview]',
    '```',
    '',
    `![Live Diagram](${iconDataUri})`,
    '',
    '---',
    '',
    '## Bottom Section',
    '',
    'Tail paragraph.',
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
  savedWrites: [],
};

contextBridge.exposeInMainWorld('__WP4__', {
  getSavedWrites: () => state.savedWrites.slice(),
});

contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => state.docPath,
  readFile: async (p) => ({
    ok: true,
    filePath: p,
    dir: state.docDir,
    name: 'wp4-live-preview.md',
    content: state.docContent,
    mtimeMs: 1000,
    encoding: 'utf-8',
    lineEnding: '\\n',
    hasBom: false,
  }),
  writeFile: async (p, content) => {
    state.docContent = content;
    state.savedWrites.push({ filePath: p, content });
    return { ok: true, mtimeMs: 2000 + state.savedWrites.length };
  },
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
    height: 860,
    show: false,
    webPreferences: {
      partition: `wp4-live-preview-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[WP4 RENDERER ERROR]', details.message);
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
    await until(
      win,
      `Boolean(document.querySelector('.md-body')?.textContent?.includes('Obsidian Live Preview'))`
    );

    // -------------------------------------------------------------------------
    // WP4-1: Enter Live Preview via Ctrl+E -> verify all rendered blocks, click unfold/refold, & checkbox toggle
    // -------------------------------------------------------------------------
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    // Wait for Mermaid SVG widget to finish rendering
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-mermaid svg'))`, 12000);

    // Click the heading line with real coordinates so cursor leaves frontmatter (line 1) and frontmatter collapses to a card
    await evalJS(`(() => {
      const h1 = document.querySelector('.cm-lp-h1');
      if (!h1) return;
      const r = h1.getBoundingClientRect();
      const opts = { button: 0, clientX: r.left + 12, clientY: r.top + r.height / 2, bubbles: true, cancelable: true };
      h1.dispatchEvent(new MouseEvent('mousedown', opts));
      h1.dispatchEvent(new MouseEvent('mouseup', opts));
    })()`);
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-frontmatter .cm-lp-frontmatter-card'))`);

    const renderedWidgets = await evalJS(`({
      hasFrontmatter: Boolean(document.querySelector('.cm-lp-kind-frontmatter .cm-lp-frontmatter-card')),
      hasCallout: Boolean(document.querySelector('.cm-lp-kind-callout .folio-alert-note')),
      hasTable: Boolean(document.querySelector('.cm-lp-kind-table table')),
      hasMathBlock: Boolean(document.querySelector('.cm-lp-kind-mathblock .katex-display')),
      hasCodeBlock: Boolean(document.querySelector('.cm-lp-kind-codeblock pre code')),
      hasMermaidSvg: Boolean(document.querySelector('.cm-lp-kind-mermaid svg')),
      hasBlockImg: Boolean(document.querySelector('.cm-lp-kind-image img.cm-lp-block-img')),
      hasHr: Boolean(document.querySelector('.cm-lp-kind-hr hr')),
      hasTaskBox: Boolean(document.querySelector('.cm-lp-task-checkbox')),
      hasInlineMath: Boolean(document.querySelector('.cm-lp-inline-math .katex')),
      // Cursor is on heading line so active line reveals raw '#' syntax
      headingHasSyntax: Boolean(document.querySelector('.cm-lp-h1 .cm-lp-syntax')),
    })`);
    assert.equal(renderedWidgets.hasFrontmatter, true, 'Inactive YAML frontmatter must render as compact card');
    assert.equal(renderedWidgets.hasCallout, true, 'Inactive Callout must render as .folio-alert-note');
    assert.equal(renderedWidgets.hasTable, true, 'Inactive Table must render as HTML <table>');
    assert.equal(renderedWidgets.hasMathBlock, true, 'Inactive $$ block must render KaTeX display math');
    assert.equal(renderedWidgets.hasCodeBlock, true, 'Inactive code fence must render highlighted code block');
    assert.equal(renderedWidgets.hasMermaidSvg, true, 'Inactive Mermaid block must render live SVG diagram');
    assert.equal(renderedWidgets.hasBlockImg, true, 'Inactive standalone image must render <img> widget');
    assert.equal(renderedWidgets.hasHr, true, 'Inactive --- must render <hr> widget');
    assert.equal(renderedWidgets.hasTaskBox, true, 'Inactive task item must render interactive checkbox');
    assert.equal(renderedWidgets.hasInlineMath, true, 'Inactive inline $...$ must render KaTeX');
    assert.equal(renderedWidgets.headingHasSyntax, true, 'Active heading line at cursor must reveal # syntax marker');

    // Verify rendered preview widgets reset CM6 .cm-lineWrapping white-space so code cards stay compact
    const codeCardGeometry = await evalJS(`(() => {
      const widget = document.querySelector('.cm-lp-kind-codeblock');
      const header = widget?.querySelector('.code-block-header');
      const pre = widget?.querySelector('pre');
      return {
        widgetWhiteSpace: widget ? getComputedStyle(widget).whiteSpace : '',
        preWhiteSpace: pre ? getComputedStyle(pre).whiteSpace : '',
        headerHeight: header ? Math.round(header.getBoundingClientRect().height) : 999,
        cardHeight: widget ? Math.round(widget.getBoundingClientRect().height) : 999,
        hasInlineEditChip: Boolean(header?.querySelector('[data-lp-edit-source="true"]')),
      };
    })()`);
    assert.equal(codeCardGeometry.widgetWhiteSpace, 'normal', 'Block widget must reset CM6 white-space: break-spaces');
    assert.equal(codeCardGeometry.preWhiteSpace, 'pre', 'Rendered code <pre> must preserve white-space: pre');
    assert.ok(codeCardGeometry.headerHeight <= 44, `Code block header must stay compact (got ${codeCardGeometry.headerHeight}px)`);
    assert.ok(codeCardGeometry.cardHeight <= 120, `1-line code block card must stay compact without phantom newlines (got ${codeCardGeometry.cardHeight}px)`);
    assert.equal(codeCardGeometry.hasInlineEditChip, true, 'Code block </> edit button must sit cleanly inside .code-block-header');

    // Click CodeBlock Copy button -> must NOT unfold the code block and must copy raw code
    const copiedCode = await evalJS(`(async () => {
      let written = '';
      const origClip = navigator.clipboard;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => { written = text; } },
      });
      try {
        const btn = document.querySelector('.cm-lp-kind-codeblock .code-copy-btn');
        btn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
        btn.click();
        await new Promise((r) => setTimeout(r, 30));
        return {
          written,
          stillFolded: Boolean(document.querySelector('.cm-lp-kind-codeblock pre code')),
          hasCopiedClass: btn.classList.contains('copied'),
        };
      } finally {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClip });
      }
    })()`);
    assert.equal(copiedCode.stillFolded, true, 'Clicking CodeBlock Copy button must NOT unfold the code fence');
    assert.equal(copiedCode.written.trim(), 'const answer = 42;', 'CodeBlock Copy button must copy raw fenced code');
    assert.equal(copiedCode.hasCopiedClass, true, 'CodeBlock Copy button must show copied visual feedback');

    // Click bottom of rendered Table -> unfolds raw Markdown pipe table & places caret below header row; Callout stays rendered
    await evalJS(`(() => {
      const tbl = document.querySelector('.cm-lp-kind-table');
      const r = tbl.getBoundingClientRect();
      tbl.dispatchEvent(new MouseEvent('mousedown', {
        button: 0,
        clientX: r.left + 12,
        clientY: r.bottom - 2,
        bubbles: true,
        cancelable: true,
      }));
    })()`);
    await until(win, `!document.querySelector('.cm-lp-kind-table')`);
    const afterTableClick = await evalJS(`(() => {
      const activeLines = Array.from(document.querySelectorAll('.cm-lp-active-block-line'));
      const selNode = window.getSelection()?.anchorNode;
      const selLine = selNode?.nodeType === 1 ? selNode.closest?.('.cm-line') : selNode?.parentElement?.closest?.('.cm-line');
      return {
        hasActiveBlockLines: activeLines.length >= 3,
        hasRawPipes: (document.querySelector('.cm-content')?.textContent || '').includes('| Feature | Engine |'),
        calloutStillRendered: Boolean(document.querySelector('.cm-lp-kind-callout .folio-alert-note')),
        clickedLineIdx: activeLines.indexOf(selLine),
      };
    })()`);
    assert.equal(afterTableClick.hasActiveBlockLines, true, 'Clicked Table must unfold into active source block lines');
    assert.equal(afterTableClick.hasRawPipes, true, 'Unfolded Table must expose raw Markdown pipe rows');
    assert.equal(afterTableClick.calloutStillRendered, true, 'Other blocks must remain rendered while Table is unfolded');
    assert.ok(afterTableClick.clickedLineIdx >= 1, `Clicking bottom of multi-line table must place cursor past line 1 (got idx=${afterTableClick.clickedLineIdx})`);

    // Now click rendered Callout -> Table IMMEDIATELY refolds to <table> while Callout unfolds to > [!NOTE]!
    await evalJS(`(() => {
      const callout = document.querySelector('.cm-lp-kind-callout');
      callout.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-table table')) && !document.querySelector('.cm-lp-kind-callout')`);
    const unfoldedCalloutText = await evalJS(`document.querySelector('.cm-content')?.textContent || ''`);
    assert.ok(unfoldedCalloutText.includes('> [!NOTE]'), 'Clicked Callout must unfold raw > [!NOTE] syntax');

    // Click interactive task checkbox -> toggles [ ] to [x] directly in the live document and Ctrl+S persists cleanly
    await evalJS(`(() => {
      const cb = document.querySelector('.cm-lp-task-checkbox');
      cb.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `document.querySelector('.cm-lp-task-checkbox')?.checked === true && document.title.startsWith('● ')`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.title.startsWith('● ') && window.__WP4__.getSavedWrites().length >= 1`);
    const savedWrites = await evalJS(`window.__WP4__.getSavedWrites()`);
    assert.ok(
      savedWrites[savedWrites.length - 1].content.includes('- [x] Unchecked live task'),
      'Ctrl+S in Live Preview must persist task toggle changes cleanly'
    );

    // ArrowDown from blank line directly above collapsed Callout unfolds it (instead of skipping over the block widget)
    // Use real Chromium input event on the task line so browser focus & selection move cleanly out of the unfolded Callout.
    const taskCoords = await evalJS(`(() => {
      const lines = Array.from(document.querySelectorAll('.cm-line'));
      const taskLine = lines.find((el) => (el.textContent || '').includes('Unchecked live task'));
      if (!taskLine) return null;
      taskLine.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = taskLine.getBoundingClientRect();
      return { x: Math.round(r.left + 64), y: Math.round(r.top + r.height / 2) };
    })()`);
    assert.ok(taskCoords, 'Task line must exist in Live Preview');
    win.webContents.sendInputEvent({ type: 'mouseDown', x: taskCoords.x, y: taskCoords.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: taskCoords.x, y: taskCoords.y, button: 'left', clickCount: 1 });
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-callout .folio-alert-note'))`);
    // Press ArrowDown twice: task line -> blank line -> step into collapsed Callout (must unfold, NOT skip!)
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
    await sleep(40);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
    await until(win, `!document.querySelector('.cm-lp-kind-callout')`);
    console.log('PASS [WP4 1/4] Obsidian Live Preview block widgets, click/arrow unfold, & Ctrl+S save verified');

    // -------------------------------------------------------------------------
    // WP4-2: Single-click Image & Mermaid -> MediaLightbox; hover </> chip unfolds source
    // -------------------------------------------------------------------------
    // Move cursor to heading line so all blocks below are rendered
    await evalJS(`(() => {
      const h1 = document.querySelector('.cm-lp-h1');
      if (!h1) return;
      const r = h1.getBoundingClientRect();
      const opts = { button: 0, clientX: r.left + 12, clientY: r.top + r.height / 2, bubbles: true, cancelable: true };
      h1.dispatchEvent(new MouseEvent('mousedown', opts));
      h1.dispatchEvent(new MouseEvent('mouseup', opts));
    })()`);
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-image img.cm-lp-block-img') && document.querySelector('.cm-lp-kind-mermaid svg'))`);

    // Single-click standalone image -> opens MediaLightbox!
    await evalJS(`(() => {
      const img = document.querySelector('.cm-lp-kind-image img.cm-lp-block-img');
      img.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.lightbox-backdrop[data-lightbox-kind="image"]'))`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.lightbox-modal')`);

    // Click Image </> edit chip -> unfolds raw ![Live Diagram](...) source!
    await evalJS(`(() => {
      const btn = document.querySelector('.cm-lp-kind-image [data-lp-edit-source="true"]');
      btn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `!document.querySelector('.cm-lp-kind-image')`);
    assert.ok(
      (await evalJS(`document.querySelector('.cm-content')?.textContent || ''`)).includes('![Live Diagram]('),
      'Clicking Image </> chip must unfold raw Markdown image syntax'
    );

    // Single-click Mermaid diagram -> opens MediaLightbox!
    await evalJS(`(() => {
      const canvas = document.querySelector('.cm-lp-kind-mermaid .cm-lp-mermaid-canvas');
      canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.lightbox-backdrop[data-lightbox-kind="svg"]'))`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.lightbox-modal')`);

    // Click Mermaid </> edit chip -> unfolds raw ```mermaid fence!
    await evalJS(`(() => {
      const btn = document.querySelector('.cm-lp-kind-mermaid [data-lp-edit-source="true"]');
      btn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `!document.querySelector('.cm-lp-kind-mermaid')`);
    assert.ok(
      (await evalJS(`document.querySelector('.cm-content')?.textContent || ''`)).includes('```mermaid'),
      'Clicking Mermaid </> chip must unfold raw ```mermaid source'
    );
    console.log('PASS [WP4 2/4] Live Preview Image & Mermaid single-click Lightbox + </> unfold verified');

    // -------------------------------------------------------------------------
    // WP4-3: WP3 quick-insert shortcuts + FindBar auto-unfold inside Live Preview
    // -------------------------------------------------------------------------
    // Search for "alpha-needle" inside the currently collapsed Callout -> FindBar must auto-unfold Callout & highlight!
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'alpha-needle');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .folio-find-hit.current'))`);
    const findUnfoldCheck = await evalJS(`({
      hitText: document.querySelector('.live-editor-cm .folio-find-hit.current')?.textContent || '',
      calloutUnfolded: !document.querySelector('.cm-lp-kind-callout'),
    })`);
    assert.equal(findUnfoldCheck.hitText.toLowerCase(), 'alpha-needle', 'FindBar must highlight match inside Live Preview');
    assert.equal(findUnfoldCheck.calloutUnfolded, true, 'Active FindBar match inside a Callout must auto-unfold it');

    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.find-bar')`);

    // Create a clean blank tab (already in Live Preview!) and press Ctrl+Shift+A (WP3 Insert Callout)
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `document.title.includes('Untitled') && (document.querySelector('.live-editor-cm .cm-content')?.textContent || '').includes('Untitled')`);
    await evalJS(`(() => {
      const cm = document.querySelector('.live-editor-cm .cm-content');
      cm.focus();
      cm.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `(document.querySelector('.live-editor-cm .cm-content')?.textContent || '').includes('> [!NOTE]')`);
    const liveCalloutRaw = await evalJS(`document.querySelector('.live-editor-cm .cm-content')?.textContent || ''`);
    assert.ok(
      liveCalloutRaw.includes('> [!NOTE]'),
      `Ctrl+Shift+A inside Live Preview must insert GitHub Callout (got=${JSON.stringify(liveCalloutRaw)})`
    );

    // Move cursor to heading line (# Untitled) -> newly inserted Callout immediately renders as .folio-alert-note!
    await evalJS(`(() => {
      const h1 = document.querySelector('.live-editor-cm .cm-lp-h1');
      if (!h1) return;
      const r = h1.getBoundingClientRect();
      const opts = { button: 0, clientX: r.left + 12, clientY: r.top + r.height / 2, bubbles: true, cancelable: true };
      h1.dispatchEvent(new MouseEvent('mousedown', opts));
      h1.dispatchEvent(new MouseEvent('mouseup', opts));
    })()`);
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-callout .folio-alert-note'))`);

    // Single-step Ctrl+Z undo removes the inserted Callout cleanly
    await evalJS(`(() => {
      const cm = document.querySelector('.live-editor-cm .cm-content');
      cm.focus();
      cm.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `!document.querySelector('.cm-lp-kind-callout') && !(document.querySelector('.live-editor-cm .cm-content')?.textContent || '').includes('[!NOTE]')`);

    // Redo (Ctrl+Y) brings the Callout right back so WP4-4 verifies lossless mode switch with it!
    await evalJS(`(() => {
      const cm = document.querySelector('.live-editor-cm .cm-content');
      cm.focus();
      cm.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `(document.querySelector('.live-editor-cm .cm-content')?.textContent || '').includes('[!NOTE]') || Boolean(document.querySelector('.cm-lp-kind-callout'))`);
    console.log('PASS [WP4 3/4] WP3 quick-insert shortcuts, single-step undo/redo, & FindBar auto-unfold verified');

    // -------------------------------------------------------------------------
    // WP4-4: 3-way editor mode switching (Live / Rich / Source), live remount caching, & Settings General controls
    // -------------------------------------------------------------------------
    await evalJS(`document.querySelector('[data-editor-mode="source"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const sourcePreserved = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(sourcePreserved.includes('> [!NOTE]'), 'Switching Live -> Source must preserve lossless Markdown');

    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);

    await evalJS(`document.querySelector('[data-editor-mode="live"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm'))`);

    // Verify cached state after unmount/remount still has live React callbacks (Ctrl+Shift+H divider updates App state)
    await evalJS(`(() => {
      const cm = document.querySelector('.live-editor-cm .cm-content');
      cm.focus();
      cm.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.cm-lp-kind-hr')) || (document.querySelector('.live-editor-cm .cm-content')?.textContent || '').includes('---')`);
    await evalJS(`document.querySelector('[data-editor-mode="source"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const afterRemountEdit = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(afterRemountEdit.includes('---'), 'Editing in remounted Live Preview cached state must still propagate to App state');
    await evalJS(`document.querySelector('[data-editor-mode="live"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm'))`);

    // Switch back to Tab 1 (wp4-live-preview.md) and verify Typography, Reading Width, Dark Mermaid, Outline jump, and focused Ctrl+E
    await evalJS(`document.querySelectorAll('.doc-tab')[0]?.click()`);
    await until(win, `document.title.includes('wp4-live-preview') && Boolean(document.querySelector('.live-editor-cm .cm-lp-h1'))`);

    // Typography tokens (editorial = sans body + serif heading) & Reading Width tokens (narrow 640px vs wide 980px)
    const typoAndWidth = await evalJS(`(() => {
      const editor = document.querySelector('.live-editor-cm .cm-editor');
      const h1 = document.querySelector('.live-editor-cm .cm-lp-h1');
      const container = document.querySelector('.live-preview-container');
      const editorFont = editor ? getComputedStyle(editor).fontFamily : '';
      const headingFont = h1 ? getComputedStyle(h1).fontFamily : '';
      const maxWidth = container ? getComputedStyle(container).maxWidth : '';
      return { editorFont, headingFont, maxWidth };
    })()`);
    assert.ok(/figtree/i.test(typoAndWidth.editorFont), `Editorial Live Preview prose must use Figtree sans (got ${typoAndWidth.editorFont})`);
    assert.ok(/source serif/i.test(typoAndWidth.headingFont), `Editorial Live Preview headings must use Source Serif (got ${typoAndWidth.headingFont})`);
    assert.equal(typoAndWidth.maxWidth, '760px', 'Comfortable Live Preview width must resolve --reading-width to 760px');

    // Open Settings -> General exposes all 3 editor modes; switch width to Wide (980px) & theme to claude-dark
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]')?.click()`);
    const settingsModes = await evalJS(`Array.from(document.querySelectorAll('.settings-popover [data-editor-mode]')).map((el) => el.getAttribute('data-editor-mode'))`);
    assert.deepEqual(settingsModes, ['live', 'wysiwyg', 'source'], 'General settings must expose live, wysiwyg, and source modes');

    await evalJS(`document.querySelector('[data-settings-tab="typography"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.settings-popover .choice-btn'))`);
    await evalJS(`(() => {
      const buttons = Array.from(document.querySelectorAll('.settings-popover .choice-btn'));
      buttons.find((b) => b.textContent?.trim() === 'Wide')?.click();
    })()`);
    await until(win, `getComputedStyle(document.querySelector('.live-preview-container')).maxWidth === '980px'`);

    // Switch theme to claude-dark -> Mermaid SVG in Live Preview re-renders with dark colors (#eae7df)
    await evalJS(`document.querySelector('[data-settings-tab="appearance"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.settings-popover [data-theme-id="claude-dark"]'))`);
    await evalJS(`document.querySelector('.settings-popover [data-theme-id="claude-dark"]')?.click()`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.settings-popover')`);
    // Ensure cursor is at h1 so Mermaid block is folded & rendered in dark theme
    const h1BeforeDark = await evalJS(`(() => {
      const h1 = document.querySelector('.live-editor-cm .cm-lp-h1');
      if (!h1) return null;
      h1.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = h1.getBoundingClientRect();
      return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) };
    })()`);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: h1BeforeDark.x, y: h1BeforeDark.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: h1BeforeDark.x, y: h1BeforeDark.y, button: 'left', clickCount: 1 });
    await until(
      win,
      `(() => {
        const svg = document.querySelector('.cm-lp-kind-mermaid svg');
        return Boolean(svg && /eae7df/i.test(svg.outerHTML));
      })()`,
      12000
    );

    // Outline jump keeps Live Preview active (no switch to Split) and does NOT replay after Read <-> Live remount
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', code: 'Backslash', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.sidebar'))`);
    await evalJS(`Array.from(document.querySelectorAll('.sidebar-nav-tab')).find((b) => /Outline/i.test(b.textContent || ''))?.click()`);
    await until(win, `Array.from(document.querySelectorAll('.toc-item')).some((el) => /Bottom Section/i.test(el.textContent || ''))`);
    await evalJS(`Array.from(document.querySelectorAll('.toc-item')).find((el) => /Bottom Section/i.test(el.textContent || ''))?.click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-lp-h2 .cm-lp-syntax'))`);
    assert.equal(await evalJS(`Boolean(document.querySelector('.live-editor-cm')) && !document.querySelector('.preview-pane')`), true, 'Outline jump in Live Preview must stay in Live Preview');

    // Move cursor back to H1 via real click (after CM6 finishes its Outline scrollIntoView rAF),
    // then Ctrl+E from focused CM6 -> Read -> Ctrl+E -> Live Preview: cursor stays at H1 (no stale scroll replay!)
    const h1ReturnCoords = await evalJS(`(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const scroller = document.querySelector('.live-preview-scroll');
      if (scroller) scroller.scrollTop = 0;
      const h1 = document.querySelector('.live-editor-cm .cm-lp-h1');
      if (!h1) return null;
      const r = h1.getBoundingClientRect();
      return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) };
    })()`);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: h1ReturnCoords.x, y: h1ReturnCoords.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: h1ReturnCoords.x, y: h1ReturnCoords.y, button: 'left', clickCount: 1 });
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-lp-h1 .cm-lp-syntax'))`);

    await evalJS(`(() => {
      const cm = document.querySelector('.live-editor-cm .cm-content');
      cm.focus();
      cm.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.preview-pane')) && !document.querySelector('.live-editor-cm')`);

    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    const remountCursorCheck = await evalJS(`({
      h1Active: Boolean(document.querySelector('.live-editor-cm .cm-lp-h1 .cm-lp-syntax')),
      h2Active: Boolean(document.querySelector('.live-editor-cm .cm-lp-h2 .cm-lp-syntax')),
    })`);
    assert.equal(remountCursorCheck.h1Active, true, 'Remounting Live Preview must preserve cached cursor on H1');
    assert.equal(remountCursorCheck.h2Active, false, 'Stale Outline scrollToLineRequest must NOT replay on Live Preview remount');
    console.log('PASS [WP4 4/4] 3-way mode switch, Typography/Width/Dark Mermaid, Outline non-replay, & focused Ctrl+E verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
};
