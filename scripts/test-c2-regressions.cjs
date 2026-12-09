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

module.exports = async function testC2Regressions({ url, tmpDir }) {
  const preloadPath = path.join(tmpDir, 'c2-mock-preload.cjs');
  const syncDocPath = path.join(tmpDir, 'c2-sync.md');
  fs.writeFileSync(syncDocPath, 'Initial\n', 'utf8');

  const manyFiles = Array.from({ length: 45 }, (_, i) => {
    const idx = String(i + 1).padStart(2, '0');
    return {
      name: `alpha-file-${idx}.md`,
      path: path.join(tmpDir, `alpha-file-${idx}.md`),
      type: 'file',
    };
  });

  const pureWhiteTheme = {
    id: 'pure-white-c2',
    name: 'Pure White C2',
    mode: 'light',
    colors: {
      bgCanvas: '#ffffff',
      bgSidebar: '#f7f7f7',
      bgElevated: '#ffffff',
      bgCode: '#f4f4f4',
      textHeading: '#111111',
      textPrimary: '#222222',
      textSecondary: '#555555',
      textMuted: '#888888',
      accent: '#2563eb',
    },
  };

  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge } = require('electron');

const state = {
  syncDocPath: ${JSON.stringify(syncDocPath)},
  manyFiles: ${JSON.stringify(manyFiles)},
  tmpDir: ${JSON.stringify(tmpDir)},
  pureWhiteTheme: ${JSON.stringify(pureWhiteTheme)},
  diskContent: 'Initial\\n',
  diskMtime: 1000,
  writes: [],
  exportedPdfHtml: null,
  openedExternal: [],
  externalChangeCb: null,
};

contextBridge.exposeInMainWorld('__C2__', {
  getState: () => ({
    writes: state.writes,
    exportedPdfHtml: state.exportedPdfHtml,
    openedExternal: state.openedExternal,
  }),
  resetPdf: () => { state.exportedPdfHtml = null; },
  emitExternalChange: (payload) => {
    if (state.externalChangeCb) state.externalChangeCb(payload);
  },
});

