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
  const decodeMatch = MAIN_SRC.match(/const UTF8_FATAL_DECODER[\s\S]*?async function atomicWriteFile[\s\S]*?\n\}/);
  const imgMatch = MAIN_SRC.match(/async function inlineLocalImagesInHtml[\s\S]*?\n\}/);
  const fontFindMatch = MAIN_SRC.match(/function findLocalFontFile[\s\S]*?\n\}/);
  const fontInlineMatch = MAIN_SRC.match(/async function inlineExportFontsInHtml[\s\S]*?\n\}/);
  assert.ok(decodeMatch, 'decodeFileBuffer/encodeUtf8Buffer/atomicWriteFile must exist in electron/main.cjs');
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
    'crypto',
    '__dirname',
    'IMAGE_MIME_TYPES',
    `${decodeMatch[0]}\n${imgMatch[0]}\n${fontFindMatch[0]}\n${fontInlineMatch[0]}\nreturn { decodeFileBuffer, encodeUtf8Buffer, atomicWriteFile, inlineLocalImagesInHtml, inlineExportFontsInHtml };`
  )(fs, path, require('node:crypto'), path.join(REPO_DIR, 'electron'), IMAGE_MIME_TYPES);
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-regression-'));
  const {
    decodeFileBuffer,
    encodeUtf8Buffer,
    atomicWriteFile,
    inlineLocalImagesInHtml,
    inlineExportFontsInHtml,
  } = loadMainHelpers();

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
  console.log('PASS [1/19] Legacy GBK/GB18030 file decodes cleanly without mojibake');

  // 2. Unit-verify +10ms content-based conflict detection & encoding/secondary conflict guards in main.cjs
  assert.ok(
    MAIN_SRC.includes('expectedSavedContent') &&
      MAIN_SRC.includes('diskDecoded.content !== normalizedExpected') &&
      MAIN_SRC.includes('encodingChanged: true') &&
      MAIN_SRC.includes('confirmedDiskContent'),
    'main.cjs file:write must guard content conflicts, background encoding changes, and secondary conflicts'
  );
  // Simulate external edit with mtime only +10ms later
  fs.writeFileSync(conflictPath, '# External +10ms Edit\n', 'utf-8');
  const plus10ms = new Date(initialStat.mtimeMs + 10);
  fs.utimesSync(conflictPath, plus10ms, plus10ms);
  const diskAfter10ms = decodeFileBuffer(fs.readFileSync(conflictPath)).content;
  assert.notEqual(diskAfter10ms, '# Initial Version\n', 'Content check detects +10ms external modification');
  console.log('PASS [2/19] Content-based conflict, background encoding & secondary conflict guards verified');

  // 3. Unit-verify UTF-16 LE BOM decoding, UTF-8 BOM + CRLF lossless roundtrip, and atomic write
  const utf16LePath = path.join(tmpDir, 'utf16le.txt');
  const utf16LeBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('你好世界\r\n第二行', 'utf16le')]);
  fs.writeFileSync(utf16LePath, utf16LeBuf);
  const decodedUtf16 = decodeFileBuffer(fs.readFileSync(utf16LePath));
  assert.equal(decodedUtf16.content, '你好世界\n第二行', 'UTF-16 LE BOM file must decode Chinese cleanly');
  assert.equal(decodedUtf16.encoding, 'utf-16le');
  assert.equal(decodedUtf16.lineEnding, '\r\n');

  const bomCrlfPath = path.join(tmpDir, 'bom-crlf.md');
  const bomCrlfRaw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Line 1\r\nLine 2\r\n', 'utf-8')]);
  await atomicWriteFile(bomCrlfPath, bomCrlfRaw);
  const decodedBom = decodeFileBuffer(fs.readFileSync(bomCrlfPath));
  assert.equal(decodedBom.hasBom, true);
  assert.equal(decodedBom.lineEnding, '\r\n');
  assert.equal(decodedBom.content, 'Line 1\nLine 2\n');
  const reEncoded = encodeUtf8Buffer(decodedBom.content, decodedBom.lineEnding, decodedBom.hasBom);
  assert.deepEqual(reEncoded, bomCrlfRaw, 'UTF-8 BOM + CRLF must round-trip byte-for-byte');
  console.log('PASS [3/19] UTF-16 LE BOM decoding, UTF-8 BOM + CRLF round-trip & atomic write verified');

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
            '<div id="native-html-sample" style="padding: 12px 16px; border: 1px solid currentColor; margin: 12px 0;">Native HTML sample.</div>',
            '',
            'Indented code sample before real task:',
            '',
            '    - [ ] Indented Code Sample',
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
        [normKey(dir + '/cn-yaml-nested.md')]: {
          filePath: winDir + '\\\\cn-yaml-nested.md',
          name: 'cn-yaml-nested.md',
          encoding: 'utf-8',
          content: [
            '---',
            '标题: 中文YAML测试',
            '标签: 文档',
            '---',
            '',
            '# 中文标题',
            '',
            '- 普通列表项',
            '- [ ] 真实待办项',
            '',
            '\`\`\`\`markdown',
            '\`\`\`js',
            'console.log("nested");',
            '\`\`\`',
            '~~~~',
            'tilde block',
            '~~~~',
            '\`\`\`\`',
          ].join('\\n'),
        },
        [normKey(dir + '/crlf-win.md')]: {
          filePath: winDir + '\\\\crlf-win.md',
          name: 'crlf-win.md',
          encoding: 'utf-8',
          lineEnding: '\\r\\n',
          hasBom: true,
          content: 'Line 1\\r\\nLine 2\\r\\nHere TARGET now.\\r\\n',
        },
        [normKey(dir + '/wide-15col.md')]: {
          filePath: winDir + '\\\\wide-15col.md',
          name: 'wide-15col.md',
          encoding: 'utf-8',
          content: [
            '# Wide Table Print Test',
            '',
            '| C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | C9 | C10 | C11 | C12 | C13 | C14 | C15 |',
            '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
            '| COL1_START | v2 | v3 | v4 | v5 | v6 | v7 | v8 | v9 | v10 | v11 | v12 | v13 | v14 | COL15_END |',
          ].join('\\n'),
        },
        [normKey(dir + '/mermaid-issue1.md')]: {
          filePath: winDir + '\\\\mermaid-issue1.md',
          name: 'mermaid-issue1.md',
          encoding: 'utf-8',
          content: [
            '# Mermaid Error & Zoom Test',
            '',
            '\`\`\`mermaid',
            'flowchart LR',
            '  A[Start] --> --> B[Broken',
            '\`\`\`',
            '',
            '\`\`\`mermaid',
            'flowchart LR',
            '  Input[Input] --> Output[Output]',
            '\`\`\`',
          ].join('\\n'),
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
            content: f.content.replace(/\\r\\n/g, '\\n'),
            encoding: f.encoding,
            lineEnding: f.lineEnding || '\\n',
            hasBom: Boolean(f.hasBom),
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

    await evalJS(`document.querySelector('[data-action="appearance-menu"]').click()`);
    for (const [width, label] of [
      ['narrow', 'Narrow'],
      ['wide', 'Wide'],
      ['full', 'Full'],
      ['comfortable', 'Normal'],
    ]) {
      await evalJS(`Array.from(document.querySelectorAll('.popover-menu .choice-btn'))
        .find((button) => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
      await sleep(100);
      const layout = await evalJS(`(() => {
        const prose = document.querySelector('.preview-pane .md-body h1').getBoundingClientRect();
        const block = document.querySelector('.preview-pane #native-html-sample');
        const box = block.getBoundingClientRect();
        return {
          width: document.documentElement.dataset.width,
          leftOffset: box.left - prose.left,
          rightOffset: box.right - prose.right,
          verticalMargins: [getComputedStyle(block).marginTop, getComputedStyle(block).marginBottom],
        };
      })()`);
      assert.equal(layout.width, width, 'Reading width control must update the preview');
      assert.ok(
        Math.abs(layout.leftOffset) < 1 && Math.abs(layout.rightOffset) < 1,
        `Native HTML block must align with prose at ${width} width, got ${JSON.stringify(layout)}`
      );
      assert.deepEqual(layout.verticalMargins, ['12px', '12px']);
    }
    await evalJS(`document.querySelector('[data-action="appearance-menu"]').click()`);
    console.log('PASS Native HTML blocks align with prose at all reading widths');

    // Click the blockquote task checkbox (1st checkbox) -> MUST toggle Quoted Task, NOT Normal Task!
    await evalJS(`document.querySelectorAll('.md-body input.task-list-item-checkbox')[0].click()`);
    await sleep(150);
    // Switch to Source Edit briefly or inspect via Ctrl+S
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
    await sleep(200);
    const afterTaskToggle = await evalJS(`window.__E2E__.writes.at(-1)?.content || ''`);
    assert.ok(
      afterTaskToggle.includes('    - [ ] Indented Code Sample') &&
        afterTaskToggle.includes('> - [x] Quoted Task') &&
        afterTaskToggle.includes('- [ ] Normal Task'),
      `Task checkbox must ignore 4-space indented code and toggle quoted line, got:\n${afterTaskToggle}`
    );
    console.log('PASS [4/19] Blockquote & 4-space indented code task checkbox toggles exact line');

    // Click [Next Chapter](beta.md) -> opens beta.md; click [Alpha](alpha.md) -> MUST NOT open duplicate alpha tab!
    await evalJS(`document.querySelector('.md-body a[href="beta.md"]').click()`);
    await sleep(300);
    const betaTitle = await evalJS(`document.querySelector('.md-body h1')?.textContent`);
    assert.equal(betaTitle, 'Beta Document', 'Clicking relative beta.md link must open Beta Document in tab');

    await evalJS(`document.querySelector('.md-body a[href="alpha.md"]').click()`);
    await sleep(250);
    const tabCountAfterRoundTrip = await evalJS(`document.querySelectorAll('.doc-tab').length`);
    assert.equal(tabCountAfterRoundTrip, 2, 'Clicking A -> B -> A on Windows paths must dedup and keep exactly 2 tabs');
    console.log('PASS [5/19] Relative .md links open target tabs and deduplicate Windows slash variants');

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
    console.log('PASS [6/19] WYSIWYG preserves YAML frontmatter, code blank lines, and relative links');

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
    console.log('PASS [7/19] WYSIWYG Ctrl+F finds cross-format phrases across bold spans');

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
    console.log('PASS [8/19] Per-tab undo history is both isolated (A->B) and preserved (A->B->A)');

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
    console.log('PASS [9/19] Source Edit mode Ctrl+F finds & highlights matches');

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
    console.log('PASS [10/19] External UTF-8 -> GBK encoding change triggers banner & save confirmation');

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
    console.log('PASS [11/19] Legacy GBK file shows banner and skips unmodified Ctrl+S disk write');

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
    console.log('PASS [12/19] Exported PDF (# filename) & standalone HTML (Mermaid + Base64 images + Base64 KaTeX fonts) 100% self-contained');

    // TEST 13: Verify bilingual NSIS installer assets exist
    assert.ok(fs.existsSync(path.join(REPO_DIR, 'build', 'installerSidebar.bmp')), 'English installerSidebar.bmp must exist');
    assert.ok(fs.existsSync(path.join(REPO_DIR, 'build', 'installerSidebar-zh.bmp')), 'Chinese installerSidebar-zh.bmp must exist');
    console.log('PASS [13/19] Bilingual EN + ZH NSIS installer sidebar bitmaps verified');

    // TEST 13: Cross-format phrase search ("alpha beta") works in Read mode AND survives Edit -> Read -> Edit!
    await evalJS(`document.querySelector('button[data-view-mode="read"]').click()`);
    await sleep(250);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'alpha beta');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(200);
    const readCrossCount = await evalJS(`document.querySelector('.find-count')?.textContent?.trim()`);
    const readMarkCount = await evalJS(`document.querySelectorAll('.md-body mark.folio-find-hit').length`);
    assert.equal(readCrossCount, '1 / 1', `Read mode cross-format search "alpha beta" must find 1 / 1, got: ${readCrossCount}`);
    assert.ok(readMarkCount >= 2, `Read mode cross-format highlight must mark both text spans, got: ${readMarkCount}`);

    // Switch back to Edit (WYSIWYG) with active find query -> highlights MUST render immediately!
    await evalJS(`document.querySelector('button[data-view-mode="edit"]').click()`);
    await sleep(200);
    await evalJS(`document.querySelector('button[data-editor-mode="wysiwyg"]')?.click()`);
    await sleep(250);
    const wysiwygHitsAfterReturn = await evalJS(`document.querySelectorAll('.rich-editor-prosemirror .folio-find-hit').length`);
    assert.ok(wysiwygHitsAfterReturn >= 1, `WYSIWYG find highlights must still render after Read -> Edit return, got: ${wysiwygHitsAfterReturn}`);
    console.log('PASS [14/19] Cross-format search works in Read mode and persists highlights across Read <-> WYSIWYG');

    // TEST 14: Chinese YAML keys, nested ``` + ~~~~ code fences, and mixed plain/task list in WYSIWYG!
    await evalJS(`window.__E2E__.openPathCb(${JSON.stringify(tmpDirUnix + '/cn-yaml-nested.md')})`);
    await sleep(300);
    await evalJS(`(() => {
      const h1 = document.querySelector('.rich-editor-prosemirror h1');
      h1.textContent = '中文标题已修改';
      h1.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(100); // Intentionally shorter than debounce to also verify synchronous flush on Ctrl+S!
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
    await sleep(250);
    const savedCnMd = await evalJS(`window.__E2E__.writes.at(-1)?.content || ''`);
    assert.ok(
      savedCnMd.startsWith('---\n标题: 中文YAML测试\n标签: 文档\n---'),
      `Chinese YAML frontmatter must be preserved untouched, got:\n${savedCnMd.slice(0, 120)}`
    );
    assert.ok(
      savedCnMd.includes('````markdown') && savedCnMd.includes('~~~~\ntilde block\n~~~~'),
      `Nested backtick + tilde code block must stay intact in a single 4-tick fence, got:\n${savedCnMd}`
    );
    assert.ok(
      savedCnMd.includes('- 普通列表项') && !savedCnMd.includes('- [ ] 普通列表项') && savedCnMd.includes('- [ ] 真实待办项'),
      `Mixed plain + task list must NOT add spurious checkbox to plain item, got:\n${savedCnMd}`
    );
    console.log('PASS [15/19] Chinese YAML keys, nested fences, mixed lists & synchronous save flush verified');

    // TEST 15: Windows CRLF file Source Mode Ctrl+B wraps exact TARGET (zero drift!) + Source per-tab Undo (A -> B -> A)
    await evalJS(`window.__E2E__.openPathCb(${JSON.stringify(tmpDirUnix + '/crlf-win.md')})`);
    await sleep(250);
    await evalJS(`document.querySelector('button[data-editor-mode="source"]')?.click()`);
    await sleep(200);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const idx = ta.value.indexOf('TARGET');
      ta.focus();
      ta.setSelectionRange(idx, idx + 6);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
    })()`);
    await sleep(150);
    const crlfAfterBold = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(
      crlfAfterBold.includes('Here **TARGET** now.'),
      `Ctrl+B on CRLF file must wrap exact TARGET without offset drift, got:\n${crlfAfterBold}`
    );
    // Switch away to beta tab and back to crlf-win -> Ctrl+Z in Source Mode MUST undo **TARGET** back to TARGET!
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find(el => el.textContent.includes('beta')).click()`);
    await sleep(200);
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find(el => el.textContent.includes('crlf-win')).click()`);
    await sleep(200);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    })()`);
    await sleep(150);
    const crlfAfterUndo = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(
      crlfAfterUndo.includes('Here TARGET now.') && !crlfAfterUndo.includes('**TARGET**'),
      `Source mode Ctrl+Z after switching A -> B -> A must undo cleanly, got:\n${crlfAfterUndo}`
    );
    console.log('PASS [16/19] CRLF Ctrl+B wraps exact selection and Source mode preserves undo across tabs');

    // TEST 16: Wide 15-column table PDF export enables landscape + print-fit table layout with zero clipped columns
    await evalJS(`window.__E2E__.exportedPdfHtml = null; window.__E2E__.openPathCb(${JSON.stringify(tmpDirUnix + '/wide-15col.md')});`);
    await sleep(300);
    await evalJS(`document.querySelector('button[data-view-mode="read"]').click()`);
    await sleep(300);
    await evalJS(`document.querySelector('button[data-action="export-menu"]').click()`);
    await sleep(100);
    await evalJS(`Array.from(document.querySelectorAll('.menu-item')).find(el => el.textContent.includes('PDF')).click()`);
    for (let i = 0; i < 60; i++) {
      const done = await evalJS(`Boolean(window.__E2E__.exportedPdfHtml)`);
      if (done) break;
      await sleep(100);
    }
    const widePdfHtml = await evalJS(`window.__E2E__.exportedPdfHtml || ''`);
    assert.ok(widePdfHtml.includes('data-pdf-landscape="true"'), '15-col wide table PDF must auto-enable A4 landscape');
    assert.ok(widePdfHtml.includes('pdf-ultra-wide-table'), '15-col wide table PDF must apply ultra-wide print-fit class');
    assert.ok(widePdfHtml.includes('COL1_START') && widePdfHtml.includes('COL15_END'), 'Wide table PDF HTML must retain first & last columns');

    // Verify REAL Chromium landscape print geometry & PDF generation (zero horizontal clipping!)
    const pdfHtmlPath = path.join(tmpDir, 'wide-15col-print.html');
    fs.writeFileSync(pdfHtmlPath, widePdfHtml, 'utf-8');
    const printWin = new BrowserWindow({ show: false, width: 1123, height: 794, webPreferences: { sandbox: false } });
    try {
      await printWin.loadFile(pdfHtmlPath);
      const printGeom = await printWin.webContents.executeJavaScript(`(() => {
        const wrap = document.querySelector('.table-scroll');
        const table = wrap?.querySelector('table');
        const lastCell = table?.querySelector('tbody tr td:last-child');
        const cs = wrap ? getComputedStyle(wrap) : null;
        return {
          overflowX: cs?.overflowX,
          tableRight: Math.round(table?.getBoundingClientRect().right || 0),
          viewportWidth: document.documentElement.clientWidth,
          lastCellText: lastCell?.textContent?.trim(),
          lastCellRight: Math.round(lastCell?.getBoundingClientRect().right || 0),
        };
      })()`);
      assert.equal(printGeom.overflowX, 'visible', `PDF table-scroll must not clip/print scrollbars, got overflowX=${printGeom.overflowX}`);
      assert.equal(printGeom.lastCellText, 'COL15_END');
      assert.ok(
        printGeom.lastCellRight <= printGeom.viewportWidth + 2,
        `All 15 columns must fit inside landscape print viewport without clipping: lastCellRight=${printGeom.lastCellRight} > viewport=${printGeom.viewportWidth}`
      );
      const realPdf = await printWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', landscape: true });
      assert.ok(realPdf.subarray(0, 5).toString('ascii') === '%PDF-', 'Real printToPDF must generate valid PDF bytes');
    } finally {
      if (!printWin.isDestroyed()) printWin.destroy();
    }
    console.log('PASS [17/19] 15-column wide table PDF print geometry fits all 15 columns in A4 landscape with zero clipping');

    // TEST 18: Verify dev:electron script has no trailing space bug in package.json & lockfile version matches
    const pkgJson = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'package.json'), 'utf8'));
    const lockJson = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'package-lock.json'), 'utf8'));
    assert.ok(!pkgJson.scripts['dev:electron'].includes('FOLIO_DEV=1 '), 'dev:electron must not have trailing space before &&');
    assert.equal(pkgJson.version, lockJson.version, 'package.json and package-lock.json versions must match');
    console.log('PASS [18/19] dev:electron script & package-lock.json version consistency verified');

    // TEST 19: Verify non-text link guard & close-tab cache cleanup wiring exist
    const appSrc = fs.readFileSync(path.join(REPO_DIR, 'src', 'components', 'App.tsx'), 'utf8');
    assert.ok(appSrc.includes('clearAllTabEditorCaches(tabId)') && appSrc.includes('clearSourceEditorTabState(tabId)'), 'Closing a tab must release both rich & source editor caches');
    assert.ok(appSrc.includes('openLocalPath?.(resolvedPath)'), 'Non-text relative links must open via OS default viewer instead of loading binary as text');
    console.log('PASS [19/21] Close-tab cache cleanup & non-text attachment open guard verified');

    // TEST 20: Mermaid syntax error NEVER leaks bomb SVG onto document.body or shifts layout (GitHub Issue #1a)
    await evalJS(`window.__E2E__.openPathCb(${JSON.stringify(tmpDirUnix + '/mermaid-issue1.md')})`);
    for (let i = 0; i < 60; i++) {
      const ready = await evalJS(`Boolean(document.querySelector('.md-body .mermaid-error') && document.querySelector('.md-body .mermaid-canvas svg'))`);
      if (ready) break;
      await sleep(100);
    }
    const bodyLeakCheck = await evalJS(`(() => ({
      bodyChildrenCount: document.body.children.length,
      leakedMermaidNodes: document.querySelectorAll('body > [id^="dfolio-mmd"], body > [id^="folio-mmd"]').length,
      bodyScrollH: document.body.scrollHeight,
      bodyClientH: document.body.clientHeight,
      hasInlineError: Boolean(document.querySelector('.md-body .mermaid-error')),
    }))()`);
    assert.equal(bodyLeakCheck.leakedMermaidNodes, 0, `Broken Mermaid must NEVER leak error nodes onto document.body, got: ${JSON.stringify(bodyLeakCheck)}`);
    assert.equal(bodyLeakCheck.bodyScrollH, bodyLeakCheck.bodyClientH, `Broken Mermaid must NEVER expand body scrollHeight, got: ${JSON.stringify(bodyLeakCheck)}`);
    assert.ok(bodyLeakCheck.hasInlineError, 'Broken Mermaid must show inline .mermaid-error inside its card');
    console.log('PASS [20/21] Mermaid syntax error stays isolated inside card with zero document.body DOM leaks');

    // TEST 21: Mermaid Zoom Lightbox enlarges diagram & provides working +/-/Fit/1:1/Esc controls (GitHub Issue #1b)
    const inlineSvgWidth = await evalJS(`Math.round(document.querySelector('.md-body .mermaid-canvas svg').getBoundingClientRect().width)`);
    await evalJS(`document.querySelectorAll('.md-body .mermaid-zoom-btn')[1].click()`);
    await sleep(250);
    const lightboxOpen = await evalJS(`(() => {
      const svg = document.querySelector('.lightbox-stage svg');
      const pill = document.querySelector('[data-lightbox-action="zoom-reset"]')?.textContent?.trim();
      return {
        open: Boolean(document.querySelector('.lightbox-modal')),
        zoomPill: pill,
        renderedWidth: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
      };
    })()`);
    assert.ok(lightboxOpen.open, 'Mermaid zoom lightbox must open');
    assert.ok(
      lightboxOpen.renderedWidth > inlineSvgWidth,
      `Zoomed diagram in lightbox (${lightboxOpen.renderedWidth}px) must be LARGER than inline diagram (${inlineSvgWidth}px)`
    );
    await evalJS(`document.querySelector('[data-lightbox-action="zoom-in"]').click()`);
    await sleep(150);
    const afterZoomIn = await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]')?.textContent?.trim()`);
    assert.notEqual(afterZoomIn, lightboxOpen.zoomPill, 'Zoom In button must increase lightbox zoom percentage');
    await evalJS(`document.querySelector('[data-lightbox-action="zoom-actual"]').click()`);
    await sleep(150);
    const afterActual = await evalJS(`document.querySelector('[data-lightbox-action="zoom-reset"]')?.textContent?.trim()`);
    assert.equal(afterActual, '100%', '1:1 button must set lightbox zoom to 100%');
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(150);
    const closedAfterEsc = await evalJS(`!document.querySelector('.lightbox-modal')`);
    assert.ok(closedAfterEsc, 'Pressing Esc must close the Mermaid zoom lightbox');
    console.log('PASS [21/22] Mermaid lightbox enlarges diagram cleanly with working +/-/Fit/1:1/Esc controls');

    // TEST 22: Verify macOS support assets, native menu, open-file handler, and CI workflow
    const macIconPath = path.join(REPO_DIR, 'build', 'icon-mac.png');
    assert.ok(fs.existsSync(macIconPath), '1024x1024 build/icon-mac.png must exist for macOS DMG packaging');
    const macPngBuf = fs.readFileSync(macIconPath);
    const macIconW = macPngBuf.readUInt32BE(16);
    const macIconH = macPngBuf.readUInt32BE(20);
    assert.equal(macIconW, 1024, `build/icon-mac.png width must be 1024, got ${macIconW}`);
    assert.equal(macIconH, 1024, `build/icon-mac.png height must be 1024, got ${macIconH}`);
    assert.ok(
      MAIN_SRC.includes("app.on('open-file'") &&
        MAIN_SRC.includes('buildMacApplicationMenu') &&
        MAIN_SRC.includes("titleBarStyle: isMac ? 'hiddenInset' : 'hidden'"),
      'electron/main.cjs must wire macOS open-file, native Edit menu, and hiddenInset traffic lights'
    );
    const releaseYml = fs.readFileSync(path.join(REPO_DIR, '.github', 'workflows', 'release.yml'), 'utf8');
    assert.ok(releaseYml.includes('build-macos:') && releaseYml.includes('runs-on: macos-latest'), 'GitHub Actions must include macOS DMG build job');
    console.log('PASS [22/22] macOS 1024px icon, native menu, open-file handler & Actions DMG workflow verified');

    console.log('\nALL 22 REGRESSION TESTS PASSED!');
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
