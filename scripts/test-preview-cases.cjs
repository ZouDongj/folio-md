const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

module.exports = async function testPreviewCases({ win, tmpDir, inlineLocalImagesInHtml }) {
  const evaluate = (code) => win.webContents.executeJavaScript(code, true);
  const until = async (expression) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await evaluate(expression);
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.fail('Timed out waiting for ' + expression);
  };

  const filePath = path.join(tmpDir, 'preview-cases.md');
  const imageName = 'preview~ figure #1.png';
  const imagePath = path.join(tmpDir, imageName);
  const imageBytes = await fs.readFile(path.join(__dirname, '..', 'build', 'icon.png'));
  await fs.writeFile(imagePath, imageBytes);
  const source = [
    '# Topic', '', '## Topic', '', '## Topic-2', '', '## Topic', '',
    '1) [ ] First task', '', '- [ ] Second task', '', '> > - [x] Quoted task', '',
    '- Parent', '  - [ ] Nested task', '', '-', '  [ ] Continued task', '',
    '~~~md', '- [ ] Code example', '~~~', '', '    - [ ] Indented code example', '',
    'Math: \\(x^2\\) and $y^2$. Code: `\\(z^2\\)`.', '',
    '<p><img alt="Block image" width="50%" src="./' + imageName + '"></p>', '',
    'Inline <img alt="Inline image" src="./' + imageName + '">.',
  ].join('\n');
  const file = { ok: true, filePath, dir: tmpDir, name: path.basename(filePath), content: source, encoding: 'utf-8' };

  await evaluate(`(async () => {
    const file = ${JSON.stringify(file)};
    const api = window.folioAPI;
    const { readFile, statPath } = api;
    try {
      api.readFile = async (p) => p === file.filePath ? file : readFile(p);
      api.statPath = async (p) => p === file.filePath ? { ok: true, isFile: true } : statPath(p);
      await window.__E2E__.openPathCb(file.filePath);
    } finally {
      api.readFile = readFile;
      api.statPath = statPath;
    }
  })()`);
  await evaluate(`document.querySelector('[data-view-mode="split"]').click()`);
  await until(`document.querySelector('.preview-pane article h1')?.textContent === 'Topic'`);

  const headingIds = await evaluate(`Array.from(document.querySelectorAll('.preview-pane h1, .preview-pane h2'), el => el.id)`);
  assert.deepEqual(headingIds, ['topic', 'topic-2', 'topic-2-2', 'topic-3']);
  const formulas = await evaluate(`Array.from(document.querySelectorAll('.preview-pane .katex annotation'), el => el.textContent)`);
  assert.deepEqual(formulas, ['x^2', 'y^2']);
  assert.equal(await evaluate(`document.querySelectorAll('.preview-pane input.task-list-item-checkbox').length`), 5);

  let expectedSource = source;
  for (const [index, from, to] of [
    [0, '1) [ ] First task', '1) [x] First task'],
    [2, '> > - [x] Quoted task', '> > - [ ] Quoted task'],
    [3, '  - [ ] Nested task', '  - [x] Nested task'],
    [4, '  [ ] Continued task', '  [x] Continued task'],
  ]) {
    await evaluate(`document.querySelectorAll('.preview-pane input.task-list-item-checkbox')[${index}].click()`);
    expectedSource = expectedSource.replace(from, to);
    await until(`document.querySelector('.editor-textarea')?.value === ${JSON.stringify(expectedSource)}`);
    await until(`document.querySelectorAll('.preview-pane input.task-list-item-checkbox')[${index}].checked === ${to.includes('[x]')}`);
  }

  const expectedSrc = 'folio-file://local?path=' + encodeURIComponent(imagePath.replace(/\\/g, '/'));
  const previewImages = await evaluate(`Array.from(document.querySelectorAll('.preview-pane img'), el => el.getAttribute('src'))`);
  assert.deepEqual(previewImages, [expectedSrc, expectedSrc]);
  for (const format of ['HTML', 'PDF']) {
    const field = format === 'HTML' ? 'exportedHtml' : 'exportedPdfHtml';
    await evaluate(`window.__E2E__.${field} = null; document.querySelector('[data-action="export-menu"]').click()`);
    await evaluate(`Array.from(document.querySelectorAll('.menu-item')).find(el => el.textContent.includes('${format}')).click()`);
    const html = await until('window.__E2E__.' + field);
    const published = format === 'HTML' ? await inlineLocalImagesInHtml(html) : html;
    const sources = await evaluate(`Array.from(new DOMParser().parseFromString(${JSON.stringify(published)}, 'text/html').images, el => el.getAttribute('src'))`);
    if (format === 'HTML') {
      const expected = 'data:image/png;base64,' + imageBytes.toString('base64');
      assert.deepEqual(sources, [expected, expected]);
    } else {
      const paths = sources.map((src) => {
        const url = new URL(src);
        assert.equal(url.protocol, 'file:');
        assert.doesNotMatch(src, /[\s?#]/, 'PDF image URL must encode whitespace and contain no query or fragment');
        return fileURLToPath(url);
      });
      assert.deepEqual(paths, [imagePath, imagePath]);
    }
  }
  console.log('PASS Preview task source mapping, inline math, heading anchors and local HTML image exports');
};