contextBridge.exposeInMainWorld('folioAPI', {
  platform: process.platform,
  getInitialPath: async () => null,
  readFile: async (p) => {
    if (p === state.syncDocPath) {
      return {
        ok: true,
        filePath: p,
        dir: state.tmpDir,
        name: 'c2-sync.md',
        content: state.diskContent,
        mtimeMs: state.diskMtime,
        encoding: 'utf-8',
        lineEnding: '\\n',
        hasBom: false,
      };
    }
    return { ok: false, error: 'not found' };
  },
  writeFile: async (p, content, opts) => {
    if (p === state.syncDocPath) {
      state.diskContent = content;
    }
    state.diskMtime += 1000;
    state.writes.push({ filePath: p, content, opts });
    return { ok: true, mtimeMs: state.diskMtime };
  },
  statPath: async (p) => {
    if (p === state.tmpDir) return { ok: true, isDirectory: true, isFile: false, ext: '' };
    return { ok: true, isFile: true, isDirectory: false, ext: '.md' };
  },
  readFolderTree: async () => ({
    ok: true,
    folderPath: state.tmpDir,
    name: 'c2-workspace',
    tree: state.manyFiles,
  }),
  openFolderDialog: async () => ({
    folderPath: state.tmpDir,
    name: 'c2-workspace',
    tree: state.manyFiles,
  }),
  openFileDialog: async () => [state.syncDocPath],
  saveAsDialog: async (defaultName) => ({
    ok: true,
    canceled: false,
    filePath: state.tmpDir + '/saved-as-' + (defaultName || 'doc.md'),
    dir: state.tmpDir,
    name: 'saved-as-' + (defaultName || 'doc.md'),
  }),
  exportPdf: async (html) => {
    state.exportedPdfHtml = html;
    return { ok: true, filePath: 'out.pdf' };
  },
  exportHtml: async () => ({ ok: true, filePath: 'out.html' }),
  exportPng: async () => ({ ok: true, filePath: 'out.png' }),
  openExternal: async (u) => {
    state.openedExternal.push(u);
    return true;
  },
  openLocalPath: async () => true,
  revealInFolder: async () => true,
  watchFile: () => {},
  watchFolder: () => {},
  setThemeOverlay: () => {},
  getPathForFile: (f) => (f && f.path) || '',
  onFileExternalChange: (cb) => {
    state.externalChangeCb = cb;
    return () => { state.externalChangeCb = null; };
  },
  onFolderChanged: () => () => {},
  onOpenPathFromOS: () => () => {},
  onRequestClose: () => () => {},
  confirmClose: () => {},
  checkForUpdate: async () => ({
    version: '9.9.9',
    releaseUrl: 'https://github.com/ZouDongj/folio-md/releases/tag/v9.9.9',
    canInstallInApp: true,
    downloadUrl: 'https://github.com/ZouDongj/folio-md/releases/download/v9.9.9/Folio-Setup.exe',
  }),
  downloadUpdate: async () => ({ ok: false, error: 'Simulated network error' }),
  installUpdate: async () => ({ ok: true }),
  onUpdateProgress: () => () => {},
  listCustomThemes: async () => [state.pureWhiteTheme],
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
      partition: `c2-regressions-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[C2 RENDERER]', details.message);
  });

  try {
    await win.loadURL(`${url}/?lang=en`);
    await until(win, `Boolean(document.querySelector('.preview-pane article'))`);

    // 1. Source editor: FindBar typing must NOT steal selection/overwrite; Tab/Shift+Tab multi-line; IME undo
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="source"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="source"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);

    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, 'alpha one\\nalpha two\\ntail');
      ta.setSelectionRange(24, 24);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);

    // Open FindBar and search 'alpha'
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(input, 'alpha');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);

    // Place caret at end of textarea, type '!', wait for async React passive effects, then type '?'
    // using live selectionStart/selectionEnd — FindBar must NOT jump selection back to 'alpha'.
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      setVal.call(ta, ta.value + '!');
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(100);
    const afterFirstType = await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      return { value: ta.value, selStart: ta.selectionStart, selEnd: ta.selectionEnd };
    })()`);
    assert.equal(afterFirstType.value, 'alpha one\nalpha two\ntail!');
    assert.equal(afterFirstType.selStart, afterFirstType.value.length, 'After passive effects, caret must stay at end');
    assert.equal(afterFirstType.selEnd, afterFirstType.value.length, 'After passive effects, FindBar must not re-select match');

    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      const next = ta.value.slice(0, ta.selectionStart) + '?' + ta.value.slice(ta.selectionEnd);
      const pos = ta.selectionStart + 1;
      setVal.call(ta, next);
      ta.setSelectionRange(pos, pos);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(90);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      'alpha one\nalpha two\ntail!?',
      'Second keystroke must append at caret rather than overwriting find match'
    );

    // Clamping test: navigate FindBar to match #2 (index 1), then edit match #2 while focused in textarea
    // so findIndex clamps 1 -> 0; selection must NOT jump back to match #1!
    await evalJS(`document.querySelectorAll('.find-bar button')[1]?.click()`);
    await sleep(80);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      ta.focus();
      const idx2 = ta.value.lastIndexOf('alpha');
      const next = ta.value.slice(0, idx2) + 'alph' + ta.value.slice(idx2 + 5);
      setVal.call(ta, next);
      ta.setSelectionRange(idx2 + 4, idx2 + 4);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(100);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      const next = ta.value.slice(0, ta.selectionStart) + 'X' + ta.value.slice(ta.selectionEnd);
      setVal.call(ta, next);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);
    const afterClampEdit = await evalJS(`document.querySelector('.editor-textarea').value`);
    assert.equal(
      afterClampEdit,
      'alpha one\nalphX two\ntail!?',
      'Editing last find match must NOT jump selection back to match #0 on findIndex clamp'
    );

    // Close FindBar
    await evalJS(`(() => {
      const closeBtn = Array.from(document.querySelectorAll('.find-bar button')).pop();
      closeBtn?.click();
    })()`);
    await sleep(50);

    // Offset-0 leading newline prefixLine must prefix line 1 (not line 2)
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, '\\nhello');
      ta.focus();
      ta.setSelectionRange(0, 0);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(40);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.setSelectionRange(0, 0);
      document.querySelector('.editor-toolbar .editor-tool-btn')?.click();
    })()`);
    await sleep(50);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      '# \nhello',
      'prefixLine at offset 0 on leading-newline doc must prefix line 1 without corrupting text'
    );

    // Multi-line Tab / Shift+Tab AND double-Tab on single full-line selection
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, 'line1\\nline2\\nline3');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(40);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.setSelectionRange(0, 5);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    })()`);
    await sleep(40);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    })()`);
    await sleep(40);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      '    line1\nline2\nline3',
      'Double-Tab on single full-line selection must indent twice without wiping selected text'
    );
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, 'line1\\nline2\\nline3');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(40);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.setSelectionRange(0, 11);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    })()`);
    await sleep(50);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      '  line1\n  line2\nline3',
      'Tab on multi-line selection must indent every selected line'
    );
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(50);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      'line1\nline2\nline3',
      'Shift+Tab must outdent every selected line'
    );

    // IME composition undo boundary: intermediate strokes must collapse into one undo step
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, 'Hello ');
      ta.setSelectionRange(6, 6);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(50);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      for (const step of ['Hello n', 'Hello ni', 'Hello 你好']) {
        setVal.call(ta, step);
        ta.setSelectionRange(step.length, step.length);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
      ta.dispatchEvent(new CompositionEvent('compositionend', { data: '你好', bubbles: true }));
    })()`);
    await sleep(50);
    assert.equal(await evalJS(`document.querySelector('.editor-textarea').value`), 'Hello 你好');
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(50);
    assert.equal(
      await evalJS(`document.querySelector('.editor-textarea').value`),
      'Hello ',
      'Single Ctrl+Z must undo entire IME composition cleanly'
    );
    console.log('PASS [C2 1/6] Source FindBar non-stealing, Tab/Shift+Tab multi-line indent, and IME undo verified');

    // 2. WYSIWYG: round-trip safety (&lt;div&gt;, Array<string>, non-YAML --- prose, empty code block, C:/ image),
    //    visible find highlight, reactive toolbar, and remount cross-schema insertTable
    const wysiwygRoundtripInput = [
      '---',
      '',
      '# Not Frontmatter',
      '',
      'Note: prose between rules.',
      '',
      '---',
      '',
      'Entity &lt;div&gt; stays literal.',
      '',
      'Image ![win](C:/Users/test/pic.png) and ![winbs](C:\\Users\\test\\pic.png) and ![winsp](<C:/Users/my folder/pic.png>) stay intact.',
      '',
      '```ts',
      '```',
      '',
      'Find needle here and **boldWord** here.',
      '',
    ].join('\n');

    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, ${JSON.stringify(wysiwygRoundtripInput)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);

    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]').click()`);
    await until(win, `document.querySelector('.rich-editor-prosemirror h1')?.textContent === 'Not Frontmatter'`);
    const wysiwygWinImgs = await evalJS(`Array.from(document.querySelectorAll('.rich-editor-prosemirror img')).map((img) => ({
      alt: img.getAttribute('alt'),
      src: img.getAttribute('src') || '',
      orig: img.getAttribute('data-orig-src') || '',
    }))`);
    assert.equal(wysiwygWinImgs.length, 3, 'All 3 Windows drive images must survive DOMPurify in unsaved WYSIWYG');
    const spacedImg = wysiwygWinImgs.find((i) => i.alt === 'winsp');
    assert.ok(spacedImg && !spacedImg.src.includes('%2520'), `Spaced Windows image must not double-encode %20, got: ${spacedImg?.src}`);

    // Check visible WYSIWYG find highlight (<mark class="folio-find-hit current"> with non-transparent background)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(input, 'needle');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const findHitStyle = await until(win, `(() => {
      const hit = document.querySelector('.rich-editor-prosemirror .folio-find-hit.current');
      if (!hit) return null;
      return {
        tag: hit.tagName,
        bg: window.getComputedStyle(hit).backgroundColor,
        text: hit.textContent,
      };
    })()`);
    assert.equal(findHitStyle.tag, 'MARK', 'WYSIWYG find decoration must render as <mark>');
    assert.notEqual(findHitStyle.bg, 'rgba(0, 0, 0, 0)', 'WYSIWYG find highlight must be visibly painted');
    await evalJS(`Array.from(document.querySelectorAll('.find-bar button')).pop()?.click()`);
    await sleep(40);

    // Check reactive toolbar active state when moving selection into boldWord
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      const strong = pm.querySelector('strong');
      const range = document.createRange();
      range.setStart(strong.firstChild, 1);
      range.setEnd(strong.firstChild, 4);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    const boldBtnActive = await until(
      win,
      `document.querySelector('.rich-editor-pane .editor-tool-btn[title*="Bold"]')?.classList.contains('active')`
    );
    assert.equal(boldBtnActive, true, 'WYSIWYG toolbar Bold button must react immediately to selection change');

    // Type literal Array<string> inside WYSIWYG and switch back to Source to verify round-trip
    await evalJS(`(() => {
      const p = Array.from(document.querySelectorAll('.rich-editor-prosemirror p')).find((el) =>
        el.textContent.includes('Find needle')
      );
      p.textContent = 'Typed Array<string> and needle';
      p.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(120);

    await evalJS(`document.querySelector('[data-editor-mode="source"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const roundtripped = await evalJS(`document.querySelector('.editor-textarea').value`);
    assert.ok(roundtripped.includes('# Not Frontmatter'), '--- prose must NOT be swallowed as frontmatter');
    assert.ok(roundtripped.includes('&lt;div&gt;'), 'HTML entities must survive WYSIWYG round-trip');
    assert.ok(roundtripped.includes('![win](C:/Users/test/pic.png)'), 'Windows forward-slash drive image in unsaved doc must not be deleted');
    assert.ok(roundtripped.includes('![winbs](C:\\Users\\test\\pic.png)'), 'Windows backslash drive image in unsaved doc must not be deleted');
    assert.ok(roundtripped.includes('![winsp](<C:/Users/my folder/pic.png>)'), 'Windows spaced drive image in unsaved doc must round-trip cleanly');
    assert.ok(roundtripped.includes('```ts\n```'), 'Empty fenced code block must survive WYSIWYG round-trip');
    assert.ok(roundtripped.includes('Array\\<string>'), `Typed generics must be escaped as Array\\<string>, got:\n${roundtripped}`);

    // Remount WYSIWYG (Source -> WYSIWYG) and click Insert Table -> verify cross-schema bug is gone AND inTable toolbar appears
    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]').click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);
    await evalJS(`(() => {
      const btn = document.querySelector('.rich-editor-pane .editor-tool-btn[title*="table" i]');
      if (!btn) throw new Error('Insert table toolbar button not found');
      btn.click();
    })()`);
    const tableInserted = await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror table'))`);
    assert.equal(tableInserted, true, 'Insert Table must work after WYSIWYG unmount/remount');
    const hasTableChips = await until(win, `document.querySelectorAll('.rich-editor-pane .editor-tool-chip').length >= 4`);
    assert.equal(hasTableChips, true, 'Contextual table controls must appear immediately when cursor enters table');
    console.log('PASS [C2 2/6] WYSIWYG round-trip safety, visible find marks, reactive toolbar, and remount table insert verified');

    // 3. Markdown engine & PreviewPane: nested alerts, math boundaries, TOC links, KaTeX find exclusion, copy double-click
    const markdownEdgeDoc = [
      '## See [Docs](https://example.com) and `api`',
      '',
      '> [!WARNING]',
      '> Outer warning body',
      '>',
      '> > Nested inner quote',
      '',
      'Total $5 and `cost$` here.',
      '',
      'Shell path $HOME/$USER stays plain.',
      '',
      'Paragraph immediately before math:',
      '$$',
      'a^2 + b^2 = c^2',
      '$$',
      '',
      '$$e=mc^2$$ trailing text must not swallow next line.',
      '',
      'Survivor paragraph after single-line math.',
      '',
      'Inline formula $x^2$ and ordinal $i$th element is $y$, plus searchable word xmark.',
      '',
      '```js',
      'const answer = 42;',
      '```',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[DarkStart] --> B[LightExport]',
      '```',
      '',
    ].join('\n');

    await evalJS(`document.querySelector('[data-view-mode="split"]').click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, ${JSON.stringify(markdownEdgeDoc)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.preview-pane .mermaid-canvas svg'))`);

    const mdAudit = await evalJS(`(() => {
      const article = document.querySelector('.preview-pane article');
      const h2 = article.querySelector('h2');
      const alert = article.querySelector('.folio-alert-warning');
      const nestedBq = alert?.querySelector('blockquote');
      const katexBlocks = article.querySelectorAll('.katex-block').length;
      const allText = article.textContent || '';
      const paragraphs = Array.from(article.querySelectorAll('p')).map((p) => p.textContent);
      const codeP = paragraphs.find((t) => t.includes('Total $5'));
      const shellP = paragraphs.find((t) => t.includes('$HOME/$USER'));
      const survivorP = paragraphs.find((t) => t.includes('Survivor paragraph'));
      const inlineMathCount = Array.from(article.querySelectorAll('.katex')).filter(
        (el) => !el.closest('.katex-block')
      ).length;
      const ordinalP = paragraphs.find((t) => t.includes('th element is'));
      return {
        h2Id: h2?.id || '',
        hasNestedBq: Boolean(nestedBq && nestedBq.textContent.includes('Nested inner quote')),
        katexBlocks,
        codePNoKatex: Boolean(codeP) && !article.querySelector('p:has(code) .katex'),
        hasShellText: Boolean(shellP),
        hasSurvivor: Boolean(survivorP),
        hasOrdinalProse: Boolean(ordinalP && !ordinalP.includes('$i$')),
        inlineMathCount,
      };
    })()`);
    assert.equal(mdAudit.h2Id, 'see-docs-and-api', `Heading slug must exclude link URL, got ${mdAudit.h2Id}`);
    assert.equal(mdAudit.hasNestedBq, true, 'Nested blockquote inside callout alert must remain intact');
    assert.equal(mdAudit.katexBlocks, 1, 'Block math directly after paragraph must render as 1 katex-block');
    assert.equal(mdAudit.codePNoKatex, true, 'Dollar sign before inline code span must not trigger math');
    assert.equal(mdAudit.hasShellText, true, 'Shell variables $HOME/$USER must stay plain text');
    assert.equal(mdAudit.hasSurvivor, true, '$$expr$$ with trailing text must not swallow following paragraphs');
    assert.equal(mdAudit.hasOrdinalProse, true, 'Ordinal math $i$th must render cleanly without corrupting following prose');
    assert.equal(mdAudit.inlineMathCount, 3, 'Expected 3 inline KaTeX expressions ($x^2$, $i$, $y$)');

    // KaTeX find exclusion: searching 'x' must highlight outside .katex AND place 0 <mark> inside .katex
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(input, 'x');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const findKatexCheck = await until(win, `(() => {
      const total = document.querySelectorAll('.preview-pane mark.folio-find-hit').length;
      if (total === 0) return null;
      return {
        total,
        inKatex: document.querySelectorAll('.preview-pane .katex mark.folio-find-hit').length,
      };
    })()`);
    assert.ok(findKatexCheck.total > 0, 'Preview find must actually render highlight marks outside .katex');
    assert.equal(findKatexCheck.inKatex, 0, 'Preview find highlights must never mutate inside .katex trees');
    await evalJS(`Array.from(document.querySelectorAll('.find-bar button')).pop()?.click()`);

    // Copy button rapid double-click must actually show 'Copied' then restore original 'Copy' label
    await evalJS(`(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => {} },
      });
      const btn = document.querySelector('.preview-pane .code-block-card .code-copy-btn[data-copy-b64]');
      btn.click();
      setTimeout(() => btn.click(), 60);
    })()`);
    await sleep(140);
    const copyLabelDuring = await evalJS(`document.querySelector('.preview-pane .code-block-card .code-copy-btn[data-copy-b64]')?.textContent?.trim()`);
    assert.ok(copyLabelDuring.startsWith('Copied'), `Clicked Copy button must transition to 'Copied ✓', got '${copyLabelDuring}'`);
    await sleep(1700);
    const copyLabelAfter = await evalJS(`document.querySelector('.preview-pane .code-block-card .code-copy-btn[data-copy-b64]')?.textContent?.trim()`);
    assert.equal(copyLabelAfter, 'Copy', `Double-clicked Copy button must reset to 'Copy', got '${copyLabelAfter}'`);
    console.log('PASS [C2 3/6] Nested alerts, math boundaries, TOC links, KaTeX find exclusion, and Copy button reset verified');

    // 4. Dark-mode PDF export must re-render dark Mermaid SVG onto light paper + built-in --border-default + Pure White syntax colors
    const borderDefaultLight = await evalJS(`window.getComputedStyle(document.documentElement).getPropertyValue('--border-default').trim()`);
    assert.ok(borderDefaultLight.length > 0, 'Built-in claude-light must define --border-default');

    // Switch to custom Pure White theme (no hljs overrides) and verify syntax highlighting is NOT monochrome inherit
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.palette-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.palette-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(input, 'Pure White C2');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);
    await evalJS(`document.querySelector('.palette-item')?.click()`);
    await until(win, `document.documentElement.getAttribute('data-custom-theme') === 'pure-white-c2'`);

    const syntaxColors = await evalJS(`(() => {
      const code = document.querySelector('.preview-pane .code-block-card code');
      const kw = document.querySelector('.preview-pane .code-block-card .hljs-keyword');
      return {
        base: code ? window.getComputedStyle(code).color : '',
        kw: kw ? window.getComputedStyle(kw).color : '',
      };
    })()`);
    assert.ok(syntaxColors.kw && syntaxColors.base, 'Code block and keyword span must exist');
    assert.notEqual(
      syntaxColors.kw,
      syntaxColors.base,
      `Custom theme without hljs overrides must inherit built-in --syn-* colors instead of monochrome (${syntaxColors.kw})`
    );

    // Switch to claude-dark, wait for dark Mermaid render, then export PDF -> verify light Mermaid SVG
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.palette-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.palette-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(input, 'Charcoal');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);
    await evalJS(`document.querySelector('.palette-item')?.click()`);
    await until(win, `document.documentElement.getAttribute('data-theme') === 'claude-dark'`);
    // Wait until live Preview Mermaid SVG actually re-rendered with dark-mode colors before testing PDF export
    await until(win, `(() => {
      const svg = document.querySelector('.preview-pane .mermaid-canvas svg');
      return Boolean(svg && /eae7df/i.test(svg.outerHTML));
    })()`, 10000);

    await evalJS(`window.__C2__.resetPdf()`);
    await evalJS(`document.querySelector('[data-action="export-menu"]')?.click()`);
    await sleep(60);
    await evalJS(`Array.from(document.querySelectorAll('.menu-item')).find((el) => el.textContent.includes('PDF'))?.click()`);
    const pdfHtml = await until(win, `window.__C2__.getState().exportedPdfHtml`, 10000);
    assert.ok(pdfHtml.includes('data-theme="claude-light"'), 'PDF exported from dark mode must use claude-light');
    assert.ok(pdfHtml.includes('<svg'), 'PDF export must include rendered Mermaid SVG');
    assert.ok(
      !pdfHtml.includes('#EAE7DF') && !pdfHtml.includes('#eae7df'),
      'PDF exported from dark mode must re-render Mermaid SVG with light-mode colors (no dark-mode #EAE7DF text)'
    );
    console.log('PASS [C2 4/6] --border-default token, custom theme syntax fallback, and dark->light PDF Mermaid re-render verified');

    // 5. CommandPalette with 45 workspace files: Actions/Appearance visible on empty query & "doc" reaches New Blank Document
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `document.querySelectorAll('.tree-row').length >= 45`);

    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.palette-input'))`);
    const emptyPaletteAudit = await evalJS(`(() => {
      const groups = Array.from(document.querySelectorAll('.palette-group-label')).map((el) => el.textContent.trim());
      return { groups };
    })()`);
    assert.ok(
      emptyPaletteAudit.groups.includes('Actions') && emptyPaletteAudit.groups.includes('Theme & View'),
      `CommandPalette with 45 files must still show Actions and Theme & View groups, got: ${JSON.stringify(emptyPaletteAudit.groups)}`
    );

    await evalJS(`(() => {
      const input = document.querySelector('.palette-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(input, 'doc');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);
    const docQueryLabels = await evalJS(`Array.from(document.querySelectorAll('.palette-item-label')).map((el) => el.textContent.trim())`);
    assert.ok(
      docQueryLabels.some((label) => /New Blank Document/i.test(label)),
      `Query "doc" must surface "New Blank Document", got: ${JSON.stringify(docQueryLabels.slice(0, 10))}`
    );

    // Trigger "Search Full Text in Folder" from CommandPalette -> sidebar search input MUST receive focus & content mode
    await evalJS(`(() => {
      const input = document.querySelector('.palette-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(input, 'Full Text');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);
    await evalJS(`document.querySelector('.palette-item')?.click()`);
    const sidebarFocused = await until(win, `(() => {
      const active = document.activeElement;
      return Boolean(
        active &&
        active.classList.contains('sidebar-search-input') &&
        active.getAttribute('data-search-mode') === 'content'
      );
    })()`);
    assert.equal(sidebarFocused, true, 'CommandPalette Search Full Text action must focus sidebar search input in content mode');

    // In-place Save As on a scrolled draft must NOT snap Preview scrollTop back to 0
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      const longDoc = Array.from({ length: 80 }, (_, i) => 'Paragraph line ' + (i + 1) + ' with body text.').join('\\n\\n');
      setVal.call(ta, longDoc);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.querySelector('.preview-pane')?.textContent?.includes('Paragraph line 80')`);
    const scrollBeforeSaveAs = await evalJS(`(async () => {
      const pane = document.querySelector('.preview-pane');
      pane.scrollTo({ top: 320, behavior: 'instant' });
      // Allow Chromium compositor to flush any pending scroll commit before sampling baseline
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return pane.scrollTop;
    })()`);
    assert.ok(scrollBeforeSaveAs >= 280, `Expected scrollable preview before Save As, got scrollTop=${scrollBeforeSaveAs}`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `document.title.includes('saved-as-')`);
    await sleep(100);
    const scrollAfterSaveAs = await evalJS(`document.querySelector('.preview-pane').scrollTop`);
    assert.equal(
      scrollAfterSaveAs,
      scrollBeforeSaveAs,
      `In-place Save As must preserve preview scroll position instead of snapping to 0 (before=${scrollBeforeSaveAs}, after=${scrollAfterSaveAs})`
    );
    console.log('PASS [C2 5/6] CommandPalette budgeting/ranking, Sidebar focus handoff, and Save As scroll preservation verified');

    // 6. External change matching unsaved buffer clears dirty state + Update failure opens releaseUrl
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, bubbles: true }))`);
    await until(win, `document.querySelector('.editor-textarea')?.value === 'Initial\\n'`);

    // Edit in Folio to 'Synced\n' (dirty)
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, 'Synced\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.title.startsWith('● ')`);

    // External writer saves the exact same 'Synced\n' with newer mtimeMs -> tab must sync and become clean
    await evalJS(`window.__C2__.emitExternalChange({
      filePath: ${JSON.stringify(syncDocPath)},
      content: 'Synced\\n',
      mtimeMs: 2500,
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
    })`);
    await until(win, `!document.title.startsWith('● ')`);

    // Now revert buffer back to 'Initial\n' and Ctrl+S -> must actually write 'Initial\n' to disk
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, 'Initial\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.title.startsWith('● ')`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
    const writesAfterRevert = await until(win, `(() => {
      const s = window.__C2__.getState();
      const matched = s.writes.filter((w) => w.filePath === ${JSON.stringify(syncDocPath)});
      return matched.length > 0 ? matched : null;
    })()`);
    assert.equal(writesAfterRevert[0].content, 'Initial\n', 'Reverting after matching external write must save cleanly');

    // Update download failure must open releaseUrl externally
    await until(win, `Boolean(document.querySelector('.status-update'))`);
    await evalJS(`document.querySelector('.status-update').click()`);
    const openedUrls = await until(win, `(() => {
      const s = window.__C2__.getState();
      return s.openedExternal.length > 0 ? s.openedExternal : null;
    })()`);
    assert.equal(
      openedUrls[0],
      'https://github.com/ZouDongj/folio-md/releases/tag/v9.9.9',
      'Failed in-app update download must open releaseUrl in browser'
    );
    console.log('PASS [C2 6/6] Matching external change dirty-sync and update fallback releaseUrl verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
};
