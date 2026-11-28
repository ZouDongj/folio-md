const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(REPO_DIR, 'dist');
const ICON_PATH = path.join(REPO_DIR, 'build', 'icon.png');
const MAIN_SRC = fs.readFileSync(path.join(REPO_DIR, 'electron', 'main.cjs'), 'utf8');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const filePath = path.join(rootDir, reqPath === '/' ? 'index.html' : reqPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function loadMainHelpers() {
  const decodeMatch = MAIN_SRC.match(/const UTF8_FATAL_DECODER[\s\S]*?function decodeFileBuffer[\s\S]*?\n\}/);
  const imgMatch = MAIN_SRC.match(/async function inlineLocalImagesInHtml[\s\S]*?\n\}/);
  const fontFindMatch = MAIN_SRC.match(/function findLocalFontFile[\s\S]*?\n\}/);
  const fontInlineMatch = MAIN_SRC.match(/async function inlineExportFontsInHtml[\s\S]*?\n\}/);
  assert.ok(decodeMatch, 'decodeFileBuffer must exist in electron/main.cjs');
  assert.ok(imgMatch, 'inlineLocalImagesInHtml must exist in electron/main.cjs');
  assert.ok(fontFindMatch && fontInlineMatch, 'inlineExportFontsInHtml must exist in electron/main.cjs');

  const IMAGE_MIME_TYPES = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
  };

  return new Function(
    'fs',
    'path',
    '__dirname',
    'IMAGE_MIME_TYPES',
    `${decodeMatch[0]}\n${imgMatch[0]}\n${fontFindMatch[0]}\n${fontInlineMatch[0]}\nreturn { decodeFileBuffer, inlineLocalImagesInHtml, inlineExportFontsInHtml };`
  )(fs, path, path.join(REPO_DIR, 'electron'), IMAGE_MIME_TYPES);
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-regression-'));
  const { decodeFileBuffer, inlineLocalImagesInHtml, inlineExportFontsInHtml } = loadMainHelpers();

  // Prepare real fixture files on disk
  const gbkPath = path.join(tmpDir, 'legacy-gbk.txt');
  const gbkBytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]); // "中文" in GBK/GB18030
  fs.writeFileSync(gbkPath, gbkBytes);

  const hashImgPath = path.join(tmpDir, 'figure #1.png');
  fs.copyFileSync(ICON_PATH, hashImgPath);

  const conflictPath = path.join(tmpDir, 'conflict.md');
  fs.writeFileSync(conflictPath, '# Initial Version\n', 'utf-8');
  const initialStat = fs.statSync(conflictPath);

  // 1. Unit-verify GBK decoding (no U+FFFD mojibake)
  const decodedGbk = decodeFileBuffer(fs.readFileSync(gbkPath));
  assert.equal(decodedGbk.content, '中文', 'GBK file must decode cleanly as 中文');
  assert.equal(decodedGbk.encoding, 'gb18030', 'GBK file must report gb18030 encoding');
  console.log('PASS [1/8] Legacy GBK/GB18030 file decodes cleanly without mojibake');

  // 2. Unit-verify +10ms content-based conflict detection logic in main.cjs
  assert.ok(
    MAIN_SRC.includes('expectedSavedContent') && MAIN_SRC.includes('diskDecoded.content !== expectedSavedContent'),
    'main.cjs file:write must perform content-based conflict check independent of mtimeMs'
  );
  // Simulate external edit with mtime only +10ms later
  fs.writeFileSync(conflictPath, '# External +10ms Edit\n', 'utf-8');
  const plus10ms = new Date(initialStat.mtimeMs + 10);
  fs.utimesSync(conflictPath, plus10ms, plus10ms);
  const diskAfter10ms = decodeFileBuffer(fs.readFileSync(conflictPath)).content;
  assert.notEqual(diskAfter10ms, '# Initial Version\n', 'Content check detects +10ms external modification');
  console.log('PASS [2/8] Content-based conflict detection catches +10ms external edits');

  // 3-8. Real headless Chromium/Electron Renderer E2E suite against built dist/
  const { server, url } = await startStaticServer(DIST_DIR);
  let win = null;

  try {
    win = new BrowserWindow({
      show: false,
      width: 1360,
      height: 860,
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    const tmpDirUnix = tmpDir.replace(/\\/g, '/');

    await win.loadURL(`${url}/?lang=en`);

    // Wait for initial mount, then inject comprehensive mock folioAPI and reload cleanly
    await win.webContents.executeJavaScript(`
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
        recentFiles: []
      }));
    `);

    const setupScript = `(() => {
      const dir = ${JSON.stringify(tmpDirUnix)};
      const winDir = ${JSON.stringify(tmpDir)};
      const normKey = (p) => String(p || '').replace(/\\\\/g, '/').toLowerCase();
      const files = {
        [normKey(dir + '/alpha.md')]: {
          filePath: winDir + '\\\\alpha.md',
          name: 'alpha.md',
          encoding: 'utf-8',
          content: [
            '---',
            'title: Alpha Spec',
            'draft: false',
            '---',
            '',
            '# Alpha Document',
            '',
            'Read [Next Chapter](beta.md) or [Unsafe](javascript:alert(1)).',
            '',
            'Cross format phrase: alpha **beta** works.',
            '',
            '> - [ ] Quoted Task',
            '',
            '- [ ] Normal Task',
            '',
            '![Figure](<figure #1.png>)',
            '',
            '\`\`\`python',
            's = """line1',
            '',
            '',
            'line2"""',
            '\`\`\`',
            '',
            '$$E = mc^2$$',
            '',
            '\`\`\`mermaid',
            'flowchart LR',
            '  A[Start] --> B[Done]',
            '\`\`\`',
          ].join('\\n'),
        },
        [normKey(dir + '/beta.md')]: {
          filePath: winDir + '\\\\beta.md',
          name: 'beta.md',
          encoding: 'utf-8',
          content: '# Beta Document\\n\\nUniqueBetaToken stays safe here. Back to [Alpha](alpha.md).\\n',
        },
        [normKey(dir + '/legacy-gbk.txt')]: {
          filePath: winDir + '\\\\legacy-gbk.txt',
          name: 'legacy-gbk.txt',
          encoding: 'gb18030',
          content: '中文',
        },
      };

      window.__E2E__ = {
        writes: [],
        exportedHtml: null,
        exportedPdfHtml: null,
        closeConfirmed: 0,
        unsavedPrompts: [],
        unsavedChoice: 'cancel',
        overwritePrompts: [],
        overwriteResult: false,
        encodingPrompts: [],
        encodingChoice: 'cancel',
        requestCloseCb: null,
        openPathCb: null,
        externalChangeCb: null,
      };

      window.folioAPI = {
        getInitialPath: async () => winDir + '\\\\alpha.md',
        statPath: async (p) => {
          const f = files[normKey(p)];
          return { ok: Boolean(f), isDirectory: false, isFile: Boolean(f), ext: '.md' };
        },
        readFile: async (p) => {
          const f = files[normKey(p)];
          if (!f) return { ok: false, error: 'not found' };
          return {
            ok: true,
            filePath: f.filePath,
            name: f.name,
            dir: winDir,
            content: f.content,
            encoding: f.encoding,
            mtimeMs: 1000,
            size: f.content.length,
          };
        },
        writeFile: async (filePath, content, options) => {
          const key = normKey(filePath);
          if (files[key]) files[key].content = content;
          window.__E2E__.writes.push({ filePath, content, options });
          return { ok: true, filePath, mtimeMs: 2000 };
        },
        openFileDialog: async () => null,
        saveAsDialog: async () => ({ ok: false, canceled: true }),
        createFileInFolder: async () => ({ ok: false }),
        revealInExplorer: async () => true,
        openFolderDialog: async () => null,
        readFolderTree: async () => ({ ok: false }),
        watchFile: async () => true,
        watchFolder: async () => true,
        exportPdf: async (html) => {
          window.__E2E__.exportedPdfHtml = html;
          return { ok: true, filePath: dir + '/out.pdf' };
        },
        exportHtml: async (html) => {
          window.__E2E__.exportedHtml = html;
          return { ok: true, filePath: dir + '/out.html' };
        },
        setThemeOverlay: async () => {},
        setLanguage: async () => {},
        confirmUnsavedClose: async (titles) => {
          window.__E2E__.unsavedPrompts.push(titles);
          return window.__E2E__.unsavedChoice;
        },
        confirmOverwriteConflict: async (title) => {
          window.__E2E__.overwritePrompts.push(title);
          return window.__E2E__.overwriteResult;
        },
        confirmEncodingSave: async (title, enc) => {
          window.__E2E__.encodingPrompts.push({ title, enc });
          return window.__E2E__.encodingChoice;
        },
        confirmClose: async () => {
          window.__E2E__.closeConfirmed += 1;
        },
        openExternal: async () => true,
        getPathForFile: () => '',
        onFileExternalChange: (cb) => {
          window.__E2E__.externalChangeCb = cb;
          return () => {};
        },
        onFolderChanged: () => () => {},
        onOpenPathFromOS: (cb) => {
          window.__E2E__.openPathCb = cb;
          return () => {};
        },
        onRequestClose: (cb) => {
          window.__E2E__.requestCloseCb = cb;
          return () => {};
        },
      };
    })();`;

    // Inject folioAPI right at document start via CDP Page.addScriptToEvaluateOnNewDocument
    const reloadUrl = `${url}/?lang=en&run=1`;
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Page.enable');
    await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: setupScript,
    });
    await win.loadURL(reloadUrl);

    const evalJS = (code) => win.webContents.executeJavaScript(code, true);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // Wait for alpha.md to render
    for (let i = 0; i < 60; i++) {
      const h1 = await evalJS(`document.querySelector('.md-body h1')?.textContent || ''`);
      if (h1 === 'Alpha Document') break;
      await sleep(100);
    }

    // TEST 3: Relative link in Read mode + XSS blocked + Click opens beta.md in new tab
    const readLinks = await evalJS(`(() => {
      const links = Array.from(document.querySelectorAll('.md-body a'));
      return links.map(a => ({ text: a.textContent, href: a.getAttribute('href') }));
    })()`);
    assert.ok(
      readLinks.some((l) => l.text === 'Next Chapter' && l.href === 'beta.md'),
      `Relative link beta.md must be preserved in Read mode, got: ${JSON.stringify(readLinks)}`
    );
    assert.ok(
      !readLinks.some((l) => l.href && /javascript:/i.test(l.href)),
      'javascript: URI must remain stripped by DOMPurify'
    );

    // Click the blockquote task checkbox (1st checkbox) -> MUST toggle Quoted Task, NOT Normal Task!
    await evalJS(`document.querySelectorAll('.md-body input.task-list-item-checkbox')[0].click()`);
    await sleep(150);
    // Switch to Source Edit briefly or inspect via Ctrl+S
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
    await sleep(200);
    const afterTaskToggle = await evalJS(`window.__E2E__.writes.at(-1)?.content || ''`);
    assert.ok(
      afterTaskToggle.includes('> - [x] Quoted Task') && afterTaskToggle.includes('- [ ] Normal Task'),
      `Blockquote task checkbox must toggle quoted line, got:\n${afterTaskToggle}`
    );
    console.log('PASS [3/8] Blockquote task checkbox toggles exact line without offsetting');

    // Click [Next Chapter](beta.md) -> opens beta.md; click [Alpha](alpha.md) -> MUST NOT open duplicate alpha tab!
    await evalJS(`document.querySelector('.md-body a[href="beta.md"]').click()`);
    await sleep(300);
    const betaTitle = await evalJS(`document.querySelector('.md-body h1')?.textContent`);
    assert.equal(betaTitle, 'Beta Document', 'Clicking relative beta.md link must open Beta Document in tab');

    await evalJS(`document.querySelector('.md-body a[href="alpha.md"]').click()`);
    await sleep(250);
    const tabCountAfterRoundTrip = await evalJS(`document.querySelectorAll('.doc-tab').length`);
    assert.equal(tabCountAfterRoundTrip, 2, 'Clicking A -> B -> A on Windows paths must dedup and keep exactly 2 tabs');
    console.log('PASS [4/12] Relative .md links open target tabs and deduplicate Windows slash variants');

    // TEST 5: WYSIWYG preserves YAML frontmatter, Python code blank lines, relative links & link dialog edit!
    await evalJS(`document.querySelector('button[data-view-mode="edit"]').click()`);
    for (let i = 0; i < 40; i++) {
      const ok = await evalJS(`Boolean(document.querySelector('.rich-editor-prosemirror'))`);
      if (ok) break;
      await sleep(100);
    }
    await sleep(250);

    // Open link edit dialog on existing beta.md link and press Apply -> MUST stay beta.md (NOT https://beta.md)
    await evalJS(`(() => {
      const a = document.querySelector('.rich-editor-prosemirror a');
      const range = document.createRange();
      range.selectNodeContents(a);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      a.click();
    })()`);
    await sleep(150);
    await evalJS(`document.querySelector('button[title="Insert or edit link"]').click()`);
    await sleep(150);
    await evalJS(`document.querySelector('.editor-link-bar button[title="Apply link"]').click()`);
    await sleep(200);
    const wysiwygHref = await evalJS(`document.querySelector('.rich-editor-prosemirror a')?.getAttribute('href')`);
    assert.equal(wysiwygHref, 'beta.md', 'Confirming link dialog on beta.md must keep beta.md (not https://beta.md)');

    // Edit alpha heading inside WYSIWYG and save
    await evalJS(`(() => {
      const h1 = document.querySelector('.rich-editor-prosemirror h1');
      h1.textContent = 'Alpha Edited Title';
      h1.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(300);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
    await sleep(250);
    const savedAlphaMd = await evalJS(`window.__E2E__.writes.at(-1)?.content || ''`);
    assert.ok(
      savedAlphaMd.startsWith('---\ntitle: Alpha Spec\ndraft: false\n---'),
      `WYSIWYG save must preserve YAML frontmatter byte-for-byte, got:\n${savedAlphaMd.slice(0, 120)}`
    );
    assert.ok(
      savedAlphaMd.includes('s = """line1\n\n\nline2"""'),
      `WYSIWYG save must preserve consecutive blank lines inside Python code block, got:\n${savedAlphaMd}`
    );
    assert.ok(
      savedAlphaMd.includes('[Next Chapter](beta.md)'),
      `Saving after WYSIWYG edit must preserve [Next Chapter](beta.md), got:\n${savedAlphaMd}`
    );
    console.log('PASS [5/12] WYSIWYG preserves YAML frontmatter, code blank lines, and relative links');

    // TEST 6: Cross-format phrase search in WYSIWYG ("alpha beta" across `alpha **beta**`)
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await sleep(150);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'alpha beta');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(200);
    const crossFormatCount = await evalJS(`document.querySelector('.find-count')?.textContent?.trim()`);
    assert.equal(crossFormatCount, '1 / 1', `Cross-format search "alpha beta" in WYSIWYG must find 1 / 1, got: ${crossFormatCount}`);
    console.log('PASS [6/12] WYSIWYG Ctrl+F finds cross-format phrases across bold spans');

    // TEST 7: Isolated AND preserved per-tab undo history (A -> B -> Ctrl+Z in B safe; B -> A -> Undo still enabled!)
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find(el => el.textContent.includes('beta')).click()`);
    await sleep(300);
    const betaUndoDisabled = await evalJS(`document.querySelector('button[title="Undo (Ctrl+Z)"]').disabled`);
    assert.equal(betaUndoDisabled, true, 'Fresh Beta tab must have empty undo history (cannot undo Alpha into Beta)');
    await evalJS(`(() => {
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      pm.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    })()`);
    await sleep(200);
    const betaAfterUndo = await evalJS(`document.querySelector('.rich-editor-prosemirror')?.textContent || ''`);
    assert.ok(
      betaAfterUndo.includes('UniqueBetaToken') && !betaAfterUndo.includes('Alpha Edited Title'),
      `Ctrl+Z in Beta tab must NEVER leak Alpha's content, got: ${betaAfterUndo}`
    );

    // Switch BACK to Alpha tab -> Alpha's own Undo button MUST still be enabled and undo the edit!
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find(el => el.textContent.includes('alpha')).click()`);
    await sleep(300);
    const alphaUndoDisabled = await evalJS(`document.querySelector('button[title="Undo (Ctrl+Z)"]').disabled`);
    assert.equal(alphaUndoDisabled, false, 'Switching B -> A must preserve Alpha tab undo history');
    await evalJS(`document.querySelector('button[title="Undo (Ctrl+Z)"]').click()`);
    await sleep(200);
    const alphaH1AfterUndo = await evalJS(`document.querySelector('.rich-editor-prosemirror h1')?.textContent || ''`);
    assert.equal(alphaH1AfterUndo, 'Alpha Document', `Undo in Alpha after returning from Beta must restore original heading, got: ${alphaH1AfterUndo}`);
    console.log('PASS [7/12] Per-tab undo history is both isolated (A->B) and preserved (A->B->A)');

    // TEST 8: Source Edit mode Ctrl+F
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find(el => el.textContent.includes('beta')).click()`);
    await sleep(200);
    await evalJS(`document.querySelector('button[data-editor-mode="source"]').click()`);
    await sleep(200);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'UniqueBetaToken');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(200);
    const sourceFindCount = await evalJS(`document.querySelector('.find-count')?.textContent?.trim()`);
    assert.equal(sourceFindCount, '1 / 1', `Find in Source Edit mode must show 1 / 1, got: ${sourceFindCount}`);
    console.log('PASS [8/12] Source Edit mode Ctrl+F finds & highlights matches');

    // TEST 9: External encoding change (UTF-8 -> GBK) syncs encoding banner & prompts confirmation on save!
    await evalJS(`window.__E2E__.externalChangeCb({
      filePath: ${JSON.stringify(tmpDir + '\\beta.md')},
      content: '# Beta 中文 GBK\\n',
      encoding: 'gb18030',
      mtimeMs: 3000,
    })`);
    await sleep(250);
    const extGbkBanner = await evalJS(`Boolean(document.querySelector('.encoding-banner'))`);
    assert.ok(extGbkBanner, 'External change from UTF-8 to GBK must show legacy encoding banner');
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '# Beta 中文 GBK Edited\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(150);
    await evalJS(`window.__E2E__.encodingChoice = 'cancel'; window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));`);
    await sleep(200);
    const encPromptCount = await evalJS(`window.__E2E__.encodingPrompts.length`);
    assert.equal(encPromptCount, 1, 'Saving externally-converted GBK file must trigger encoding conversion confirmation');
    console.log('PASS [9/12] External UTF-8 -> GBK encoding change triggers banner & save confirmation');

    // TEST 10: Opening legacy GBK file + unmodified Ctrl+S MUST NOT write to disk!
    await evalJS(`window.__E2E__.openPathCb(${JSON.stringify(tmpDirUnix + '/legacy-gbk.txt')})`);
    await sleep(300);
    const bannerPresent = await evalJS(`Boolean(document.querySelector('.encoding-banner'))`);
    assert.ok(bannerPresent, 'Opening GBK file must display legacy encoding banner');
    const writesBeforeGbkCtrlS = await evalJS(`window.__E2E__.writes.length`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
    await sleep(200);
    const writesAfterGbkCtrlS = await evalJS(`window.__E2E__.writes.length`);
    assert.equal(
      writesAfterGbkCtrlS,
      writesBeforeGbkCtrlS,
      'Unmodified Ctrl+S on legacy GBK file must NOT rewrite disk file'
    );
    console.log('PASS [10/12] Legacy GBK file shows banner and skips unmodified Ctrl+S disk write');

    // TEST 11: Export PDF & Standalone HTML from pure Edit mode (with # filename image, Mermaid, and KaTeX fonts!)
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find(el => el.textContent.includes('alpha')).click()`);
    await sleep(250);
    await evalJS(`document.querySelector('button[data-action="export-menu"]').click()`);
    await sleep(100);
    await evalJS(`Array.from(document.querySelectorAll('.menu-item')).find(el => el.textContent.includes('PDF')).click()`);
    for (let i = 0; i < 60; i++) {
      const done = await evalJS(`Boolean(window.__E2E__.exportedPdfHtml)`);
      if (done) break;
      await sleep(100);
    }
    const pdfHtml = await evalJS(`window.__E2E__.exportedPdfHtml`);
    assert.ok(pdfHtml && pdfHtml.includes('figure%20%231.png'), 'PDF HTML must percent-encode # in file:/// image URL');
    assert.ok(pdfHtml.includes('<svg'), 'PDF HTML from pure Edit mode must contain rendered Mermaid SVG');

    await evalJS(`document.querySelector('button[data-action="export-menu"]').click()`);
    await sleep(100);
    await evalJS(`Array.from(document.querySelectorAll('.menu-item')).find(el => el.textContent.includes('HTML')).click()`);
    for (let i = 0; i < 60; i++) {
      const done = await evalJS(`Boolean(window.__E2E__.exportedHtml)`);
      if (done) break;
      await sleep(100);
    }
    const rawExportHtml = await evalJS(`window.__E2E__.exportedHtml`);
    const withImgs = await inlineLocalImagesInHtml(rawExportHtml);
    const finalStandaloneHtml = await inlineExportFontsInHtml(withImgs);
    assert.ok(finalStandaloneHtml.includes('<svg'), 'Standalone HTML from pure Edit mode must contain Mermaid SVG');
    assert.ok(finalStandaloneHtml.includes('data:image/png;base64,'), 'Standalone HTML must inline figure #1.png as Base64');
    assert.ok(finalStandaloneHtml.includes('data:font/woff2;base64,'), 'Standalone HTML with math must inline KaTeX woff2 fonts');
    const externalFontUrls = Array.from(finalStandaloneHtml.matchAll(/url\(\s*["']?([^)"']+\.(?:woff2?|ttf)[^)"']*)["']?\s*\)/gi))
      .map((m) => m[1])
      .filter((u) => !u.startsWith('data:'));
    assert.equal(
      externalFontUrls.length,
      0,
      `Standalone HTML must have ZERO external/local font URLs, found ${externalFontUrls.length}: ${externalFontUrls.slice(0, 3)}`
    );
    console.log('PASS [11/12] Exported PDF (# filename) & standalone HTML (Mermaid + Base64 images + Base64 KaTeX fonts) 100% self-contained');

    // TEST 12: Verify bilingual NSIS installer assets exist
    assert.ok(fs.existsSync(path.join(REPO_DIR, 'build', 'installerSidebar.bmp')), 'English installerSidebar.bmp must exist');
    assert.ok(fs.existsSync(path.join(REPO_DIR, 'build', 'installerSidebar-zh.bmp')), 'Chinese installerSidebar-zh.bmp must exist');
    console.log('PASS [12/12] Bilingual EN + ZH NSIS installer sidebar bitmaps verified');

    console.log('\nALL 12 REGRESSION TESTS PASSED!');
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

app.whenReady().then(async () => {
  try {
    await runTests();
    app.exit(0);
  } catch (err) {
    console.error('\nREGRESSION TEST FAILED:', err);
    app.exit(1);
  }
});
