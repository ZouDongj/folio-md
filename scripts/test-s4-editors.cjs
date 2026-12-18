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

module.exports = async function testS4Editors({ url, tmpDir }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 's4-editors-'));
  const iconBytes = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'));
  const fakePickImgPath = path.join(workDir, 'picked-diagram.png');
  fs.writeFileSync(fakePickImgPath, iconBytes);

  const fidelityDocPath = path.join(workDir, 's4-fidelity.md');
  const fidelityContent = [
    '# S4 Fidelity Title',
    '',
    'Code link [`useState`](https://react.dev) and **`bold`** *`ital`* ~~`strike`~~ here.',
    '',
    'Bracketed alt ![photo [1]](<./assets/photo [1].png>) and slash ![foo\\\\](./assets/slash.png).',
    '',
    'Chinese relative ![截图](<./assets/测试/截图 1.png>) and ![中文图](./assets/测试/图.png).',
    '',
    '- Outer 1',
    '  - Inner A',
    '  - Inner B',
    '- Outer 2',
    '',
    '1. Step 1',
    '   1. Sub 1',
    '   2. Sub 2',
    '2. Step 2',
    '',
    '- [ ] Parent task',
    '  - [x] Child done',
    '  - [ ] Child todo',
    '- [ ] Sibling task',
    '',
  ].join('\n');
  fs.writeFileSync(fidelityDocPath, fidelityContent, 'utf8');

  const fmOnlyPath = path.join(workDir, 's4-fm-only.md');
  const fmOnlyContent = '---\ntitle: Frontmatter Only\n---'; // intentionally no trailing LF
  fs.writeFileSync(fmOnlyPath, fmOnlyContent, 'utf8');

  const preloadPath = path.join(workDir, 's4-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge } = require('electron');

const normKey = (p) => String(p || '').replace(/\\\\/g, '/').toLowerCase();
const files = {
  [normKey(${JSON.stringify(fidelityDocPath)})]: {
    filePath: ${JSON.stringify(fidelityDocPath)},
    dir: ${JSON.stringify(workDir)},
    name: 's4-fidelity.md',
    content: ${JSON.stringify(fidelityContent)},
    mtimeMs: 1000,
  },
  [normKey(${JSON.stringify(fmOnlyPath)})]: {
    filePath: ${JSON.stringify(fmOnlyPath)},
    dir: ${JSON.stringify(workDir)},
    name: 's4-fm-only.md',
    content: ${JSON.stringify(fmOnlyContent)},
    mtimeMs: 1000,
  },
};

const state = {
  workDir: ${JSON.stringify(workDir)},
  fakePickImgPath: ${JSON.stringify(fakePickImgPath)},
  nextOpenPath: ${JSON.stringify(fidelityDocPath)},
  savedCount: 0,
  savedImages: [],
  writes: [],
  saveAsCounter: 0,
  externalChangeCb: null,
};

contextBridge.exposeInMainWorld('__S4__', {
  setNextOpenPath: (p) => { state.nextOpenPath = p; },
  getState: () => ({
    savedImages: state.savedImages,
    writes: state.writes,
    saveAsCounter: state.saveAsCounter,
  }),
  resetImages: () => { state.savedImages = []; },
  emitExternalChange: (filePath, content) => {
    state.savedCount += 1;
    const mtimeMs = 1000 + state.savedCount * 100;
    const key = normKey(filePath);
    files[key] = {
      filePath,
      dir: state.workDir,
      name: filePath.split(/[\\\\/]/).pop(),
      content,
      mtimeMs,
    };
    state.externalChangeCb?.({
      filePath,
      content,
      mtimeMs,
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
    });
  },
});

contextBridge.exposeInMainWorld('folioAPI', {
  platform: 'win32',
  getInitialPath: async () => ${JSON.stringify(fidelityDocPath)},
  readFile: async (p) => {
    const f = files[normKey(p)];
    if (!f) return { ok: false, error: 'not found' };
    return {
      ok: true,
      filePath: f.filePath,
      dir: f.dir,
      name: f.name,
      content: f.content,
      mtimeMs: f.mtimeMs,
      encoding: 'utf-8',
      lineEnding: '\\n',
      hasBom: false,
    };
  },
  writeFile: async (filePath, content) => {
    const key = normKey(filePath);
    state.savedCount += 1;
    const mtimeMs = 1000 + state.savedCount * 100;
    files[key] = {
      filePath,
      dir: state.workDir,
      name: filePath.split(/[\\\\/]/).pop(),
      content,
      mtimeMs,
    };
    state.writes.push({ filePath, content });
    return { ok: true, filePath, mtimeMs };
  },
  statPath: async (p) => {
    const f = files[normKey(p)];
    return { ok: Boolean(f), isFile: Boolean(f), isDirectory: false, ext: '.md' };
  },
  openFileDialog: async () => [state.nextOpenPath],
  saveAsDialog: async (defaultName) => {
    state.saveAsCounter += 1;
    const subDir = state.workDir + '\\\\save-' + state.saveAsCounter;
    const name = 's4-saved-' + state.saveAsCounter + '-' + (defaultName || 'doc.md');
    const filePath = subDir + '\\\\' + name;
    return {
      ok: true,
      canceled: false,
      filePath,
      dir: subDir,
      name,
    };
  },
  confirmSaveBeforeImage: async () => true,
  pickImageDialog: async () => [state.fakePickImgPath],
  saveImageAsset: async (payload) => {
    const idx = state.savedImages.length + 1;
    const rawName = payload.fileName || ('paste-' + idx + '.png');
    const stem = rawName.replace(/\\.[^.]+$/, '');
    const rec = {
      ok: true,
      fileName: rawName,
      relativePath: './assets/s4/' + rawName,
      absolutePath: state.workDir + '\\\\assets\\\\s4\\\\' + rawName,
      alt: stem,
    };
    state.savedImages.push(rec);
    return rec;
  },
  getAttachmentDir: async () => null,
  readFolderTree: async () => ({ ok: false }),
  openFolderDialog: async () => null,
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
  onFileExternalChange: (cb) => {
    state.externalChangeCb = cb;
    return () => { state.externalChangeCb = null; };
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
    height: 760,
    show: false,
    webPreferences: {
      partition: `s4-editors-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  const consoleWarnings = [];
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[S4 RENDERER]', details.message);
    if (details.level === 'warning' || details.level === 'error') {
      consoleWarnings.push(details.message);
    }
  });

  const switchToSource = async () => {
    await evalJS(`(() => {
      const btn = document.querySelector('[data-editor-mode="source"]');
      if (btn) btn.click();
      else document.querySelector('[data-view-mode="split"]')?.click();
    })()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
  };

  const switchToWysiwyg = async () => {
    await evalJS(`(() => {
      const editBtn = document.querySelector('[data-view-mode="edit"]');
      if (editBtn && !document.querySelector('[data-editor-mode="wysiwyg"]')) editBtn.click();
    })()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="wysiwyg"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]').click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);
  };

  const setSourceContent = async (text) => {
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, ${JSON.stringify(text)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(70);
  };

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
    await sleep(90);
  };

  const pasteImageInRich = async (fileName = 'pasted-img.png') => {
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], ${JSON.stringify(fileName)}, { type: 'image/png' }));
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await sleep(220);
  };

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
      `document.querySelector('.rich-editor-prosemirror h1')?.textContent === 'S4 Fidelity Title'`
    );

    // -------------------------------------------------------------------------
    // [S4 1/6] WYSIWYG Fidelity Round-Trips: ED-01, ED-02, ED-05, ED-12, ED-13
    // -------------------------------------------------------------------------
    const domCheck1 = await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const codeLink = pm.querySelector('a[href="https://react.dev"] code');
      const strongCode = pm.querySelector('strong code');
      const emCode = pm.querySelector('em code');
      const strikeCode = pm.querySelector('s code, del code');
      const imgs = Array.from(pm.querySelectorAll('img:not(.ProseMirror-separator)')).map((img) => ({
        alt: img.getAttribute('alt'),
        origSrc: img.getAttribute('data-orig-src'),
      }));
      return {
        codeLinkText: codeLink?.textContent || '',
        strongCodeText: strongCode?.textContent || '',
        emCodeText: emCode?.textContent || '',
        strikeCodeText: strikeCode?.textContent || '',
        imgs,
      };
    })()`);
    assert.equal(domCheck1.codeLinkText, 'useState', 'ED-01: <a><code>useState</code></a> must survive TipTap parse');
    assert.equal(domCheck1.strongCodeText, 'bold', 'ED-01: <strong><code>bold</code></strong> must survive TipTap parse');
    assert.equal(domCheck1.emCodeText, 'ital', 'ED-01: <em><code>ital</code></em> must survive TipTap parse');
    assert.equal(domCheck1.strikeCodeText, 'strike', 'ED-01: <s><code>strike</code></s> must survive TipTap parse');
    assert.ok(
      domCheck1.imgs.some((i) => i.origSrc === './assets/测试/截图 1.png'),
      `ED-13: relative Chinese/spaced image origSrc must be decoded, got: ${JSON.stringify(domCheck1.imgs)}`
    );

    // Edit title in WYSIWYG to trigger real round-trip serialization, then switch to Source
    await evalJS(`(() => {
      const h1 = document.querySelector('.rich-editor-prosemirror h1');
      h1.textContent = 'S4 Fidelity Edited';
      h1.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(120);
    await switchToSource();
    const afterRoundtrip = await evalJS(`document.querySelector('.editor-textarea').value`);
    assert.ok(
      afterRoundtrip.includes('[`useState`](https://react.dev)'),
      `ED-01: inline code hyperlink must survive round-trip, got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('**`bold`** *`ital`* ~~`strike`~~'),
      `ED-01: emphasis around inline code must survive round-trip, got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('![photo \\[1\\]](<./assets/photo [1].png>)'),
      `ED-02: bracketed image alt must escape [ and ], got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('![foo\\\\](./assets/slash.png)'),
      `ED-02: trailing backslash alt must escape \\, got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('![截图](<./assets/测试/截图 1.png>)'),
      `ED-13: Chinese/spaced relative image path must stay decoded & wrapped, got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('![中文图](./assets/测试/图.png)') && !afterRoundtrip.includes('%E6%B5%8B'),
      `ED-13: Chinese relative image path must not be percent-encoded, got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('- Outer 1\n  - Inner A\n  - Inner B\n- Outer 2'),
      `ED-12: nested bullet list must stay tight, got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('1. Step 1\n   1. Sub 1\n   2. Sub 2\n2. Step 2'),
      `ED-12: nested ordered list must stay tight, got:\n${afterRoundtrip}`
    );
    assert.ok(
      afterRoundtrip.includes('- [ ] Parent task\n  - [x] Child done\n  - [ ] Child todo\n- [ ] Sibling task'),
      `ED-12: nested task list must stay tight, got:\n${afterRoundtrip}`
    );

    // ED-05: Open frontmatter-only file without trailing LF, type in WYSIWYG, check separator
    await evalJS(`window.__S4__.setNextOpenPath(${JSON.stringify(fmOnlyPath)})`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, bubbles: true }))`);
    await sleep(140);
    await switchToWysiwyg();
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      const p = pm.querySelector('p');
      const r = document.createRange();
      r.selectNodeContents(p);
      r.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.execCommand('insertText', false, 'Hello');
    })()`);
    await sleep(120);
    await switchToSource();
    const fmResult = await evalJS(`document.querySelector('.editor-textarea').value`);
    assert.equal(
      fmResult,
      '---\ntitle: Frontmatter Only\n---\n\nHello\n',
      `ED-05: body typed after LF-less frontmatter must not glue onto closing ---, got: ${JSON.stringify(fmResult)}`
    );
    console.log('PASS [S4 1/6] WYSIWYG fidelity round-trips (ED-01, ED-02, ED-05, ED-12, ED-13) verified');

    // -------------------------------------------------------------------------
    // [S4 2/6] WYSIWYG Autolink Guard (ED-06) & Empty-Selection Link Bar (ED-10)
    // -------------------------------------------------------------------------
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await sleep(100);
    await switchToWysiwyg();

    for (const word of ['Edit ', 'README.md ', 'app.py ', 'run.sh ', 'main.rs ']) {
      await evalJS(`(() => {
        const pm = document.querySelector('.rich-editor-prosemirror');
        pm.focus();
        document.execCommand('insertText', false, ${JSON.stringify(word)});
      })()`);
      await sleep(50);
    }
    const localAutoLinks = await evalJS(`Array.from(document.querySelectorAll('.rich-editor-prosemirror a')).map(a => a.getAttribute('href'))`);
    assert.deepEqual(
      localAutoLinks,
      [],
      `ED-06: local filenames README.md/app.py/run.sh/main.rs must NOT autolink, got: ${JSON.stringify(localAutoLinks)}`
    );

    for (const urlWord of ['https://example.com ', 'www.folio.dev ', 'mailto:test@example.com ']) {
      await evalJS(`(() => {
        const pm = document.querySelector('.rich-editor-prosemirror');
        pm.focus();
        document.execCommand('insertText', false, ${JSON.stringify(urlWord)});
      })()`);
      await sleep(50);
    }
    const realAutoLinks = await evalJS(`Array.from(document.querySelectorAll('.rich-editor-prosemirror a')).map(a => a.getAttribute('href'))`);
    assert.deepEqual(
      realAutoLinks,
      ['https://example.com', 'https://www.folio.dev', 'mailto:test@example.com'],
      `ED-06: real https://, www., and mailto: URLs must autolink with https defaultProtocol, got: ${JSON.stringify(realAutoLinks)}`
    );

    // ED-10: Empty collapsed cursor outside existing link -> open Link Bar -> Enter -> inserts linked text
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      document.execCommand('insertText', false, 'See ');
    })()`);
    await sleep(60);
    await evalJS(`document.querySelector('.rich-editor-pane .editor-tool-btn[title*="Link" i]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-link-input'))`);
    await evalJS(`(() => {
      const inp = document.querySelector('.editor-link-input');
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setVal.call(inp, 'https://react.dev');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(40);
    await evalJS(`(() => {
      const inp = document.querySelector('.editor-link-input');
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await until(win, `!document.querySelector('.editor-link-input')`);
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      document.execCommand('insertText', false, ' tail');
    })()`);
    await sleep(100);
    const emptyLinkCheck = await evalJS(`(() => {
      const links = Array.from(document.querySelectorAll('.rich-editor-prosemirror a')).map(a => ({
        href: a.getAttribute('href'),
        text: a.textContent,
      }));
      return {
        links,
        fullText: document.querySelector('.rich-editor-prosemirror')?.textContent || '',
      };
    })()`);
    assert.ok(
      emptyLinkCheck.links.some((l) => l.href === 'https://react.dev' && l.text === 'https://react.dev'),
      `ED-10: empty-selection Link Bar confirm must insert linked text, got: ${JSON.stringify(emptyLinkCheck)}`
    );
    assert.ok(
      emptyLinkCheck.fullText.includes('https://react.dev tail') &&
        !emptyLinkCheck.links.some((l) => l.text.includes('tail')),
      `ED-10: typing after inserted link must stay unlinked, got: ${JSON.stringify(emptyLinkCheck)}`
    );
    console.log('PASS [S4 2/6] WYSIWYG autolink filename guard (ED-06) & empty-selection Link Bar insert (ED-10) verified');

    // -------------------------------------------------------------------------
    // [S4 3/6] WYSIWYG Quick-Insert Safety & Container Escape: ED-03, ED-04, ED-07, ED-08
    // -------------------------------------------------------------------------
    // Switch back to saved fidelity tab for image paste (has dirPath)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await sleep(80);
    await switchToSource();
    await setSourceContent('# Container Escape Test\n\nPlain paragraph\n');
    await switchToWysiwyg();

    // ED-03: Insert table, check table button not `.active`, press Mod+Shift+T inside cell -> 2 top-level tables, 0 nested
    await evalJS(`(() => {
      const p = document.querySelector('.rich-editor-prosemirror p');
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      const r = document.createRange();
      r.selectNodeContents(p);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    })()`);
    await sleep(50);
    await pressInRich({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true });
    const inTableUi = await evalJS(`({
      tables: document.querySelectorAll('.rich-editor-prosemirror table').length,
      nested: document.querySelectorAll('.rich-editor-prosemirror table table').length,
      btnActive: document.querySelector('.rich-editor-pane [data-action="insert-table"]')?.classList.contains('active') || false,
      chips: document.querySelectorAll('.rich-editor-pane .editor-tool-chip').length,
    })`);
    assert.equal(inTableUi.tables, 1);
    assert.equal(inTableUi.btnActive, false, 'ED-03: insert-table button must not falsely look like active toggle');
    assert.ok(inTableUi.chips >= 4, 'ED-03: contextual table chips must remain visible inside table');

    // Press Mod+Shift+T while cursor is inside Table 1 cell -> must escape and insert Table 2 after Table 1!
    await pressInRich({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true });
    const afterSecondTable = await evalJS(`({
      tables: document.querySelectorAll('.rich-editor-prosemirror table').length,
      nested: document.querySelectorAll('.rich-editor-prosemirror table table').length,
    })`);
    assert.equal(afterSecondTable.tables, 2, 'ED-03: Mod+Shift+T inside table must insert a 2nd sibling table');
    assert.equal(afterSecondTable.nested, 0, 'ED-03: Mod+Shift+T inside table must NEVER nest <table> inside <td>');

    // Also test Mod+Shift+H (divider) inside Table 2 -> escapes after Table 2 cleanly
    await pressInRich({ key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true });
    const hrInTable = await evalJS(`({
      hrs: document.querySelectorAll('.rich-editor-prosemirror hr').length,
      hrInsideTable: document.querySelectorAll('.rich-editor-prosemirror table hr').length,
    })`);
    assert.equal(hrInTable.hrs, 1, 'ED-08: Mod+Shift+H inside table must insert divider');
    assert.equal(hrInTable.hrInsideTable, 0, 'ED-08: divider must escape outside table');

    // ED-04: Mod+Shift+C on paragraph containing $E=mc^2$, [!NOTE], [^1], <kbd>Ctrl</kbd>, \*, and soft break
    await switchToSource();
    await setSourceContent(
      String.raw`Formula $E=mc^2$ tag [!NOTE] ref[^1] key <kbd>Ctrl</kbd> esc \*` + '\nSecond line\n'
    );
    await switchToWysiwyg();
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const mathEl = pm.querySelector('code[data-markdown-source="inline"]');
      pm.focus();
      const r = document.createRange();
      r.setStart(mathEl.firstChild, 2);
      r.setEnd(mathEl.firstChild, 2);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await sleep(50);
    await pressInRich({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    const codeBlockCheck = await evalJS(`(() => {
      const code = document.querySelector('.rich-editor-prosemirror pre code');
      return code ? code.textContent : '';
    })()`);
    assert.ok(
      codeBlockCheck.includes('$E=mc^2$') &&
        codeBlockCheck.includes('[!NOTE]') &&
        codeBlockCheck.includes('[^1]') &&
        codeBlockCheck.includes('<kbd>Ctrl</kbd>') &&
        codeBlockCheck.includes('\\*') &&
        codeBlockCheck.includes('\nSecond line'),
      `ED-04: Mod+Shift+C must flatten inline source nodes & hardBreak into codeBlock, got: ${JSON.stringify(codeBlockCheck)}`
    );

    // Single Ctrl+Z must restore the original inline source nodes intact
    await pressInRich({ key: 'z', code: 'KeyZ', ctrlKey: true });
    const restoredInlines = await evalJS(`document.querySelectorAll('.rich-editor-prosemirror code[data-markdown-source="inline"]').length`);
    assert.ok(
      restoredInlines >= 4,
      `ED-04: single Ctrl+Z must restore original markdownSourceInline nodes, got count=${restoredInlines}`
    );

    // ED-08: (1) Mod+Shift+B inside list item & task item; (2) list/blockquote inside markdownSourceInline; (3) list/table/divider inside markdownSourceBlock
    await switchToSource();
    await setSourceContent(
      [
        '- Bullet item',
        '',
        '- [ ] Task item',
        '',
        'Inline $E=mc^2$ math',
        '',
        '$$',
        'x = 1',
        'y = 2',
        '$$',
        '',
        '```js',
        'const a = 1;',
        '```',
        '',
      ].join('\n')
    );
    await switchToWysiwyg();

    // (1a) Mod+Shift+B inside bullet list item -> converts cleanly to blockquote
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const liP = pm.querySelector('ul:not([data-type="taskList"]) li p');
      pm.focus();
      const r = document.createRange();
      r.setStart(liP.firstChild, 2);
      r.collapse(true);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await sleep(50);
    await pressInRich({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });
    const quotedBullet = await evalJS(`Array.from(document.querySelectorAll('.rich-editor-prosemirror blockquote')).some(b => b.textContent.includes('Bullet item'))`);
    assert.equal(quotedBullet, true, 'ED-08: Mod+Shift+B inside bullet list item must convert cleanly to blockquote');

    // (1b) Mod+Shift+B inside task item -> converts cleanly to blockquote
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const tP = pm.querySelector('li[data-type="taskItem"] p');
      pm.focus();
      const r = document.createRange();
      r.setStart(tP.firstChild, 2);
      r.collapse(true);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await sleep(50);
    await pressInRich({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });
    const quotedTask = await evalJS(`Array.from(document.querySelectorAll('.rich-editor-prosemirror blockquote')).some(b => b.textContent.includes('Task item'))`);
    assert.equal(quotedTask, true, 'ED-08: Mod+Shift+B inside task item must convert cleanly to blockquote');

    // (2) Inside markdownSourceInline ($E=mc^2$): Mod+Shift+8 (bullet), Mod+Shift+7 (ordered), Mod+Shift+9 (task), Mod+Shift+B (blockquote)
    const focusInlineMath = async () => {
      await evalJS(`(() => {
        const pm = document.querySelector('.rich-editor-prosemirror');
        const inline = pm.querySelector('code[data-markdown-source="inline"]');
        pm.focus();
        const r = document.createRange();
        r.setStart(inline.firstChild, 3);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        document.dispatchEvent(new Event('selectionchange'));
      })()`);
      await sleep(50);
    };
    await focusInlineMath();
    await pressInRich({ key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true });
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror ul:not([data-type="taskList"]) code[data-markdown-source="inline"]'))`),
      true,
      'ED-08: Mod+Shift+8 inside markdownSourceInline must toggle bulletList preserving inline math'
    );
    await focusInlineMath();
    await pressInRich({ key: '&', code: 'Digit7', ctrlKey: true, shiftKey: true });
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror ol code[data-markdown-source="inline"]'))`),
      true,
      'ED-08: Mod+Shift+7 inside markdownSourceInline must convert to orderedList preserving inline math'
    );
    await focusInlineMath();
    await pressInRich({ key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true });
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror ul[data-type="taskList"] code[data-markdown-source="inline"]'))`),
      true,
      'ED-08: Mod+Shift+9 inside markdownSourceInline must convert to taskList preserving inline math'
    );
    await focusInlineMath();
    await pressInRich({ key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });
    assert.equal(
      await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror blockquote code[data-markdown-source="inline"]'))`),
      true,
      'ED-08: Mod+Shift+B inside markdownSourceInline inside taskItem must wrap in blockquote preserving inline math'
    );

    // (3) Inside markdownSourceBlock ($$...$$): list, table, divider must NEVER flatten or split $$...$$!
    const focusMathBlock = async () => {
      await evalJS(`(() => {
        const pm = document.querySelector('.rich-editor-prosemirror');
        const mb = pm.querySelector('pre[data-markdown-source="block"]');
        pm.focus();
        const r = document.createRange();
        r.setStart(mb.firstChild, 4);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        document.dispatchEvent(new Event('selectionchange'));
      })()`);
      await sleep(50);
    };
    await focusMathBlock();
    await pressInRich({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    await focusMathBlock();
    await pressInRich({ key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true });
    await focusMathBlock();
    await pressInRich({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true });
    await focusMathBlock();
    await pressInRich({ key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true });
    const mathBlockIntact = await evalJS(`(() => {
      const mbs = Array.from(document.querySelectorAll('.rich-editor-prosemirror pre[data-markdown-source="block"]'));
      return {
        count: mbs.length,
        text: mbs[0]?.textContent || '',
        hasTable: Boolean(document.querySelector('.rich-editor-prosemirror table')),
        hasHr: Boolean(document.querySelector('.rich-editor-prosemirror hr')),
      };
    })()`);
    assert.equal(mathBlockIntact.count, 1, 'ED-08: markdownSourceBlock must never be split or destroyed');
    assert.equal(mathBlockIntact.text, '$$\nx = 1\ny = 2\n$$', 'ED-08: $$...$$ content must remain verbatim');
    assert.equal(mathBlockIntact.hasTable, true, 'ED-08: table inserted from inside $$...$$ must escape cleanly');
    assert.equal(mathBlockIntact.hasHr, true, 'ED-08: divider inserted from inside $$...$$ must escape cleanly');

    // (4) ED-07 + UB-02 #3: Pasting image inside codeBlock, markdownSourceBlock, and markdownSourceInline
    //     must escape container cleanly AND place caret right after image so typing appends after image!
    await evalJS(`window.__S4__.resetImages()`);
    // Save this draft first so paste succeeds immediately without prompt confusion, or confirmSaveBeforeImage=true handles it!
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const codeEl = Array.from(pm.querySelectorAll('pre:not([data-markdown-source]) code')).find(c => c.textContent.includes('const a = 1;'));
      pm.focus();
      const r = document.createRange();
      r.setStart(codeEl.firstChild, 5);
      r.collapse(true);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await sleep(40);
    await pasteImageInRich('after-code.png');
    await evalJS(`document.execCommand('insertText', false, 'AFTER_CODE_IMG')`);
    await sleep(80);

    await focusMathBlock();
    await pasteImageInRich('after-math.png');

    await focusInlineMath();
    await pasteImageInRich('after-inline.png');

    const imgEscapeCheck = await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const codeBlocks = Array.from(pm.querySelectorAll('pre:not([data-markdown-source]) code')).map(c => c.textContent.trim());
      const mathBlocks = Array.from(pm.querySelectorAll('pre[data-markdown-source="block"]')).map(m => m.textContent);
      const inlineMaths = Array.from(pm.querySelectorAll('code[data-markdown-source="inline"]')).map(m => m.textContent);
      const imgs = Array.from(pm.querySelectorAll('img:not(.ProseMirror-separator)')).map(i => i.getAttribute('data-orig-src'));
      const imgInCode = pm.querySelectorAll('pre img:not(.ProseMirror-separator), code img:not(.ProseMirror-separator)').length;
      const afterCodeText = Array.from(pm.querySelectorAll('p')).find(p => p.textContent.includes('AFTER_CODE_IMG'))?.innerHTML || '';
      return { codeBlocks, mathBlocks, inlineMaths, imgs, imgInCode, afterCodeText };
    })()`);
    assert.deepEqual(
      imgEscapeCheck.codeBlocks.filter(Boolean),
      ['const a = 1;'],
      'ED-07: codeBlock must NOT be split when pasting image'
    );
    assert.deepEqual(imgEscapeCheck.mathBlocks, ['$$\nx = 1\ny = 2\n$$'], 'ED-07: $$...$$ must NOT be split when pasting image');
    assert.deepEqual(imgEscapeCheck.inlineMaths, ['$E=mc^2$'], 'ED-07: $E=mc^2$ must NOT be split when pasting image');
    assert.equal(imgEscapeCheck.imgInCode, 0, 'ED-07: zero images allowed inside <pre> or <code>');
    assert.equal(
      imgEscapeCheck.imgs.length,
      3,
      `ED-07: all 3 pasted images must be inserted cleanly, got: ${JSON.stringify(imgEscapeCheck.imgs)}`
    );
    assert.ok(
      imgEscapeCheck.afterCodeText.includes('<img') && imgEscapeCheck.afterCodeText.includes('AFTER_CODE_IMG'),
      `UB-02 #3: typing after pasted image must continue right after image (not pos 1), got: ${imgEscapeCheck.afterCodeText}`
    );
    console.log('PASS [S4 3/6] WYSIWYG container escapes & lossless codeBlock/image insert (ED-03, ED-04, ED-07, ED-08) verified');

    // -------------------------------------------------------------------------
    // [S4 4/6] WYSIWYG FindBar: Inline-Source (ED-09), Unicode İ (ED-15), Scroll Guard (UB-02 #5)
    // -------------------------------------------------------------------------
    const fillerParas = Array.from(
      { length: 36 },
      (_, i) => `Long filler paragraph ${i + 1}: verifying WYSIWYG viewport stays steady when editing last find match.`
    ).join('\n\n');
    const findDoc = [
      'Top needle match and İstanbul needle offset test.',
      '',
      'Inline math $alpha + beta$ and footnote[^fn1] and key <kbd>Ctrl</kbd> and escaped foo\\_bar.',
      '',
      '> [!NOTE]',
      '> Callout body line',
      '',
      fillerParas,
      '',
      'Bottom last needle target here.',
      '',
    ].join('\n');

    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await sleep(80);
    await switchToSource();
    await setSourceContent(findDoc);
    await switchToWysiwyg();

    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);

    const setFindQuery = async (q) => {
      await evalJS(`(() => {
        const inp = document.querySelector('.find-input');
        inp.focus();
        const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setVal.call(inp, ${JSON.stringify(q)});
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(80);
    };

    for (const [term, desc] of [
      ['alpha', 'inline math $alpha + beta$'],
      ['NOTE', 'Callout tag [!NOTE]'],
      ['fn1', 'footnote [^fn1]'],
      ['kbd', 'inline HTML <kbd>'],
      ['\\_', 'escaped text foo\\_bar'],
    ]) {
      await setFindQuery(term);
      const hitInfo = await evalJS(`(() => {
        const hits = Array.from(document.querySelectorAll('.rich-editor-prosemirror mark.folio-find-hit'));
        const insideInline = hits.some(h => Boolean(h.closest('code[data-markdown-source="inline"]')));
        return { count: hits.length, texts: hits.map(h => h.textContent), insideInline };
      })()`);
      assert.ok(
        hitInfo.count >= 1 && hitInfo.insideInline,
        `ED-09: FindBar must highlight "${term}" inside ${desc}, got: ${JSON.stringify(hitInfo)}`
      );
    }

    // ED-15: Search "needle" in doc containing "İstanbul needle" -> every highlight must be exact "needle"
    await setFindQuery('needle');
    const unicodeHits = await evalJS(`Array.from(document.querySelectorAll('.rich-editor-prosemirror mark.folio-find-hit')).map(h => h.textContent)`);
    assert.deepEqual(
      unicodeHits,
      ['needle', 'needle', 'needle'],
      `ED-15: Turkish İ must never shift WYSIWYG find highlights, got: ${JSON.stringify(unicodeHits)}`
    );

    // UB-02 #5: Navigate to the 3rd (last) "needle" at bottom of long doc, focus WYSIWYG, delete it ->
    // scrollTop must NOT yank back up to match #1/#2 at the top!
    await evalJS(`(() => {
      const prevBtn = document.querySelectorAll('.find-bar button')[0];
      prevBtn?.click(); // wraps 0 -> last match (index 2)
    })()`);
    await sleep(450);
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const lastP = Array.from(pm.querySelectorAll('p')).find(p => p.textContent.includes('Bottom last needle'));
      const scroller = document.querySelector('.rich-editor-scroll');
      pm.focus();
      const hit = lastP.querySelector('mark.folio-find-hit') || lastP;
      const r = document.createRange();
      r.selectNodeContents(hit);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
    })()`);
    await sleep(80);
    const scrollBeforeEditLast = await evalJS(`document.querySelector('.rich-editor-scroll').scrollTop`);
    assert.ok(scrollBeforeEditLast > 400, `Expected scrolled bottom viewport, got ${scrollBeforeEditLast}`);

    await evalJS(`document.execCommand('insertText', false, 'EDITED')`);
    await sleep(300);
    const scrollAfterEditLast = await evalJS(`document.querySelector('.rich-editor-scroll').scrollTop`);
    assert.ok(
      Math.abs(scrollAfterEditLast - scrollBeforeEditLast) < 80,
      `UB-02 #5: editing last FindBar match in WYSIWYG must not yank scrollTop back to match #1 (before=${scrollBeforeEditLast}, after=${scrollAfterEditLast})`
    );

    // Close FindBar
    await evalJS(`Array.from(document.querySelectorAll('.find-bar button')).pop()?.click()`);
    await until(win, `!document.querySelector('.find-input')`);
    console.log('PASS [S4 4/6] WYSIWYG FindBar inline-source (ED-09), Unicode İ (ED-15), and typing scroll guard (UB-02 #5) verified');

    // -------------------------------------------------------------------------
    // [S4 5/6] WYSIWYG Caret / Jump-Back Suite: ED-11, UB-02 #1, #2, #3, #4
    // -------------------------------------------------------------------------
    // 5a: ED-11 + UB-02 #1: Unsaved draft -> place caret at VERY END -> click toolbar Insert Image ->
    //     Save As changes dirPath from null to workDir -> image MUST land at the END (not pos 1!)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await sleep(80);
    await switchToSource();
    await setSourceContent('First paragraph top.\n\nSecond paragraph middle.\n\nThird paragraph tail.');
    await switchToWysiwyg();
    await evalJS(`window.__S4__.resetImages()`);

    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const ps = pm.querySelectorAll('p');
      const lastP = ps[ps.length - 1];
      pm.focus();
      const r = document.createRange();
      r.selectNodeContents(lastP);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await sleep(80);
    await evalJS(`document.querySelector('.rich-editor-pane [data-action="insert-image"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror img:not(.ProseMirror-separator)'))`);
    await sleep(100);
    await evalJS(`document.execCommand('insertText', false, ' TAIL_AFTER_PICK')`);
    await sleep(100);

    const pickOrderCheck = await evalJS(`(() => {
      const ps = Array.from(document.querySelectorAll('.rich-editor-prosemirror p'));
      return {
        firstHasImg: Boolean(ps[0]?.querySelector('img:not(.ProseMirror-separator)')),
        lastHasImg: Boolean(ps[ps.length - 1]?.querySelector('img:not(.ProseMirror-separator)')),
        lastText: ps[ps.length - 1]?.textContent || '',
      };
    })()`);
    assert.equal(pickOrderCheck.firstHasImg, false, 'ED-11: picked image after Save As must NOT jump to paragraph 1');
    assert.equal(pickOrderCheck.lastHasImg, true, 'ED-11: picked image after Save As must stay at captured end position');
    assert.ok(
      pickOrderCheck.lastText.includes('TAIL_AFTER_PICK'),
      `UB-02 #3: typing after picked image must append at end, got: ${pickOrderCheck.lastText}`
    );

    // 5b: UB-02 #1 (with relative image present!): Save As changes dirPath -> triggers EditorState rebuild ->
    //     caret must stay near the end (NOT reset to pos 1!)
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const ps = pm.querySelectorAll('p');
      const lastP = ps[ps.length - 1];
      pm.focus();
      const r = document.createRange();
      r.selectNodeContents(lastP);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await sleep(60);
    const saveAsBefore = await evalJS(`window.__S4__.getState().saveAsCounter`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `window.__S4__.getState().saveAsCounter > ${saveAsBefore}`);
    await sleep(120);
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      document.execCommand('insertText', false, '_SAVED_AS_TAIL');
    })()`);
    await sleep(100);
    const afterSaveAsRebuild = await evalJS(`(() => {
      const ps = Array.from(document.querySelectorAll('.rich-editor-prosemirror p'));
      return {
        first: ps[0]?.textContent || '',
        last: ps[ps.length - 1]?.textContent || '',
      };
    })()`);
    assert.equal(
      afterSaveAsRebuild.first.includes('_SAVED_AS_TAIL'),
      false,
      `UB-02 #1: Save As rebuild with relative images must NOT reset caret to pos 1 (first=${afterSaveAsRebuild.first})`
    );
    assert.ok(
      afterSaveAsRebuild.last.includes('_SAVED_AS_TAIL'),
      `UB-02 #1: Save As rebuild must preserve end caret position (last=${afterSaveAsRebuild.last})`
    );

    // 5b-2: UB-02 #1 non-empty range selection across structural block boundary during same-tab rebuild
    // (both Save As AND external structural reload shrinking onto <hr> boundaries) must use
    // TextSelection.between so ProseMirror never warns about non-inline endpoints.
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const ps = pm.querySelectorAll('p');
      pm.focus();
      const r = document.createRange();
      r.setStart(ps[0].firstChild, 0);
      r.setEnd(ps[ps.length - 1], ps[ps.length - 1].childNodes.length);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await sleep(60);
    const saveAsBeforeRange = await evalJS(`window.__S4__.getState().saveAsCounter`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, shiftKey: true, bubbles: true }))`);
    await until(win, `window.__S4__.getState().saveAsCounter > ${saveAsBeforeRange}`);
    await sleep(120);
    const rangeAfterRebuild = await evalJS(`window.getSelection()?.toString() || ''`);
    assert.ok(
      rangeAfterRebuild.includes('First paragraph top.') && rangeAfterRebuild.includes('_SAVED_AS_TAIL'),
      `UB-02 #1: non-empty range selection must remain valid across same-tab Save As rebuild, got: ${JSON.stringify(rangeAfterRebuild)}`
    );

    // Also trigger an external clean reload onto a shorter document bounded by <hr> blocks while
    // holding a wide non-empty range selection -> old anchor/head clamp directly onto block boundaries!
    const lastSavedFilePath = await evalJS(`(() => {
      const w = window.__S4__.getState().writes;
      return w[w.length - 1]?.filePath || '';
    })()`);
    assert.ok(lastSavedFilePath, 'Expected saved filePath for external structural rebuild check');
    await evalJS(`window.__S4__.emitExternalChange(${JSON.stringify(lastSavedFilePath)}, '---\\n\\nShort rebuilt line\\n\\n---\\n')`);
    await until(win, `document.querySelector('.rich-editor-prosemirror')?.textContent?.includes('Short rebuilt line')`);
    await sleep(80);
    const rangeSelectionWarnings = consoleWarnings.filter((m) =>
      /TextSelection endpoint not pointing into a node with inline content/i.test(m)
    );
    assert.deepEqual(
      rangeSelectionWarnings,
      [],
      `UB-02 #1: same-tab rebuild with non-empty range selection must never produce invalid non-inline TextSelection warnings, got: ${JSON.stringify(rangeSelectionWarnings)}`
    );
    // Restore original multi-paragraph text for 5c fast typing test
    await evalJS(`window.__S4__.emitExternalChange(${JSON.stringify(lastSavedFilePath)}, 'First paragraph top.\\n\\nSecond paragraph middle.\\n\\nThird paragraph tail.\\n')`);
    await until(win, `document.querySelector('.rich-editor-prosemirror')?.textContent?.includes('Third paragraph tail.')`);
    await sleep(60);

    // 5c: UB-02 #2 (FIFO pendingEmittedRef): Fast typing + immediate Ctrl+S flush must not revert text or reset caret to pos 1
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const ps = pm.querySelectorAll('p');
      const lastP = ps[ps.length - 1];
      pm.focus();
      const r = document.createRange();
      r.selectNodeContents(lastP);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.execCommand('insertText', false, '_FAST1');
    })()`);
    await sleep(65); // let first debounce fire
    await evalJS(`(() => {
      document.execCommand('insertText', false, '_FAST2');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
      document.execCommand('insertText', false, '_FAST3');
    })()`);
    await sleep(180);
    const fastFlushCheck = await evalJS(`(() => {
      const ps = Array.from(document.querySelectorAll('.rich-editor-prosemirror p'));
      return {
        first: ps[0]?.textContent || '',
        last: ps[ps.length - 1]?.textContent || '',
      };
    })()`);
    assert.ok(
      fastFlushCheck.last.includes('_FAST1_FAST2_FAST3') && !fastFlushCheck.first.includes('_FAST'),
      `UB-02 #2: fast typing + Ctrl+S flush must preserve all edits and end caret, got: ${JSON.stringify(fastFlushCheck)}`
    );

    // 5d: UB-02 #4 (TaskItem off-screen checkbox click): Caret at top -> scroll to bottom -> click checkbox ->
    //     scrollTop stays at bottom AND typing goes into clicked bottom task item (NOT top line!)
    const longTaskDoc = [
      'TOP_ANCHOR_LINE',
      '',
      ...Array.from({ length: 34 }, (_, i) => `Spacer paragraph ${i + 1} pushing task list well below fold.`),
      '',
      '- [ ] BOTTOM_TASK_ITEM',
      '',
    ].join('\n');
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await sleep(80);
    await switchToSource();
    await setSourceContent(longTaskDoc);
    await switchToWysiwyg();

    // Place caret at top paragraph, then scroll scroller all the way to bottom
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const topP = pm.querySelector('p');
      pm.focus();
      const r = document.createRange();
      r.setStart(topP.firstChild, 0);
      r.collapse(true);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
      const scroller = document.querySelector('.rich-editor-scroll');
      scroller.scrollTop = scroller.scrollHeight;
    })()`);
    await sleep(100);
    const scrollBeforeCheck = await evalJS(`document.querySelector('.rich-editor-scroll').scrollTop`);
    assert.ok(scrollBeforeCheck > 400, `Expected bottom scroll before checkbox click, got ${scrollBeforeCheck}`);

    await evalJS(`(() => {
      const cb = document.querySelector('.rich-editor-prosemirror li[data-type="taskItem"] input[type="checkbox"]');
      cb.click();
    })()`);
    await sleep(100);
    await evalJS(`document.execCommand('insertText', false, '_TYPED_HERE')`);
    await sleep(100);

    const taskClickCheck = await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      const topP = pm.querySelector('p')?.textContent || '';
      const taskLi = pm.querySelector('li[data-type="taskItem"]');
      return {
        scrollTop: document.querySelector('.rich-editor-scroll').scrollTop,
        checked: Boolean(taskLi?.querySelector('input[type="checkbox"]')?.checked),
        topText: topP,
        taskText: taskLi?.textContent || '',
      };
    })()`);
    assert.equal(taskClickCheck.checked, true, 'UB-02 #4: bottom task checkbox must toggle checked');
    assert.ok(
      Math.abs(taskClickCheck.scrollTop - scrollBeforeCheck) < 120,
      `UB-02 #4: clicking bottom task checkbox must not jump scrollTop back to top (before=${scrollBeforeCheck}, after=${taskClickCheck.scrollTop})`
    );
    assert.equal(
      taskClickCheck.topText.includes('_TYPED_HERE'),
      false,
      `UB-02 #4: typing after bottom checkbox click must NOT write into top off-screen line (top=${taskClickCheck.topText})`
    );
    assert.ok(
      taskClickCheck.taskText.includes('BOTTOM_TASK_ITEM_TYPED_HERE'),
      `UB-02 #4: typing after bottom checkbox click must write into clicked task item, got: ${taskClickCheck.taskText}`
    );
    console.log('PASS [S4 5/6] WYSIWYG caret stability suite (ED-11, UB-02 #1/#2/#3/#4) verified');

    // -------------------------------------------------------------------------
    // [S4 6/6] Source Editor Suite: ED-14, ED-15, UB-02 Source
    // -------------------------------------------------------------------------
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await sleep(80);
    await switchToSource();

    // ED-14: Shift+Tab with selection ending inside last line's leading spaces must NEVER pull selectionEnd backward across \n
    await setSourceContent('    line1\n    line2');
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.setSelectionRange(0, 11); // "    line1\\n "
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(60);
    const outdent1 = await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd };
    })()`);
    assert.equal(outdent1.value, '  line1\n  line2', 'ED-14: Shift+Tab must outdent both lines');
    assert.equal(
      outdent1.end,
      8,
      `ED-14: selectionEnd must clamp to newLastLineStart (8) and never pull back across \\n to 7, got ${outdent1.end}`
    );

    // Repeated Shift+Tab with selection ending at 3rd space of line 2 (0, 13): both presses outdent BOTH lines and stay >= newLastLineStart
    await setSourceContent('    line1\n    line2');
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.setSelectionRange(0, 13);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(50);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(60);
    const outdent2 = await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd };
    })()`);
    assert.equal(outdent2.value, 'line1\nline2', 'ED-14: repeated Shift+Tab must outdent both lines completely');
    assert.equal(outdent2.end, 6, `ED-14: 2nd Shift+Tab selectionEnd must stay at newLastLineStart (6), got ${outdent2.end}`);

    // ED-15: Solo Source FindBar with Turkish İ must select exact "needle" (offset 9..15, not 10..16!)
    await setSourceContent('İstanbul needle tail');
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await setFindQuery('needle');
    const sourceFindSel = await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      return {
        start: ta.selectionStart,
        end: ta.selectionEnd,
        selected: ta.value.slice(ta.selectionStart, ta.selectionEnd),
      };
    })()`);
    assert.equal(sourceFindSel.start, 9, `ED-15: expected exact start offset 9 after İ, got ${sourceFindSel.start}`);
    assert.equal(sourceFindSel.end, 15, `ED-15: expected exact end offset 15 after İ, got ${sourceFindSel.end}`);
    assert.equal(sourceFindSel.selected, 'needle', `ED-15: expected exact "needle", got ${JSON.stringify(sourceFindSel.selected)}`);
    await evalJS(`Array.from(document.querySelectorAll('.find-bar button')).pop()?.click()`);
    await until(win, `!document.querySelector('.find-input')`);

    // UB-02 Source: Batched no-op selection transition + mousedown/select/blur must NEVER leave stale pendingSelectionRef armed
    await setSourceContent('Alpha top line\nBeta middle line\nGamma bottom line');
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      // Trigger Ctrl+B wrap then immediately Ctrl+Z in the same tick (batched value round-trip back to same string)
      ta.setSelectionRange(0, 5);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(60);
    // Now click at the end (mousedown + select) and type a character -> caret MUST stay at the end!
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      ta.focus();
      const endPos = ta.value.length;
      ta.setSelectionRange(endPos, endPos);
      ta.dispatchEvent(new Event('select', { bubbles: true }));
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, ta.value + '!');
      ta.setSelectionRange(endPos + 1, endPos + 1);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);
    const sourceUb02 = await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd };
    })()`);
    assert.ok(sourceUb02.value.endsWith('Gamma bottom line!'), `UB-02 Source: edit must stay at end, got: ${sourceUb02.value}`);
    assert.equal(
      sourceUb02.start,
      sourceUb02.value.length,
      `UB-02 Source: caret must stay at end (${sourceUb02.value.length}), never snap back to old pendingSelectionRef (${sourceUb02.start})`
    );
    console.log('PASS [S4 6/6] Source editor Shift+Tab clamp (ED-14), Unicode FindBar (ED-15), and selection stability (UB-02) verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
};
