'use strict';

const { BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { inlineLocalImagesInHtml } = require('../electron/exportAssets.cjs');
const { addExcerptToState, createDefaultPinState } = require('../electron/pinStore.cjs');

const REPO_DIR = path.join(__dirname, '..');
const ICON_PATH = path.join(REPO_DIR, 'build', 'icon.png');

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

function startDelayedImageServer() {
  return new Promise((resolve) => {
    const tallSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420">' +
      '<rect width="640" height="420" fill="#d8cfc0"/>' +
      '<text x="40" y="210" font-size="24">Delayed Tall Image</text></svg>';
    const server = http.createServer((req, res) => {
      setTimeout(() => {
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'no-store',
        });
        res.end(tallSvg);
      }, 150);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function buildS3MainDocument() {
  const longCodeLines = Array.from(
    { length: 92 },
    (_, i) => `const pdfPaginationLine_${String(i + 1).padStart(2, '0')} = "long-code-block-line-${i + 1}";`
  );
  const filler = Array.from(
    { length: 14 },
    (_, i) =>
      `Filler paragraph ${i + 1}: Archival prose providing real vertical scroll height for scroll-spy and bottom-heading verification.`
  );

  return [
    '---',
    'title: S3 Audit Specification',
    'author: Alice Chen',
    'tags:',
    '  - preview',
    '  - export',
    '---',
    '',
    '# S3 Main Heading',
    '',
    'Jump via mixed case: [Case Anchor](#FINAL-SHORT-SECTION).',
    '',
    '- [ ] Post-frontmatter task item',
    '',
    '## Math & Security Section',
    '',
    'The price is $100 and the formula is $x^2$.',
    '',
    '售价$100，公式为$x^2$。',
    '',
    'Check $HOME/$USER then solve $E = mc^2$.',
    '',
    'Use "$HOME" and "$USER" in shell configs.',
    '',
    'Use \\( to open and `\\)` to close.',
    '',
    'Multiple single-line delimiters: $$a$$ and $$b$$ stay separate.',
    '',
    '$$c^2 = a^2 + b^2 \\tag{1}$$',
    '',
    '$$\\sum_{k=1}^{n} \\alpha_k x_k + \\beta_k y_k + \\gamma_k z_k + \\delta_k w_k + \\epsilon_k u_k + \\zeta_k v_k + \\eta_k p_k + \\theta_k q_k + \\iota_k r_k + \\kappa_k s_k + \\lambda_k t_k + \\mu_k a_k + \\nu_k b_k + \\xi_k c_k + \\pi_k d_k + \\rho_k e_k + \\sigma_k f_k \\tag{2}$$',
    '',
    '> [!NOTE]',
    '> AlphaCallout body text for block-boundary search check.',
    '',
    'Multi-block pin paragraph one with first selectable sentence.',
    '',
    'Multi-block pin paragraph two with second selectable sentence.',
    '',
    '    const indentedCodeSample = "commonmark-4-space-indented-code-with-very-long-horizontal-line-0123456789abcdefghijklmnopqrstuvwxyz0123456789";',
    '',
    '```super-long-custom-language-identifier-for-rt07-narrow-pane-button-wrap-regression-check-abcdefghijklmnopqrstuvwxyz',
    'const rt07NarrowCode = "hello";',
    '```',
    '',
    '```ts',
    ...longCodeLines,
    '```',
    '',
    '| ColOne | ColTwo | ColThree | ColFour | ColFive | ColSix | ColSeven |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    '| AlphaCellOne | BetaCellTwo | GammaCellThree | DeltaCellFour | EpsilonCellFive | ZetaCellSix | EtaCellSeven |',
    '| 101 | 102 | 103 | 104 | 105 | 106 | 107 |',
    '',
    '![A -> B](./s3-chart.png)',
    '',
    '![unc-raw-slash](//evil.host/share/leak1.png)',
    '',
    '![unc-encoded](%5C%5Cevil.host%5Cshare%5Cleak2.png)',
    '',
    '<img alt="unc-file4" src="file:////evil.host/share/leak3.png">',
    '',
    '<img alt="unc-backslash" src="\\\\evil.host\\share\\leak4.png">',
    '',
    '<video data-unc-test="video" poster="//evil.host/share/poster.png" src="file://evil.host/share/vid.mp4"></video>',
    '',
    '<audio data-unc-test="audio" src="%5C%5Cevil.host%5Cshare%5Cclip.mp3"></audio>',
    '',
    '<svg viewBox="0 0 10 10"><defs><filter id="f"><feImage href="file:////evil.host/share/fe.png"/></filter></defs><image data-unc-test="svg-img" href="file://evil.host/share/svg-leak.png"/><use data-unc-test="svg-use" xlink:href="//evil.host/share/sprite.svg#x"/></svg>',
    '',
    '## ',
    '',
    ...filler.flatMap((p) => [p, '']),
    '## Final Short Section',
    '',
    'Closing short line at the bottom of the document.',
    '',
  ].join('\n');
}

module.exports = async function testS3PreviewExport({ url, tmpDir }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 's3-'));
  const chartPath = path.join(workDir, 's3-chart.png');
  fs.copyFileSync(ICON_PATH, chartPath);
  const chartBytes = fs.readFileSync(chartPath);

  const mainDocPath = path.join(workDir, 's3-main.md');
  const mainDocContent = buildS3MainDocument();
  fs.writeFileSync(mainDocPath, mainDocContent, 'utf8');

  const nonFmDocPath = path.join(workDir, 's3-non-fm.md');
  const nonFmDocContent = ['---', '', '# Not Frontmatter', '', 'Note: prose between rules.', '', '---', ''].join('\n');
  fs.writeFileSync(nonFmDocPath, nonFmDocContent, 'utf8');

  const { server: delayServer, baseUrl: delayBaseUrl } = await startDelayedImageServer();
  const imgSyncDocPath = path.join(workDir, 's3-img-sync.md');
  const imgSyncLines = [
    '# Image Load Re-Alignment Test',
    '',
    `![Tall 1](${delayBaseUrl}/tall-1.svg?t=${Date.now()})`,
    '',
    `![Tall 2](${delayBaseUrl}/tall-2.svg?t=${Date.now()})`,
    '',
    `![Tall 3](${delayBaseUrl}/tall-3.svg?t=${Date.now()})`,
    '',
    ...Array.from({ length: 18 }, (_, i) => `Sync filler paragraph ${i + 1}.\n`),
    '## Deep Image Sync Target',
    '',
    'TARGET_AFTER_DELAYED_IMAGES_LINE',
    '',
    ...Array.from({ length: 10 }, (_, i) => `Trailing bottom paragraph ${i + 1}.\n`),
  ];
  const imgSyncDocContent = imgSyncLines.join('\n');
  const targetSyncLine = imgSyncDocContent
    .split('\n')
    .findIndex((line) => line.includes('TARGET_AFTER_DELAYED_IMAGES_LINE'));
  fs.writeFileSync(imgSyncDocPath, imgSyncDocContent, 'utf8');

  const preloadPath = path.join(workDir, 's3-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `
    const { contextBridge } = require('electron');
    const initialPath = ${JSON.stringify(mainDocPath)};
    const workDir = ${JSON.stringify(workDir)};
    const baseName = (p) => String(p || '').split(/[\\/]/).pop() || '';
    const state = {
      exportedHtml: null,
      exportedPdfHtml: null,
      pinnedExcerpts: [],
      openedLocalPaths: [],
      openPathCb: null,
      jumpToSourceCb: null,
      files: {
        ${JSON.stringify(mainDocPath)}: ${JSON.stringify(mainDocContent)},
        ${JSON.stringify(nonFmDocPath)}: ${JSON.stringify(nonFmDocContent)},
        ${JSON.stringify(imgSyncDocPath)}: ${JSON.stringify(imgSyncDocContent)},
      },
    };
    contextBridge.exposeInMainWorld('__S3__', {
      getState: () => ({
        exportedHtml: state.exportedHtml,
        exportedPdfHtml: state.exportedPdfHtml,
        pinnedExcerpts: JSON.parse(JSON.stringify(state.pinnedExcerpts)),
        openedLocalPaths: JSON.parse(JSON.stringify(state.openedLocalPaths)),
      }),
      resetExports: () => {
        state.exportedHtml = null;
        state.exportedPdfHtml = null;
      },
      resetPins: () => {
        state.pinnedExcerpts = [];
      },
      openDoc: (p) => state.openPathCb && state.openPathCb(p),
      triggerJumpToSource: (payload) => state.jumpToSourceCb && state.jumpToSourceCb(payload),
    });
    contextBridge.exposeInMainWorld('folioAPI', {
      platform: 'win32',
      getInitialPath: async () => initialPath,
      readFile: async (p) => {
        if (Object.prototype.hasOwnProperty.call(state.files, p)) {
          return {
            ok: true,
            filePath: p,
            dir: workDir,
            name: baseName(p),
            content: state.files[p],
            mtimeMs: 1000,
            encoding: 'utf-8',
            lineEnding: '\\n',
            hasBom: false,
          };
        }
        return { ok: false, error: 'Not found: ' + p };
      },
      writeFile: async (p, content) => {
        state.files[p] = content;
        return { ok: true, mtimeMs: Date.now() };
      },
      statPath: async (p) => {
        if (Object.prototype.hasOwnProperty.call(state.files, p)) {
          return { ok: true, isFile: true, isDirectory: false, ext: '.md' };
        }
        state.openedLocalPaths.push(p);
        return { ok: false };
      },
      readFolderTree: async () => ({ ok: false }),
      openFolderDialog: async () => null,
      openFileDialog: async () => null,
      saveAsDialog: async () => ({ canceled: true }),
      onOpenPathFromOS: (cb) => {
        state.openPathCb = cb;
        return () => { state.openPathCb = null; };
      },
      onFileExternalChange: () => () => {},
      onFolderChanged: () => () => {},
      onRequestClose: () => () => {},
      onUpdateProgress: () => () => {},
      onPinStateChanged: () => () => {},
      onJumpToSource: (cb) => {
        state.jumpToSourceCb = cb;
        return () => { state.jumpToSourceCb = null; };
      },
      confirmClose: () => {},
      setLanguage: () => {},
      setThemeOverlay: () => {},
      watchFile: () => {},
      watchFolder: () => {},
      openExternal: async () => true,
      openLocalPath: async (p) => {
        state.openedLocalPaths.push(p);
        return true;
      },
      revealInExplorer: async () => true,
      getPathForFile: () => '',
      listCustomThemes: async () => [],
      getAttachmentDir: async () => null,
      pinGetState: async () => ({
        items: [],
        activeId: null,
        bounds: { width: 320, height: 420, expandedHeight: 420, collapsed: false, alwaysOnTop: true, opacity: 1 },
        visible: false,
      }),
      pinAddExcerpt: async (excerpt) => {
        state.pinnedExcerpts.push(excerpt);
        return {
          items: state.pinnedExcerpts.map((item, idx) => ({ id: 's3-pin-' + (idx + 1), ...item })),
          activeId: 's3-pin-' + state.pinnedExcerpts.length,
          bounds: { width: 320, height: 420, expandedHeight: 420, collapsed: false, alwaysOnTop: true, opacity: 1 },
          visible: true,
        };
      },
      pinSyncAppearance: async () => {},
      exportPdf: async (html) => {
        state.exportedPdfHtml = html;
        return { ok: true, filePath: 's3-mock.pdf' };
      },
      exportHtml: async (html) => {
        state.exportedHtml = html;
        return { ok: true, filePath: 's3-mock.html' };
      },
      exportPng: async () => ({ canceled: true }),
      checkForUpdate: async () => null,
    });
    `,
    'utf8'
  );

  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 820,
    webPreferences: {
      partition: `s3-preview-export-${Date.now()}`,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[S3 RENDERER]', details.message);
  });

  try {
    await win.loadURL(`${url}/?lang=en`);
    await until(win, `document.querySelector('.preview-pane article h1')?.textContent === 'S3 Main Heading'`);

    // ------------------------------------------------------------------
    // [S3 1/6] PV-01, PV-02, PV-03 (+line offsets), PV-16, RT-09
    // ------------------------------------------------------------------
    const expectedH1Line = mainDocContent.split('\n').indexOf('# S3 Main Heading');
    const expectedTaskLine = mainDocContent.split('\n').indexOf('- [ ] Post-frontmatter task item');

    const renderAudit = await evalJS(`(() => {
      const article = document.querySelector('.preview-pane article');
      const fm = article.querySelector('.folio-frontmatter');
      const fmRows = fm ? Array.from(fm.querySelectorAll('.folio-frontmatter-row')).map((r) => ({
        key: r.querySelector('.folio-frontmatter-key')?.textContent?.trim(),
        val: r.querySelector('.folio-frontmatter-val')?.textContent?.trim(),
      })) : [];
      const h1 = article.querySelector('h1');
      const taskCb = article.querySelector('input.task-list-item-checkbox');
      const outlineTexts = Array.from(document.querySelectorAll('.outline-rail .toc-item')).map((el) => el.textContent.trim());
      const inlineFormulas = Array.from(article.querySelectorAll('.katex annotation'))
        .filter((el) => !el.closest('.katex-block'))
        .map((el) => el.textContent.trim());
      const blockFormulas = Array.from(article.querySelectorAll('.katex-block annotation'))
        .map((el) => el.textContent.trim());
      const paragraphs = Array.from(article.querySelectorAll('p')).map((p) => p.textContent);
      const barePre = Array.from(article.querySelectorAll('pre')).find((pre) => !pre.closest('.code-block-card'));
      const barePreStyle = barePre ? getComputedStyle(barePre) : null;
      const imgs = Array.from(article.querySelectorAll('img')).map((img) => ({
        alt: img.getAttribute('alt'),
        src: img.getAttribute('src'),
      }));
      const uncVideo = article.querySelector('video');
      const uncAudio = article.querySelector('audio');
      const uncSvgImgs = Array.from(article.querySelectorAll('svg image, svg feImage, svg use')).map((el) => ({
        href: el.getAttribute('href'),
        xlinkHref: el.getAttribute('xlink:href'),
      }));
      return {
        hasFm: Boolean(fm),
        fmLine: fm?.getAttribute('data-source-line'),
        fmRows,
        hrCount: article.querySelectorAll('hr').length,
        h1Line: Number(h1?.getAttribute('data-source-line')),
        taskLine: Number(taskCb?.getAttribute('data-task-line')),
        outlineTexts,
        inlineFormulas,
        blockFormulas,
        hasPriceProse: paragraphs.some((t) => t.includes('The price is $100 and the formula is')),
        hasCjkPriceProse: paragraphs.some((t) => t.includes('售价$100，公式为')),
        hasShellProse: paragraphs.some((t) => t.includes('Check $HOME/$USER then solve')),
        hasQuotedShellProse: paragraphs.some((t) => t.includes('$HOME') && t.includes('$USER') && t.includes('in shell configs')),
        hasBacktickParenProse: Array.from(article.querySelectorAll('p')).some(
          (p) => p.textContent.includes('to open and \\\\) to close.') && p.querySelector('code')?.textContent === '\\\\)' && !p.querySelector('.katex')
        ),
        hasDualDollarProse: paragraphs.some((t) => t.includes('$$a$$ and $$b$$')),
        barePreLine: barePre?.getAttribute('data-source-line'),
        barePreOverflowX: barePreStyle?.overflowX,
        barePreBg: barePreStyle?.backgroundColor,
        barePreWidth: barePre?.getBoundingClientRect().width || 0,
        articleWidth: article.getBoundingClientRect().width || 0,
        imgs,
        videoPoster: uncVideo ? uncVideo.getAttribute('poster') : null,
        videoSrc: uncVideo ? uncVideo.getAttribute('src') : null,
        audioSrc: uncAudio ? uncAudio.getAttribute('src') : null,
        uncSvgImgs,
        articleHasEvilHost: article.innerHTML.toLowerCase().includes('evil.host'),
      };
    })()`);

    assert.equal(renderAudit.hasFm, true, 'PV-03: Valid YAML frontmatter must render as .folio-frontmatter card');
    assert.equal(renderAudit.fmLine, '0', 'PV-03: Frontmatter card must start at source line 0');
    assert.deepEqual(renderAudit.fmRows, [
      { key: 'title', val: 'S3 Audit Specification' },
      { key: 'author', val: 'Alice Chen' },
      { key: 'tags', val: 'preview, export' },
    ]);
    assert.equal(renderAudit.hrCount, 0, 'PV-03: YAML frontmatter must NOT render as <hr>');
    assert.equal(renderAudit.h1Line, expectedH1Line, 'PV-03: Heading data-source-line must match exact original line');
    assert.equal(renderAudit.taskLine, expectedTaskLine, 'PV-03: Task checkbox data-task-line must match exact original line');
    assert.deepEqual(
      renderAudit.outlineTexts,
      ['S3 Main Heading', 'Math & Security Section', 'Final Short Section'],
      `PV-03 & PV-13: Outline must exclude frontmatter and empty headings, got: ${JSON.stringify(renderAudit.outlineTexts)}`
    );
    assert.deepEqual(
      renderAudit.inlineFormulas,
      ['x^2', 'x^2', 'E = mc^2'],
      `PV-01: Only real inline formulas should render as KaTeX, got: ${JSON.stringify(renderAudit.inlineFormulas)}`
    );
    assert.equal(renderAudit.hasPriceProse, true, 'PV-01: $100 prose must survive intact');
    assert.equal(renderAudit.hasCjkPriceProse, true, 'PV-01: CJK 售价$100 prose must survive intact');
    assert.equal(renderAudit.hasShellProse, true, 'PV-01: $HOME/$USER prose must survive intact');
    assert.equal(renderAudit.hasQuotedShellProse, true, 'PV-01: Quoted "$HOME" and "$USER" must stay plain text');
    assert.equal(renderAudit.hasBacktickParenProse, true, 'PV-01: \\(...\\) must skip backtick code span');
    assert.equal(renderAudit.hasDualDollarProse, true, 'PV-02: $$a$$ and $$b$$ must stay separate and not merge into one block');
    assert.equal(renderAudit.blockFormulas.length, 2, 'PV-02: Exactly 2 real display math blocks expected');
    assert.ok(renderAudit.barePreLine !== null, 'PV-16: 4-space indented code block must emit data-source-line');
    assert.equal(renderAudit.barePreOverflowX, 'auto', 'PV-16: Bare <pre> must have overflow-x: auto');
    assert.notEqual(renderAudit.barePreBg, 'rgba(0, 0, 0, 0)', 'PV-16: Bare <pre> must have card-consistent background');
    assert.ok(
      renderAudit.barePreWidth <= renderAudit.articleWidth + 2,
      `PV-16: Bare <pre> must not blow out article width (${renderAudit.barePreWidth} vs ${renderAudit.articleWidth})`
    );

    const chartImg = renderAudit.imgs.find((i) => i.alt === 'A -> B');
    assert.ok(chartImg && chartImg.src?.startsWith('folio-file://local?path='), 'Local chart image must resolve');
    for (const uncAlt of ['unc-raw-slash', 'unc-encoded', 'unc-file4', 'unc-backslash']) {
      const uncImg = renderAudit.imgs.find((i) => i.alt === uncAlt);
      assert.ok(uncImg, `Expected UNC img element ${uncAlt}`);
      assert.equal(uncImg.src, null, `RT-09: UNC img ${uncAlt} must have src neutralized, got: ${uncImg.src}`);
    }
    assert.equal(renderAudit.videoPoster, null, 'RT-09: <video poster="//evil.host/..."> must be neutralized in Preview DOM');
    assert.equal(renderAudit.videoSrc, null, 'RT-09: <video src="file://evil.host/..."> must be neutralized in Preview DOM');
    assert.equal(renderAudit.audioSrc, null, 'RT-09: <audio src="%5C%5Cevil.host..."> must be neutralized in Preview DOM');
    for (const svgItem of renderAudit.uncSvgImgs) {
      assert.equal(svgItem.href, null, 'RT-09: SVG <image>/<use> href with UNC must be neutralized');
      assert.equal(svgItem.xlinkHref, null, 'RT-09: SVG <image>/<use> xlink:href with UNC must be neutralized');
    }
    assert.equal(renderAudit.articleHasEvilHost, false, 'RT-09: Zero evil.host UNC URLs may survive anywhere in Preview DOM');

    // Verify clicking the post-frontmatter task checkbox toggles the EXACT line in source
    await evalJS(`document.querySelector('.preview-pane input.task-list-item-checkbox')?.click()`);
    await until(win, `document.querySelector('.preview-pane input.task-list-item-checkbox')?.checked === true`);
    await evalJS(`document.querySelector('[data-view-mode="split"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const toggledLine = await evalJS(`document.querySelector('.editor-textarea').value.split('\\n')[${expectedTaskLine}]`);
    assert.equal(toggledLine, '- [x] Post-frontmatter task item', 'PV-03: Toggling checkbox after frontmatter must mutate exact original line');
    // Toggle back to Read mode
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `!document.querySelector('.editor-textarea')`);

    // Verify non-frontmatter `---` + blank + `# Not Frontmatter` + `---` is NOT misclassified as frontmatter
    await evalJS(`window.__S3__.openDoc(${JSON.stringify(nonFmDocPath)})`);
    await until(win, `document.querySelector('.preview-pane article h1')?.textContent === 'Not Frontmatter'`);
    const nonFmAudit = await evalJS(`({
      fmCount: document.querySelectorAll('.preview-pane .folio-frontmatter').length,
      hrCount: document.querySelectorAll('.preview-pane article hr').length,
    })`);
    assert.equal(nonFmAudit.fmCount, 0, 'PV-03: Non-YAML --- prose must NOT render as frontmatter card');
    assert.equal(nonFmAudit.hrCount, 2, 'PV-03: Non-YAML --- rules must render as 2 <hr> elements');

    // Switch back to S3 main tab
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find((el) => el.textContent.includes('s3-main'))?.click()`);
    await until(win, `document.querySelector('.preview-pane article h1')?.textContent === 'S3 Main Heading'`);
    console.log('PASS [S3 1/6] PV-01/02/03/16 & RT-09: math guards, frontmatter card + exact line numbers, indented pre, UNC neutralization');

    // ------------------------------------------------------------------
    // [S3 2/6] Real Geometry: PV-17 (.katex-toolbar), RT-07 (long code info), PV-19 (table-width-btn canExpand)
    // ------------------------------------------------------------------
    const pv17Geom = await evalJS(`(() => {
      const blocks = Array.from(document.querySelectorAll('.preview-pane .katex-block'));
      const first = blocks[0];
      const wide = blocks[1];
      const pin1 = first.querySelector('.katex-toolbar .excerpt-pin-btn');
      const disp1 = first.querySelector('.katex-display');
      const tag1 = first.querySelector('.katex-tag, .tag');
      pin1.focus();
      const pin1Rect = pin1.getBoundingClientRect();
      const disp1Rect = disp1.getBoundingClientRect();
      const tag1Rect = tag1 ? tag1.getBoundingClientRect() : null;

      // Test wide math horizontal scroll: sticky .katex-toolbar button stays visible inside block viewport
      wide.scrollLeft = 220;
      const pin2 = wide.querySelector('.katex-toolbar .excerpt-pin-btn');
      pin2.focus();
      const wideRect = wide.getBoundingClientRect();
      const pin2Rect = pin2.getBoundingClientRect();
      return {
        pin1Bottom: pin1Rect.bottom,
        disp1Top: disp1Rect.top,
        tag1Top: tag1Rect ? tag1Rect.top : null,
        wideCanScroll: wide.scrollWidth > wide.clientWidth + 100,
        wideScrollLeft: wide.scrollLeft,
        pin2Left: pin2Rect.left,
        pin2Right: pin2Rect.right,
        wideLeft: wideRect.left,
        wideRight: wideRect.right,
      };
    })()`);
    assert.ok(
      pv17Geom.pin1Bottom <= pv17Geom.disp1Top + 1,
      `PV-17: Math Pin button must sit cleanly above .katex-display without overlap (${JSON.stringify(pv17Geom)})`
    );
    assert.notEqual(pv17Geom.tag1Top, null, 'PV-17: Equation \\tag{1} element (.katex-tag) must exist');
    assert.ok(
      pv17Geom.pin1Bottom <= pv17Geom.tag1Top + 1,
      `PV-17: Math Pin button must never overlap \\tag{1} (${JSON.stringify(pv17Geom)})`
    );
    assert.equal(
      pv17Geom.wideCanScroll,
      true,
      `PV-17: Wide equation must genuinely overflow horizontally to test sticky toolbar (${JSON.stringify(pv17Geom)})`
    );
    assert.ok(
      pv17Geom.wideScrollLeft >= 100,
      `PV-17: Wide equation must scroll horizontally (${JSON.stringify(pv17Geom)})`
    );
    assert.ok(
      pv17Geom.pin2Left >= pv17Geom.wideLeft - 1 && pv17Geom.pin2Right <= pv17Geom.wideRight + 1,
      `PV-17: Sticky .katex-toolbar Pin button must stay inside wide equation viewport on h-scroll (${JSON.stringify(pv17Geom)})`
    );

    // PV-19: In 'narrow' mode at wide 1440px viewport, 7-col table CAN expand -> .table-width-btn visible
    await evalJS(`document.querySelector('[data-action="appearance-menu"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-settings-tab="typography"]'))`);
    await evalJS(`document.querySelector('[data-settings-tab="typography"]')?.click()`);
    await sleep(60);
    await evalJS(`Array.from(document.querySelectorAll('.popover-menu .choice-btn')).find((b) => b.textContent.trim() === 'Narrow')?.click()`);
    await sleep(180);
    const wideViewportTableBtn = await evalJS(`(() => {
      const btn = document.querySelector('.preview-pane .table-scroll .table-width-btn');
      return { hidden: btn?.hidden, text: btn?.textContent?.trim() };
    })()`);
    assert.equal(wideViewportTableBtn.hidden, false, 'PV-19: Narrow reading width on 1440px window CAN expand -> toggle button visible');

    // Switch to 'Wide' reading width and shrink window to 820x620 so 7-col table CANNOT expand -> button MUST hide!
    await evalJS(`Array.from(document.querySelectorAll('.popover-menu .choice-btn')).find((b) => b.textContent.trim() === 'Wide')?.click()`);
    await evalJS(`document.querySelector('[data-action="appearance-menu"]')?.click()`);
    win.setSize(820, 620);
    await sleep(240);
    const narrowViewportTableBtn = await evalJS(`(() => {
      const wrap = document.querySelector('.preview-pane .table-scroll');
      const btn = wrap?.querySelector('.table-width-btn');
      return {
        hidden: btn?.hidden,
        parentW: wrap?.parentElement?.clientWidth || 0,
        wrapW: wrap?.getBoundingClientRect().width || 0,
      };
    })()`);
    assert.equal(
      narrowViewportTableBtn.hidden,
      true,
      `PV-19: Wide reading width on narrow 820px window cannot expand -> toggle button must be hidden (${JSON.stringify(narrowViewportTableBtn)})`
    );

    // RT-07: In Split mode at narrow 820x620 window, long fence info string must truncate with ellipsis
    // and Pin/Copy buttons must stay single-line (never crushed into vertical 1-char columns)
    await evalJS(`document.querySelector('[data-view-mode="split"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await sleep(180);
    const rt07Geom = await evalJS(`(() => {
      const card = document.querySelector('.preview-pane .code-block-card');
      const lang = card.querySelector('.code-block-lang');
      const actions = card.querySelector('.card-header-actions');
      const pinBtn = card.querySelector('.excerpt-pin-btn');
      const copyBtn = card.querySelector('.code-copy-btn[data-copy-b64]');
      const langCs = getComputedStyle(lang);
      const langRect = lang.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      const pinRect = pinBtn.getBoundingClientRect();
      const copyRect = copyBtn.getBoundingClientRect();
      return {
        textOverflow: langCs.textOverflow,
        whiteSpace: langCs.whiteSpace,
        langRight: langRect.right,
        actionsLeft: actionsRect.left,
        pinHeight: pinRect.height,
        pinWidth: pinRect.width,
        copyHeight: copyRect.height,
        copyWidth: copyRect.width,
      };
    })()`);
    assert.equal(rt07Geom.textOverflow, 'ellipsis', 'RT-07: .code-block-lang must use text-overflow: ellipsis');
    assert.ok(rt07Geom.langRight <= rt07Geom.actionsLeft + 2, `RT-07: Lang label must not collide with actions (${JSON.stringify(rt07Geom)})`);
    assert.ok(rt07Geom.pinHeight <= 32 && rt07Geom.pinWidth >= 30, `RT-07: Pin button must not wrap vertically (${JSON.stringify(rt07Geom)})`);
    assert.ok(rt07Geom.copyHeight <= 32 && rt07Geom.copyWidth >= 30, `RT-07: Copy button must not wrap vertically (${JSON.stringify(rt07Geom)})`);

    // Restore 1440x820 Read mode with Comfortable reading width
    win.setSize(1440, 820);
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `!document.querySelector('.editor-textarea')`);
    await evalJS(`document.querySelector('[data-action="appearance-menu"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-settings-tab="typography"]'))`);
    await evalJS(`document.querySelector('[data-settings-tab="typography"]')?.click()`);
    await sleep(60);
    await evalJS(`Array.from(document.querySelectorAll('.popover-menu .choice-btn')).find((b) => b.textContent.trim() === 'Normal')?.click()`);
    await evalJS(`document.querySelector('[data-action="appearance-menu"]')?.click()`);
    await sleep(200);
    console.log('PASS [S3 2/6] Geometry verified: PV-17 sticky .katex-toolbar, RT-07 code header non-crushing, PV-19 canExpand guard');

    // ------------------------------------------------------------------
    // [S3 3/6] Real Exports: PV-07 (multi-page PDF), PV-08 (HTML table state stripped), RT-09, EL-11, PV-17
    // ------------------------------------------------------------------
    // Force live viewport table state onto the live Preview table before exporting to prove PV-08 strips it!
    await evalJS(`(() => {
      const wrap = document.querySelector('.preview-pane .table-scroll');
      wrap.classList.add('is-wide-table', 'has-hscroll', 'is-compact-override', 'is-many-cols');
      wrap.dataset.userTableWidth = 'wide';
      wrap.querySelectorAll('th').forEach((th) => { th.style.minWidth = '220px'; });
    })()`);

    await evalJS(`window.__S3__.resetExports(); document.querySelector('[data-action="export-menu"]')?.click()`);
    await sleep(60);
    await evalJS(`Array.from(document.querySelectorAll('.menu-item')).find((el) => el.textContent.includes('HTML'))?.click()`);
    const exportedHtmlRaw = await until(win, `window.__S3__.getState().exportedHtml`, 10000);
    const exportedHtmlInlined = await inlineLocalImagesInHtml(exportedHtmlRaw);

    const htmlExportAudit = await evalJS(`(() => {
      const doc = new DOMParser().parseFromString(${JSON.stringify(exportedHtmlInlined)}, 'text/html');
      const wrap = doc.querySelector('.table-scroll');
      const ths = Array.from(doc.querySelectorAll('.table-scroll th'));
      const imgs = Array.from(doc.querySelectorAll('img')).map((img) => ({
        alt: img.getAttribute('alt'),
        src: img.getAttribute('src'),
      }));
      return {
        wrapClasses: wrap ? Array.from(wrap.classList) : [],
        hasUserWidthAttr: wrap?.hasAttribute('data-user-table-width') || false,
        anyMinWidth: ths.some((th) => Boolean(th.style.minWidth)),
        katexToolbarCount: doc.querySelectorAll('.katex-toolbar').length,
        tableToolbarCount: doc.querySelectorAll('.table-toolbar').length,
        imgs,
      };
    })()`);

    assert.equal(htmlExportAudit.wrapClasses.includes('is-wide-table'), false, 'PV-08: Standalone HTML must strip is-wide-table');
    assert.equal(htmlExportAudit.wrapClasses.includes('has-hscroll'), false, 'PV-08: Standalone HTML must strip has-hscroll');
    assert.equal(htmlExportAudit.wrapClasses.includes('is-compact-override'), false, 'PV-08: Standalone HTML must strip is-compact-override');
    assert.equal(htmlExportAudit.wrapClasses.includes('is-many-cols'), false, 'PV-08: Standalone HTML must strip is-many-cols');
    assert.equal(htmlExportAudit.hasUserWidthAttr, false, 'PV-08: Standalone HTML must strip data-user-table-width');
    assert.equal(htmlExportAudit.anyMinWidth, false, 'PV-08: Standalone HTML must strip inline th minWidth');
    assert.equal(htmlExportAudit.katexToolbarCount, 0, 'PV-17: Standalone HTML must strip .katex-toolbar');
    assert.equal(htmlExportAudit.tableToolbarCount, 0, 'Standalone HTML must strip .table-toolbar');

    const expectedChartDataUri = `data:image/png;base64,${chartBytes.toString('base64')}`;
    const inlinedArrowImg = htmlExportAudit.imgs.find((i) => i.alt === 'A -> B');
    assert.equal(
      inlinedArrowImg?.src,
      expectedChartDataUri,
      'EL-11: <img alt="A -> B"> must inline cleanly to Base64 data URI in standalone HTML export'
    );
    assert.equal(exportedHtmlInlined.includes('//evil.host'), false, 'RT-09: Standalone HTML export must contain zero UNC URLs');
    assert.equal(exportedHtmlInlined.includes('%5C%5Cevil.host'), false, 'RT-09: Standalone HTML export must contain zero encoded UNC URLs');
    assert.equal(exportedHtmlInlined.toLowerCase().includes('evil.host'), false, 'RT-09: Standalone HTML export must neutralize video poster/src, audio src, and SVG image/use UNC URIs');

    // Direct exportHtml fallback path check: verify standalone HTML export from non-DOM fallbackHtml
    // also neutralizes <video poster="//evil.host/..."> and <svg><image href="file://evil.host/...">!
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await evalJS(`document.querySelector('[data-view-mode="edit"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="source"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="source"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '<video poster="//evil.host/share/p.png"></video>\\n\\n<svg><image href="file://evil.host/share/s.png"/></svg>');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(80);
    await evalJS(`window.__S3__.resetExports(); document.querySelector('[data-action="export-menu"]')?.click()`);
    await sleep(60);
    await evalJS(`Array.from(document.querySelectorAll('.menu-item')).find((el) => el.textContent.includes('HTML'))?.click()`);
    const fallbackExportHtml = await until(win, `window.__S3__.getState().exportedHtml`, 10000);
    assert.equal(
      fallbackExportHtml.toLowerCase().includes('evil.host'),
      false,
      'RT-09: Edit-mode standalone HTML export must neutralize <video poster> and <svg><image href> UNC URIs'
    );
    // Close temporary draft tab cleanly and return to s3-main Read mode for PDF check
    await evalJS(`(() => {
      const origConfirm = window.confirm;
      window.confirm = () => true;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', ctrlKey: true, bubbles: true }));
      window.confirm = origConfirm;
    })()`);
    await sleep(120);
    await evalJS(`Array.from(document.querySelectorAll('.doc-tab')).find((el) => el.textContent.includes('s3-main'))?.click()`);
    await sleep(80);
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `document.querySelector('.preview-pane article h1')?.textContent === 'S3 Main Heading'`);

    // Trigger PDF export & print in a hidden BrowserWindow to prove 92-line code block paginates across >= 2 pages!
    await evalJS(`window.__S3__.resetExports(); document.querySelector('[data-action="export-menu"]')?.click()`);
    await sleep(60);
    await evalJS(`Array.from(document.querySelectorAll('.menu-item')).find((el) => el.textContent.includes('PDF'))?.click()`);
    const exportedPdfHtml = await until(win, `window.__S3__.getState().exportedPdfHtml`, 10000);
    assert.ok(
      exportedPdfHtml.includes('.md-body .code-block-card') &&
        exportedPdfHtml.includes('overflow: visible !important') &&
        exportedPdfHtml.includes('break-inside: auto !important'),
      'PV-07: PDF export CSS must override .code-block-card overflow: visible and break-inside: auto'
    );
    assert.equal(exportedPdfHtml.includes('//evil.host'), false, 'RT-09: PDF export HTML must contain zero UNC URLs');

    // Extract ONLY the 92-line .code-block-card into the exported PDF template so page count >= 2
    // strictly proves multi-page code-block pagination (not filler paragraphs below it).
    const codeOnlyPdfHtml = await evalJS(`(() => {
      const doc = new DOMParser().parseFromString(${JSON.stringify(exportedPdfHtml)}, 'text/html');
      const cards = Array.from(doc.querySelectorAll('.code-block-card'));
      const tallCard = cards.find((c) => c.textContent.includes('pdfPaginationLine_92'));
      const body = doc.querySelector('article.md-body');
      body.innerHTML = '';
      body.appendChild(tallCard);
      return '<!DOCTYPE html>' + doc.documentElement.outerHTML;
    })()`);
    const pdfHtmlPath = path.join(workDir, 's3-pdf-check.html');
    fs.writeFileSync(pdfHtmlPath, codeOnlyPdfHtml, 'utf8');
    const pdfWin = new BrowserWindow({
      show: false,
      width: 900,
      height: 1100,
      webPreferences: {
        partition: `s3-pdf-print-${Date.now()}`,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    try {
      await pdfWin.loadFile(pdfHtmlPath);
      const pdfBuf = await pdfWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
      const pdfPageCount = (pdfBuf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
      assert.ok(
        pdfPageCount >= 2,
        `PV-07: Single 92-line .code-block-card PDF must paginate across >= 2 pages (not clip after page 1), got ${pdfPageCount}`
      );
    } finally {
      if (!pdfWin.isDestroyed()) pdfWin.destroy();
    }
    console.log('PASS [S3 3/6] Real Exports verified: PV-07 multi-page PDF pagination, PV-08 HTML table cleanup, RT-09 zero UNC, EL-11 alt="A -> B"');

    // ------------------------------------------------------------------
    // [S3 4/6] PreviewPane: PV-12, PV-13, PV-20, PV-11, PV-09
    // ------------------------------------------------------------------
    // PV-12: Case-insensitive #FINAL-SHORT-SECTION anchor click scrolls to #final-short-section
    await evalJS(`(() => {
      const pane = document.querySelector('.preview-pane');
      pane.scrollTo({ top: 0, behavior: 'instant' });
      const link = Array.from(document.querySelectorAll('.preview-pane a[href]')).find((a) => a.getAttribute('href') === '#FINAL-SHORT-SECTION');
      link.click();
    })()`);
    await until(win, `document.querySelector('.preview-pane').scrollTop > 200`, 5000);

    // PV-13: Scroll all the way to the bottom -> final short TOC heading must activate in Outline!
    await evalJS(`(() => {
      const pane = document.querySelector('.preview-pane');
      pane.scrollTo({ top: pane.scrollHeight, behavior: 'instant' });
      pane.dispatchEvent(new Event('scroll'));
    })()`);
    await until(
      win,
      `document.querySelector('.outline-rail .toc-item.active')?.textContent?.trim() === 'Final Short Section'`,
      5000
    );

    // PV-20: FindBar callout title boundary — searching "NoteAlphaCallout" across .folio-alert-title + <p> must find 0 hits
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
    await until(win, `Boolean(document.querySelector('.find-input'))`);
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'NoteAlphaCallout');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(120);
    const crossCalloutHits = await evalJS(`document.querySelectorAll('.preview-pane mark.folio-find-hit').length`);
    assert.equal(crossCalloutHits, 0, 'PV-20: Find marks must never bridge across .folio-alert-title and body <p>');

    // Search valid word inside callout body -> must highlight cleanly, and closing must normalize text nodes cleanly
    await evalJS(`(() => {
      const input = document.querySelector('.find-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'AlphaCallout');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `document.querySelectorAll('.preview-pane mark.folio-find-hit').length === 1`);
    await evalJS(`Array.from(document.querySelectorAll('.find-bar button')).pop()?.click()`);
    await until(win, `!document.querySelector('.find-bar')`);
    const postClearMarks = await evalJS(`document.querySelectorAll('.preview-pane mark.folio-find-hit').length`);
    assert.equal(postClearMarks, 0, 'PV-20: Closing FindBar must clear all marks');

    // PV-11: Multi-block selection pin keeps sourceLine/sourceHeading; <pre><code> & <table> selection pins keep wrappers
    await evalJS(`window.__S3__.resetPins()`);
    // 11a: Multi-block selection across 2 paragraphs
    await evalJS(`(() => {
      const ps = Array.from(document.querySelectorAll('.preview-pane article p'));
      const p1 = ps.find((p) => p.textContent.includes('Multi-block pin paragraph one'));
      const p2 = ps.find((p) => p.textContent.includes('Multi-block pin paragraph two'));
      const range = document.createRange();
      range.setStart(p1.firstChild, 0);
      range.setEnd(p2.firstChild, p2.firstChild.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      p1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    })()`);
    await until(win, `Boolean(document.querySelector('[data-action="pin-selection"]'))`);
    await evalJS(`document.querySelector('[data-action="pin-selection"]')?.click()`);
    await until(win, `window.__S3__.getState().pinnedExcerpts.length === 1`);

    // 11b: Selection strictly inside <pre><code>
    await evalJS(`(() => {
      const code = document.querySelector('.preview-pane .code-block-card pre code');
      const range = document.createRange();
      range.selectNodeContents(code);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      code.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    })()`);
    await until(win, `Boolean(document.querySelector('[data-action="pin-selection"]'))`);
    await evalJS(`document.querySelector('[data-action="pin-selection"]')?.click()`);
    await until(win, `window.__S3__.getState().pinnedExcerpts.length === 2`);

    // 11c: Selection strictly inside <table> across two <td> cells
    await evalJS(`(() => {
      const tds = document.querySelectorAll('.preview-pane .table-scroll tbody tr:first-child td');
      const range = document.createRange();
      range.setStart(tds[0].firstChild, 0);
      range.setEnd(tds[1].firstChild, tds[1].firstChild.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      tds[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    })()`);
    await until(win, `Boolean(document.querySelector('[data-action="pin-selection"]'))`);
    await evalJS(`document.querySelector('[data-action="pin-selection"]')?.click()`);
    await until(win, `window.__S3__.getState().pinnedExcerpts.length === 3`);

    const pv11Pins = await evalJS(`window.__S3__.getState().pinnedExcerpts`);
    assert.ok(
      typeof pv11Pins[0].sourceLine === 'number' && pv11Pins[0].sourceLine > 0,
      `PV-11: Multi-block selection pin must retain sourceLine, got: ${JSON.stringify(pv11Pins[0])}`
    );
    assert.equal(
      pv11Pins[0].sourceHeading,
      'Math & Security Section',
      `PV-11: Multi-block selection pin must retain sourceHeading, got: ${pv11Pins[0].sourceHeading}`
    );
    assert.ok(
      /<pre\b/i.test(pv11Pins[1].html) && /<code\b/i.test(pv11Pins[1].html),
      `PV-11: Selection inside <pre><code> must retain <pre><code> wrappers, got: ${pv11Pins[1].html}`
    );
    assert.ok(
      /<table\b/i.test(pv11Pins[2].html) && /<td\b/i.test(pv11Pins[2].html),
      `PV-11: Selection inside <table> must retain <table>/<td> wrappers, got: ${pv11Pins[2].html}`
    );

    // PV-12 & RT-09: Unsaved tab (`dirPath === null`) supports POSIX absolute local link AND neutralizes UNC img
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await evalJS(`document.querySelector('[data-view-mode="split"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '# Unsaved Draft\\n\\n[Posix Abs](/tmp/s3-posix.md#Anchor)\\n\\n![unsaved-unc](//evil.host/share/unsaved.png)');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('.preview-pane a[href="/tmp/s3-posix.md#Anchor"]'))`);
    const unsavedUncSrc = await evalJS(`document.querySelector('.preview-pane img[alt="unsaved-unc"]')?.getAttribute('src')`);
    assert.equal(unsavedUncSrc, null, 'RT-09: Unsaved tab (dirPath === null) must still neutralize raw UNC img src');
    await evalJS(`document.querySelector('.preview-pane a[href="/tmp/s3-posix.md#Anchor"]')?.click()`);
    await until(
      win,
      `window.__S3__.getState().openedLocalPaths.some((p) => p === '/tmp/s3-posix.md')`,
      4000
    );

    // PV-09: Image-rich document jump-to-source re-aligns automatically when delayed images load inside 800ms window
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `!document.querySelector('.editor-textarea')`);
    await evalJS(`window.__S3__.openDoc(${JSON.stringify(imgSyncDocPath)})`);
    await until(win, `document.querySelector('.preview-pane article h1')?.textContent === 'Image Load Re-Alignment Test'`);
    // Fire jump-to-source immediately while delayed tall SVGs are still loading
    await evalJS(`window.__S3__.triggerJumpToSource({
      filePath: ${JSON.stringify(imgSyncDocPath)},
      sourceLine: ${targetSyncLine},
      heading: 'Deep Image Sync Target',
    })`);
    // Wait until all 3 tall delayed images have loaded and PV-09 re-aligned scrollTop
    await until(
      win,
      `Array.from(document.querySelectorAll('.preview-pane article img')).every((img) => img.complete && img.naturalHeight >= 400)`,
      5000
    );
    await sleep(120);
    const pv09Check = await evalJS(`(() => {
      const pane = document.querySelector('.preview-pane');
      const paneRect = pane.getBoundingClientRect();
      const target = Array.from(document.querySelectorAll('.preview-pane article p')).find((p) =>
        p.textContent.includes('TARGET_AFTER_DELAYED_IMAGES_LINE')
      );
      const tRect = target.getBoundingClientRect();
      return {
        scrollTop: pane.scrollTop,
        relTop: tRect.top - paneRect.top,
        paneHeight: paneRect.height,
      };
    })()`);
    assert.ok(
      pv09Check.scrollTop >= 1200 && pv09Check.relTop >= -40 && pv09Check.relTop <= pv09Check.paneHeight - 40,
      `PV-09: Target line must stay aligned inside viewport after delayed tall images push height (${JSON.stringify(pv09Check)})`
    );
    console.log('PASS [S3 4/6] PreviewPane verified: PV-12 anchors/POSIX abs, PV-13 bottom scroll-spy, PV-20 callout find, PV-11 pin wrappers, PV-09 image sync');

    // ------------------------------------------------------------------
    // [S3 5/6] PinBoardApp (?window=pin at narrow 320x420): PV-14, PV-15, PV-18, EL-08
    // ------------------------------------------------------------------
    let pinState = createDefaultPinState();
    const wideTableAndMermaidHtml = [
      '<p id="pin-selectable">Selectable PinBoard reference text for PV-15 stability verification.</p>',
      '<div class="table-scroll has-hscroll is-wide-table" data-user-table-width="wide">',
      '  <div class="table-toolbar"><button class="excerpt-pin-btn">Pin</button></div>',
      '  <table><thead><tr>',
      '    <th style="min-width: 240px">FirstCol</th><th style="min-width: 180px">Col2</th><th style="min-width: 180px">Col3</th><th style="min-width: 180px">Col4</th>',
      '  </tr></thead><tbody><tr><td>Row1A</td><td>Row1B</td><td>Row1C</td><td>Row1D</td></tr></tbody></table>',
      '</div>',
      '<div class="mermaid-card"><div class="mermaid-canvas" data-mermaid-b64="' +
        Buffer.from('flowchart LR\n  PinA --> PinB', 'utf8').toString('base64') +
        '"></div></div>',
      ...Array.from({ length: 24 }, (_, i) => `<p>Scrollable pin body line ${i + 1}</p>`),
    ].join('');

    pinState = addExcerptToState(pinState, {
      title: 'Tab 6 Overflow',
      kind: 'selection',
      html: '<p>Tab 6 content</p>',
      plainText: 'Tab 6 content',
      sourceFilePath: mainDocPath,
      sourceFileName: 's3-main.md',
      sourceHeading: 'S3',
      sourceLine: 10,
    });
    for (let t = 5; t >= 2; t--) {
      pinState = addExcerptToState(pinState, {
        title: `Pin Tab Number ${t}`,
        kind: 'selection',
        html: Array.from({ length: 20 }, (_, i) => `<p>Tab ${t} line ${i + 1}</p>`).join(''),
        plainText: `Tab ${t} text`,
        sourceFilePath: mainDocPath,
        sourceFileName: 's3-main.md',
        sourceHeading: 'S3',
        sourceLine: 10,
      });
    }
    pinState = addExcerptToState(pinState, {
      title: 'Wide Table & Mermaid',
      kind: 'selection',
      html: wideTableAndMermaidHtml,
      plainText: 'Wide Table & Mermaid text',
      sourceFilePath: mainDocPath,
      sourceFileName: 's3-main.md',
      sourceHeading: 'S3',
      sourceLine: 10,
    });
    assert.equal(pinState.items.length, 6, 'EL-08: All 6 distinct selection excerpts on same line must coexist');

    const pinPreloadPath = path.join(workDir, 's3-pin-preload.cjs');
    fs.writeFileSync(
      pinPreloadPath,
      `
      const { contextBridge } = require('electron');
      let state = ${JSON.stringify({ ...pinState, visible: true })};
      let stateCb = null;
      const emit = () => {
        if (stateCb) stateCb(JSON.parse(JSON.stringify(state)));
      };
      contextBridge.exposeInMainWorld('folioAPI', {
        platform: 'win32',
        pinGetState: async () => JSON.parse(JSON.stringify(state)),
        pinGetAppearance: async () => ({
          theme: 'claude-light',
          fontStyle: 'editorial',
          customFontFamily: '',
          fontFallbackChain: [],
          codeFontFamily: '',
          codeFontFallbackChain: [],
          fontSize: 15,
          language: 'en',
        }),
        onPinStateChanged: (cb) => {
          stateCb = cb;
          return () => { stateCb = null; };
        },
        onPinAppearanceChanged: () => () => {},
        pinSetOpacity: async (opacity) => {
          state = { ...state, bounds: { ...state.bounds, opacity } };
          emit();
        },
        pinSetAlwaysOnTop: async (alwaysOnTop) => {
          state = { ...state, bounds: { ...state.bounds, alwaysOnTop } };
          emit();
        },
        pinToggleCollapse: async () => {
          state = { ...state, bounds: { ...state.bounds, collapsed: !state.bounds.collapsed } };
          emit();
        },
        pinSelectExcerpt: async (id) => {
          state = { ...state, activeId: id };
          emit();
        },
        pinRemoveExcerpt: async (id) => {
          const nextItems = state.items.filter((i) => i.id !== id);
          state = {
            ...state,
            items: nextItems,
            activeId: state.activeId === id ? (nextItems[0]?.id || null) : state.activeId,
          };
          emit();
        },
        pinClearExcerpts: async () => {
          state = { ...state, items: [], activeId: null };
          emit();
        },
        pinHide: async () => {},
        pinSetHovering: () => {},
        pinJumpToSource: async () => {},
        openExternal: async () => true,
      });
      `,
      'utf8'
    );

    const pinWin = new BrowserWindow({
      show: false,
      width: 320,
      height: 420,
      webPreferences: {
        partition: `s3-pinboard-${Date.now()}`,
        preload: pinPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    const evalPin = (code) => pinWin.webContents.executeJavaScript(code, true);
    try {
      await pinWin.loadURL(`${url}/?window=pin`);
      await until(pinWin, `Boolean(document.querySelector('.pin-md-body .mermaid-canvas svg'))`, 10000);

      // PV-14: Wide table inside 320px PinBoard must NOT have sticky 1st col or 240px min-width
      const pv14Audit = await evalPin(`(() => {
        const wrap = document.querySelector('.pin-md-body .table-scroll');
        const th1 = wrap?.querySelector('th:first-child');
        const cs = th1 ? getComputedStyle(th1) : null;
        return {
          hasHscroll: wrap?.classList.contains('has-hscroll'),
          position: cs?.position,
          inlineMinWidth: th1?.style.minWidth || '',
          computedMinWidth: cs?.minWidth || '',
          toolbarCount: document.querySelectorAll('.pin-md-body .table-toolbar').length,
        };
      })()`);
      assert.equal(pv14Audit.hasHscroll, false, 'PV-14: PinBoard must strip .has-hscroll from pinned table');
      assert.equal(pv14Audit.position, 'static', `PV-14: First column in PinBoard must be static, got ${pv14Audit.position}`);
      assert.equal(pv14Audit.inlineMinWidth, '', 'PV-14: PinBoard must clear large inline minWidth on <th>');
      assert.equal(pv14Audit.toolbarCount, 0, 'PinBoard must strip .table-toolbar');

      // PV-15: Select text & capture Mermaid SVG ref, then toggle opacity, always-on-top, and delete inactive tab 6
      await evalPin(`(() => {
        window.__S3_PIN_SVG__ = document.querySelector('.pin-md-body .mermaid-canvas svg');
        const p = document.getElementById('pin-selectable');
        const range = document.createRange();
        range.setStart(p.firstChild, 0);
        range.setEnd(p.firstChild, 20);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      })()`);
      await evalPin(`document.querySelector('[data-pin-action="cycle-opacity"]')?.click()`);
      await sleep(80);
      await evalPin(`document.querySelector('[data-pin-action="toggle-top"]')?.click()`);
      await sleep(80);
      await evalPin(`(() => {
        const removeBtns = document.querySelectorAll('.pin-tab-remove');
        removeBtns[removeBtns.length - 1]?.click();
      })()`);
      await sleep(120);

      const pv15Audit = await evalPin(`({
        sameSvgNode: document.querySelector('.pin-md-body .mermaid-canvas svg') === window.__S3_PIN_SVG__,
        selectedText: window.getSelection()?.toString() || '',
        tabCount: document.querySelectorAll('.pin-tab-pill').length,
      })`);
      assert.equal(pv15Audit.sameSvgNode, true, 'PV-15: Opacity/AlwaysOnTop/other-tab delete must NOT re-render/flash Mermaid SVG');
      assert.equal(
        pv15Audit.selectedText,
        'Selectable PinBoard ',
        `PV-15: Opacity/AlwaysOnTop/other-tab delete must NOT wipe active text selection, got ${JSON.stringify(pv15Audit.selectedText)}`
      );
      assert.equal(pv15Audit.tabCount, 5, 'Deleting inactive tab must leave 5 remaining tabs');

      // PV-18: Wheel-to-horizontal scroll on .pin-tabs-list + scrollTop reset on tab switch
      const pv18Audit = await evalPin(`(() => {
        const list = document.querySelector('.pin-tabs-list');
        const beforeLeft = list.scrollLeft;
        const overflow = list.scrollWidth > list.clientWidth;
        const ev = new WheelEvent('wheel', { deltaY: 140, bubbles: true, cancelable: true });
        list.dispatchEvent(ev);
        const afterLeft = list.scrollLeft;

        const scroller = document.querySelector('.pin-content-scroll');
        scroller.scrollTop = 180;
        const scrollBeforeSwitch = scroller.scrollTop;
        return { overflow, prevented: ev.defaultPrevented, beforeLeft, afterLeft, scrollBeforeSwitch };
      })()`);
      assert.equal(pv18Audit.overflow, true, 'PV-18: 5+ tabs in 320px PinBoard must overflow horizontally');
      assert.equal(pv18Audit.prevented, true, 'PV-18: Wheel event on overflowing .pin-tabs-list must be handled');
      assert.ok(pv18Audit.afterLeft > pv18Audit.beforeLeft, `PV-18: Wheel must scroll .pin-tabs-list horizontally (${JSON.stringify(pv18Audit)})`);
      assert.ok(pv18Audit.scrollBeforeSwitch >= 120, 'PV-18: Content must be scrolled down before tab switch');

      await evalPin(`document.querySelectorAll('.pin-tab-select')[1]?.click()`);
      await until(pinWin, `document.querySelector('.pin-md-body')?.textContent?.includes('Tab 2 line 1')`);
      const scrollAfterSwitch = await evalPin(`document.querySelector('.pin-content-scroll')?.scrollTop`);
      assert.equal(scrollAfterSwitch, 0, `PV-18: Switching PinBoard tabs must reset scrollTop to 0, got ${scrollAfterSwitch}`);
    } finally {
      if (!pinWin.isDestroyed()) pinWin.destroy();
    }
    console.log('PASS [S3 5/6] PinBoardApp verified: PV-14 wide table cleanup, PV-15 stable render/selection, PV-18 wheel tabs & scrollTop reset, EL-08');

    // ------------------------------------------------------------------
    // [S3 6/6] Live Preview RT-09 UNC image neutralization sanity check
    // ------------------------------------------------------------------
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
    await evalJS(`document.querySelector('[data-view-mode="edit"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="live"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="live"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('[data-editor-mode="source"]');
      ta?.click();
    })()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '![lp-unc1](%5C%5Cevil.host%5Cshare%5Ca.png)\\n\\n![lp-unc2](file:////evil.host/share/b.png)\\n\\nCursor line at bottom');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(60);
    await evalJS(`document.querySelector('[data-editor-mode="live"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    await sleep(160);
    // Move cursor to bottom line so both UNC images fold into widgets
    await evalJS(`(() => {
      const content = document.querySelector('.live-editor-cm .cm-content');
      content.focus();
      content.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    })()`);
    await sleep(140);
    const lpUncAudit = await evalJS(`(() => {
      const imgs = Array.from(document.querySelectorAll('.live-editor-cm img'));
      return {
        uncImgCount: imgs.filter((img) => {
          const s = (img.getAttribute('src') || '').toLowerCase();
          return s.includes('evil.host');
        }).length,
      };
    })()`);
    assert.equal(lpUncAudit.uncImgCount, 0, 'RT-09: Live Preview must never render <img> with UNC src');
    console.log('PASS [S3 6/6] Live Preview RT-09 UNC neutralization verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
    delayServer.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
};
