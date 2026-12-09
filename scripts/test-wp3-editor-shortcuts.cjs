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

module.exports = async function testWp3EditorShortcuts({ url, tmpDir }) {
  const preloadPath = path.join(tmpDir, 'wp3-mock-preload.cjs');
  const docPath = path.join(tmpDir, 'wp3-editor-shortcuts.md');
  const initialContent = '# Quick Insert Test\n\nPlain line\n';
  fs.writeFileSync(docPath, initialContent, 'utf8');

  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge } = require('electron');

const state = {
  docPath: ${JSON.stringify(docPath)},
  docDir: ${JSON.stringify(tmpDir)},
  docContent: ${JSON.stringify(initialContent)},
};

contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => state.docPath,
  readFile: async (p) => ({
    ok: true,
    filePath: p,
    dir: state.docDir,
    name: 'wp3-editor-shortcuts.md',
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
      partition: `wp3-editor-shortcuts-${Date.now()}`,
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
        viewMode: 'split',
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
      `Boolean(document.querySelector('.editor-textarea') && document.querySelector('.md-body')?.textContent?.includes('Plain line'))`
    );

    // -------------------------------------------------------------------------
    // WP3-1: Source mode quick-insert shortcuts + toggle + single-step undo + live Preview
    // -------------------------------------------------------------------------
    const pressInTextarea = async (opts) => {
      await evalJS(`(() => {
        const ta = document.querySelector('.editor-textarea');
        ta.focus();
        ta.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({
          bubbles: true,
          cancelable: true,
          ...opts,
        })}));
      })()`);
      await sleep(70);
    };

    // Place caret on "Plain line" and toggle task list on -> off -> back on
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const idx = ta.value.indexOf('Plain line');
      ta.focus();
      ta.setSelectionRange(idx, idx);
    })()`);
    await pressInTextarea({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    let sourceVal = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(sourceVal.includes('- [ ] Plain line'), `Expected task list prefix, got: ${sourceVal}`);

    // Pressing again toggles task prefix off
    await pressInTextarea({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    sourceVal = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(!sourceVal.includes('- [ ] Plain line'), `Second Ctrl+Shift+9 must toggle task off, got: ${sourceVal}`);

    // Re-apply task list, then insert Callout, Code Block, Bullet, Ordered, Blockquote, Table, Divider at end
    await pressInTextarea({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    })()`);
    await pressInTextarea({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.setSelectionRange(ta.value.length, ta.value.length);
    })()`);
    await pressInTextarea({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.setSelectionRange(ta.value.length, ta.value.length);
    })()`);
    await pressInTextarea({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true });
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.setSelectionRange(ta.value.length, ta.value.length);
    })()`);
    await pressInTextarea({ key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true });

    // Also verify Ctrl+Z undoes the last divider insert cleanly in one step
    await pressInTextarea({ key: 'z', code: 'KeyZ', ctrlKey: true });
    sourceVal = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(!sourceVal.endsWith('---\n'), 'Ctrl+Z should undo the divider insert in one step');

    // Re-insert divider + bullet + ordered + blockquote lines
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.setSelectionRange(ta.value.length, ta.value.length);
    })()`);
    await pressInTextarea({ key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true });
    await pressInTextarea({ key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true });
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const v = ta.value;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, v + 'Bullet item\\nOrdered item\\nQuoted line');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const idx = ta.value.indexOf('Ordered item');
      ta.focus();
      ta.setSelectionRange(idx, idx);
    })()`);
    await pressInTextarea({ key: '&', code: 'Digit7', ctrlKey: true, shiftKey: true });
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const idx = ta.value.indexOf('Quoted line');
      ta.focus();
      ta.setSelectionRange(idx, idx);
    })()`);
    await pressInTextarea({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });

    await until(win, `Boolean(document.querySelector('.md-body .folio-alert-note'))`);
    const sourceAndPreview = await evalJS(`({
      src: document.querySelector('.editor-textarea')?.value || '',
      hasCheckbox: Boolean(document.querySelector('.md-body input[type="checkbox"]')),
      hasCallout: Boolean(document.querySelector('.md-body .folio-alert-note')),
      hasPreCode: Boolean(document.querySelector('.md-body pre code')),
      hasTable: Boolean(document.querySelector('.md-body table')),
      hasHr: Boolean(document.querySelector('.md-body hr')),
      hasUl: Boolean(document.querySelector('.md-body ul')),
      hasOl: Boolean(document.querySelector('.md-body ol')),
      hasQuote: Boolean(document.querySelector('.md-body blockquote')),
    })`);
    assert.ok(sourceAndPreview.src.includes('- [ ] Plain line'), 'Source must include task item');
    assert.ok(sourceAndPreview.src.includes('> [!NOTE]\n> Write note here'), 'Source must include GitHub Callout');
    assert.ok(sourceAndPreview.src.includes('```\n// code\n```'), 'Source must include code block');
    assert.ok(sourceAndPreview.src.includes('| Column 1 | Column 2 | Column 3 |'), 'Source must include table');
    assert.ok(sourceAndPreview.src.includes('---'), 'Source must include divider');
    assert.ok(sourceAndPreview.src.includes('- Bullet item'), 'Source must include bullet list');
    assert.ok(sourceAndPreview.src.includes('1. Ordered item'), 'Source must include ordered list');
    assert.ok(sourceAndPreview.src.includes('> Quoted line'), 'Source must include blockquote');
    assert.equal(sourceAndPreview.hasCheckbox, true, 'Preview must render task checkbox');
    assert.equal(sourceAndPreview.hasCallout, true, 'Preview must render GitHub Callout card');
    assert.equal(sourceAndPreview.hasPreCode, true, 'Preview must render code block');
    assert.equal(sourceAndPreview.hasTable, true, 'Preview must render table');
    assert.equal(sourceAndPreview.hasHr, true, 'Preview must render divider');
    assert.equal(sourceAndPreview.hasUl, true, 'Preview must render unordered list');
    assert.equal(sourceAndPreview.hasOl, true, 'Preview must render ordered list');
    assert.equal(sourceAndPreview.hasQuote, true, 'Preview must render blockquote');
    console.log('PASS [WP3 1/4] Source mode quick-insert shortcuts (all 8 blocks + toggle + undo + preview) verified');

    // -------------------------------------------------------------------------
    // WP3-2: WYSIWYG Live Preview quick-insert shortcuts + Callout round-trip
    // -------------------------------------------------------------------------
    // Start from a clean document in WYSIWYG Rich Text mode (Ctrl+N -> Ctrl+E -> switch to wysiwyg)
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(100);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('[data-editor-mode="wysiwyg"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]').click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);

    const pressInRich = async (opts) => {
      await evalJS(`(() => {
        const pm = document.querySelector('.rich-editor-prosemirror');
        pm.focus();
        pm.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({
          bubbles: true,
          cancelable: true,
          ...opts,
        })}));
      })()`);
      await sleep(100);
    };

    // Insert Callout via Ctrl+Shift+A inside WYSIWYG
    await pressInRich({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    const richCalloutCheck = await evalJS(`({
      hasBlockquote: Boolean(document.querySelector('.rich-editor-prosemirror blockquote')),
      hasInlineMarker: document.querySelector('.rich-editor-prosemirror code[data-markdown-source="inline"]')?.textContent || '',
      selectedText: window.getSelection()?.toString() || '',
    })`);
    assert.equal(richCalloutCheck.hasBlockquote, true, 'Ctrl+Shift+A in WYSIWYG must insert blockquote callout');
    assert.equal(richCalloutCheck.hasInlineMarker, '[!NOTE]', 'WYSIWYG callout must include inline [!NOTE] source node');
    assert.equal(
      richCalloutCheck.selectedText,
      'Write note here',
      `WYSIWYG callout must select placeholder text, got: ${JSON.stringify(richCalloutCheck.selectedText)}`
    );

    // Switch to Split and verify exact GitHub Callout round-trip + rendered .folio-alert-note in Read/Split Preview!
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.editor-textarea') && document.querySelector('.md-body .folio-alert-note'))`);
    const roundTripSrc = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(
      roundTripSrc.includes('> [!NOTE]\n> Write note here'),
      `WYSIWYG callout must round-trip cleanly to GitHub Alert markdown, got: ${roundTripSrc}`
    );

    // Return to WYSIWYG Live Preview and verify Task List (single toggle, no TipTap double-toggle!), Code Block, Table, Divider
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);

    // Create another fresh blank tab in WYSIWYG to cleanly verify Task List, Code Block, Table, Divider
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(120);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);
    await pressInRich({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    const hasRichTask = await evalJS(
      `Boolean(document.querySelector('.rich-editor-prosemirror ul[data-type="taskList"] li input[type="checkbox"]'))`
    );
    assert.equal(hasRichTask, true, 'Ctrl+Shift+9 in WYSIWYG must toggle taskList cleanly without double-toggling');

    // Toggle off taskList, then verify Bullet List, Ordered List, Blockquote, CodeBlock, Divider, Table
    await pressInRich({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    await pressInRich({ key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true });
    const hasRichBullet = await evalJS(
      `Boolean(document.querySelector('.rich-editor-prosemirror ul:not([data-type="taskList"]) li'))`
    );
    assert.equal(hasRichBullet, true, 'Ctrl+Shift+8 in WYSIWYG must toggle bulletList');
    await pressInRich({ key: '&', code: 'Digit7', ctrlKey: true, shiftKey: true });
    const hasRichOrdered = await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror ol li'))`);
    assert.equal(hasRichOrdered, true, 'Ctrl+Shift+7 in WYSIWYG must toggle orderedList');
    await pressInRich({ key: '&', code: 'Digit7', ctrlKey: true, shiftKey: true });
    await pressInRich({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });
    const hasRichQuote = await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror blockquote'))`);
    assert.equal(hasRichQuote, true, 'Ctrl+Shift+B in WYSIWYG must toggle blockquote');
    await pressInRich({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });
    await pressInRich({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    const hasRichCode = await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror pre code'))`);
    assert.equal(hasRichCode, true, 'Ctrl+Shift+C in WYSIWYG must toggle codeBlock');
    await pressInRich({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    await pressInRich({ key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true });
    const hasRichHr = await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror hr'))`);
    assert.equal(hasRichHr, true, 'Ctrl+Shift+H in WYSIWYG must insert horizontal rule');
    await pressInRich({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true });
    const hasRichTable = await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror table'))`);
    assert.equal(hasRichTable, true, 'Ctrl+Shift+T in WYSIWYG must insert 3x3 table');

    // Callout inside a table cell must escape cleanly AFTER the table (never corrupting GFM table syntax!)
    await pressInRich({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const tableCalloutSrc = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.equal(
      tableCalloutSrc.includes('| > [!NOTE]'),
      false,
      `Callout from table cell must escape outside table, got: ${tableCalloutSrc}`
    );
    assert.ok(
      tableCalloutSrc.includes('> [!NOTE]\n> Write note here'),
      `Escaped Callout from table cell must round-trip cleanly, got: ${tableCalloutSrc}`
    );

    // Return to WYSIWYG and test:
    // (1) Multi-line soft-break paragraph wrapped into a Callout preserves line break (no word fusion!)
    // (2) Inserting a new Callout directly above an existing unedited Callout selects the TOP (new) Callout's placeholder!
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'Line A\\nLine B\\n\\n> [!NOTE]\\n> Write note here\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror blockquote'))`);

    // Select the first paragraph ("Line A<br>Line B") and wrap into Callout via Ctrl+Shift+A
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const p = pm.querySelector(':scope > p');
      pm.focus();
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    })()`);
    await sleep(80);
    await pressInRich({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });

    // Switch to Split to verify exact multi-line soft-break Callout round-trip ("Line A\n> Line B", NOT "Line ALine B")
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const multiLineCalloutSrc = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(
      multiLineCalloutSrc.includes('> [!NOTE]\n> Line A\n> Line B'),
      `WYSIWYG soft-break selection Callout must preserve line break, got: ${multiLineCalloutSrc}`
    );

    // Stacked unedited Callouts: place empty paragraph ABOVE an existing unedited Callout and insert new Callout
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'TopAnchor\\n\\n> [!NOTE]\\n> Write note here\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror blockquote'))`);
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const p = pm.querySelector(':scope > p');
      pm.focus();
      // Collapse at start of top paragraph, clear text, then insert new Callout above existing Callout
      const range = document.createRange();
      range.setStart(p.firstChild, 0);
      range.setEnd(p.firstChild, 0);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    })()`);
    await sleep(60);
    await pressInRich({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    const stackedSelectionCheck = await evalJS(`(() => {
      const quotes = Array.from(document.querySelectorAll('.rich-editor-prosemirror blockquote'));
      const sel = window.getSelection();
      const anchorNode = sel?.anchorNode;
      const inFirstQuote = Boolean(quotes[0] && anchorNode && quotes[0].contains(anchorNode));
      return {
        quoteCount: quotes.length,
        selectedText: sel?.toString() || '',
        inFirstQuote,
      };
    })()`);
    assert.equal(stackedSelectionCheck.quoteCount, 2, 'Should now have 2 stacked Callouts');
    assert.equal(stackedSelectionCheck.selectedText, 'Write note here', 'New stacked Callout must select placeholder');
    assert.equal(
      stackedSelectionCheck.inFirstQuote,
      true,
      'Placeholder selection must stay inside the newly inserted TOP Callout, not jump to existing Callout below'
    );

    // Empty taskItem followed immediately by Callout (ProseMirror prepends required filler <p>):
    // placeholder selection must align exactly on "Write note here" without touching [!NOTE]!
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(120);
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const p = pm.querySelector(':scope > p');
      pm.focus();
      const range = document.createRange();
      range.setStart(p, 0);
      range.setEnd(p, 0);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    })()`);
    await sleep(60);
    await pressInRich({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    await pressInRich({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    const emptyTaskCalloutCheck = await evalJS(`({
      selectedText: window.getSelection()?.toString() || '',
      markerText: document.querySelector('.rich-editor-prosemirror code[data-markdown-source="inline"]')?.textContent || '',
    })`);
    assert.equal(
      emptyTaskCalloutCheck.selectedText,
      'Write note here',
      `Callout inside empty taskItem must select exact placeholder, got: ${JSON.stringify(emptyTaskCalloutCheck.selectedText)}`
    );
    assert.equal(emptyTaskCalloutCheck.markerText, '[!NOTE]', 'Callout marker inside taskItem must remain intact');
    console.log('PASS [WP3 2/4] WYSIWYG quick-insert shortcuts (all 8 blocks, table escape, soft-break, stacked & empty-task Callout) verified');

    // -------------------------------------------------------------------------
    // WP3-3: Customizing editor shortcuts in Settings (rebind, cross-conflict, live tooltips, no TipTap ghost-trigger)
    // -------------------------------------------------------------------------
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-shortcut-action="editor.insertCallout"]'))`);

    // Try binding editor.insertCallout to global Ctrl+S -> must reject with conflict error
    await evalJS(`document.querySelector('[data-shortcut-action="editor.insertCallout"]')?.click()`);
    await until(win, `document.querySelector('[data-shortcut-action="editor.insertCallout"]')?.getAttribute('data-shortcut-recording') === 'true'`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(60);
    const crossConflict = await evalJS(`document.querySelector('[data-shortcut-feedback="true"]')?.classList.contains('is-error') || false`);
    assert.equal(crossConflict, true, 'Editor shortcut colliding with global Ctrl+S must be rejected');

    // Rebind editor.insertCallout -> Alt+N and editor.insertTaskList -> Alt+T
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', altKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(70);
    await evalJS(`document.querySelector('[data-shortcut-action="editor.insertTaskList"]')?.click()`);
    await until(win, `document.querySelector('[data-shortcut-action="editor.insertTaskList"]')?.getAttribute('data-shortcut-recording') === 'true'`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', altKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(70);

    // Close Settings and check live WYSIWYG toolbar tooltip for Callout
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.settings-popover')`);

    const richCalloutTitle = await evalJS(
      `document.querySelector('.rich-editor-pane [data-action="insert-callout"]')?.getAttribute('title') || ''`
    );
    assert.ok(
      richCalloutTitle.includes('Alt+N'),
      `RichEditorPane callout tooltip must reflect custom Alt+N, got: ${richCalloutTitle}`
    );

    // New blank tab in WYSIWYG: old Ctrl+Shift+9 must NOT ghost-trigger TipTap TaskList; custom Alt+T MUST trigger it!
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await sleep(120);
    await pressInRich({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    const ghostTask = await evalJS(
      `Boolean(document.querySelector('.rich-editor-prosemirror ul[data-type="taskList"]'))`
    );
    assert.equal(ghostTask, false, 'Old Ctrl+Shift+9 must NOT ghost-trigger TipTap TaskList after rebinding to Alt+T');

    await pressInRich({ key: 't', code: 'KeyT', altKey: true });
    const customTask = await evalJS(
      `Boolean(document.querySelector('.rich-editor-prosemirror ul[data-type="taskList"]'))`
    );
    assert.equal(customTask, true, 'Custom Alt+T must trigger WYSIWYG TaskList');

    // Switch to Split and verify Source Callout tooltip + old Ctrl+Shift+A inert + custom Alt+N works
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const sourceCalloutTitle = await evalJS(
      `document.querySelector('.editor-pane [data-action="insert-callout"]')?.getAttribute('title') || ''`
    );
    assert.ok(
      sourceCalloutTitle.includes('Alt+N'),
      `EditorPane callout tooltip must reflect custom Alt+N, got: ${sourceCalloutTitle}`
    );

    const beforeOldCallout = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    await pressInTextarea({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    const afterOldCallout = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.equal(afterOldCallout, beforeOldCallout, 'Old Ctrl+Shift+A must be inert after rebinding to Alt+N');

    await pressInTextarea({ key: 'n', code: 'KeyN', altKey: true });
    const afterCustomCallout = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(afterCustomCallout.includes('> [!NOTE]'), 'Custom Alt+N must insert Callout in Source mode');

    // Reload while in Split mode to genuinely verify custom editor shortcuts persist across reload!
    await evalJS(`localStorage.removeItem('folio-md-session-v1')`);
    await win.reload();
    await until(
      win,
      `Boolean(document.querySelector('.editor-textarea') && document.querySelector('.md-body')?.textContent?.includes('Plain line'))`
    );
    const postReloadCheck = await evalJS(`(() => {
      const saved = JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}');
      return {
        calloutKey: saved.shortcuts?.['editor.insertCallout'] || '',
        taskKey: saved.shortcuts?.['editor.insertTaskList'] || '',
        sourceTooltip: document.querySelector('.editor-pane [data-action="insert-callout"]')?.getAttribute('title') || '',
      };
    })()`);
    assert.equal(postReloadCheck.calloutKey, 'Alt+N', 'Custom editor.insertCallout must persist across reload');
    assert.equal(postReloadCheck.taskKey, 'Alt+T', 'Custom editor.insertTaskList must persist across reload');
    assert.ok(postReloadCheck.sourceTooltip.includes('Alt+N'), 'Post-reload Source tooltip must retain Alt+N');

    // Post-reload: FindBar mounted WHILE Split editor is mounted must stay completely inert to Alt+N / Alt+T!
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    const beforeMountedFindBar = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    await evalJS(`(() => {
      const fi = document.querySelector('.find-input');
      fi.focus();
      fi.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', altKey: true, bubbles: true, cancelable: true }));
      fi.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', altKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(80);
    const afterMountedFindBar = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.equal(
      afterMountedFindBar,
      beforeMountedFindBar,
      'Editor shortcuts inside FindBar while Split editor is mounted must NOT mutate the document'
    );
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`
    );
    await until(win, `!document.querySelector('.find-input')`);

    // Post-reload: old Ctrl+Shift+A remains inert, while persisted Alt+N executes in Split Source!
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    })()`);
    await pressInTextarea({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true });
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea')?.value || ''`),
      beforeMountedFindBar,
      'Old Ctrl+Shift+A must remain inert post-reload'
    );
    await pressInTextarea({ key: 'n', code: 'KeyN', altKey: true });
    assert.ok(
      (await evalJS(`document.querySelector('.editor-textarea')?.value || ''`)).includes('> [!NOTE]'),
      'Persisted Alt+N must insert Callout post-reload'
    );
    console.log('PASS [WP3 3/4] Custom editor shortcut rebind, reload persistence, mounted-FindBar isolation & TipTap guard verified');

    // -------------------------------------------------------------------------
    // WP3-4: Read mode & FindBar safety (editor quick-insert shortcuts are completely inert)
    // -------------------------------------------------------------------------
    // Reload back to the saved doc in Read mode
    await evalJS(`(() => {
      const saved = JSON.parse(localStorage.getItem('folio-md-settings-v2') || '{}');
      saved.viewMode = 'read';
      localStorage.setItem('folio-md-settings-v2', JSON.stringify(saved));
      localStorage.removeItem('folio-md-session-v1');
    })()`);
    await win.reload();
    await until(win, `Boolean(document.querySelector('.md-body')?.textContent?.includes('Plain line'))`);

    // Dispatch custom Alt+N (callout) and default Ctrl+Shift+C (code block) in Read mode and inside FindBar
    await evalJS(`(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', altKey: true, bubbles: true, cancelable: true }));
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    })()`);
    await evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const fi = document.querySelector('.find-input');
      fi.focus();
      fi.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', altKey: true, bubbles: true, cancelable: true }));
      fi.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', altKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(100);
    const readSafety = await evalJS(`({
      hasDirtyDot: Boolean(document.querySelector('.dirty-dot')),
      hasCallout: Boolean(document.querySelector('.md-body .folio-alert-note')),
    })`);
    assert.equal(readSafety.hasDirtyDot, false, 'Editor shortcuts in Read mode / FindBar must never dirty the document');
    assert.equal(readSafety.hasCallout, false, 'Editor shortcuts in Read mode / FindBar must never mutate content');
    console.log('PASS [WP3 4/4] Read mode & FindBar inertness guard for editor shortcuts verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
};
