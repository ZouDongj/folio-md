const assert = require('node:assert/strict');
const path = require('node:path');
const { BrowserWindow } = require('electron');
const { setTimeout: delay } = require('node:timers/promises');

module.exports = async function testFonts() {
  const entry = path.join(__dirname, '..', 'dist', 'index.html');
  const win = new BrowserWindow({
    show: false,
    width: 1120,
    height: 720,
    webPreferences: { partition: 'font-regression', contextIsolation: true, sandbox: false },
  });
  const run = (code, gesture = false) => win.webContents.executeJavaScript(code, gesture);
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`, true);
  const waitFor = async (condition) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await run(condition)) return;
      await delay(50);
    }
    assert.fail('Timed out waiting for ' + condition);
  };
  const appearance = '[data-action="appearance-menu"]';
  const familySelect = '#local-font-family';
  const waitForMode = (mode) => waitFor(`document.documentElement.dataset.font === ${JSON.stringify(mode)}`);
  const styles = (selectors) => run(`${JSON.stringify(selectors)}.map(selector => {
    const element = document.querySelector(selector);
    if (!element) throw new Error('Missing element: ' + selector);
    return getComputedStyle(element).fontFamily;
  })`);
  const surfaces = ['.mode-pill-btn', '.md-body h1', '.md-body p', '.md-body th', '.editor-textarea'];

  try {
    await win.loadFile(entry, { query: { lang: 'en' } });
    await run("localStorage.setItem('folio-md-settings-v2', JSON.stringify({ fontStyle: 'serif' }))");
    await win.loadFile(entry, { query: { lang: 'en' } });
    await waitForMode('serif');
    await click('[data-view-mode="split"]');
    await waitFor("Boolean(document.querySelector('.editor-textarea') && document.querySelector('.md-body th'))");
    await click(appearance);
    await click('[data-settings-tab="typography"]');
    await click('[data-font-id="system"]');
    await waitForMode('system');
    for (const family of await styles(surfaces)) assert.match(family, /^system-ui\b/);
    const [code, math] = await styles(['.md-body pre code', '.md-body .katex']);
    assert.match(code, /monospace/);
    assert.match(math, /KaTeX/i);

    // Windows exposes its installed families to the packaged file:// renderer on user activation.
    if (process.platform === 'win32') {
      await run(`(() => {
        const queryInstalledFonts = window.queryLocalFonts;
        window.queryLocalFonts = async () => {
          window.queryLocalFonts = queryInstalledFonts;
          throw new DOMException('Access denied', 'NotAllowedError');
        };
      })()`);
      await click('[data-font-id="custom"]');
      await waitFor("Boolean(document.querySelector('.local-font-status')?.textContent)");
      assert.equal(await run('document.documentElement.dataset.font'), 'system');
      await click('[data-font-id="custom"]');
      await waitFor("document.querySelector('#local-font-family')?.options.length > 1");
      const installed = await run(`Array.from(document.querySelector('${familySelect}').options,
        option => option.value).filter(Boolean)`);
      assert.equal(new Set(installed).size, installed.length);
      const family = installed.includes('Arial') ? 'Arial' : installed[0];
      await run(`(() => {
        const select = document.querySelector('${familySelect}');
        select.value = ${JSON.stringify(family)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`, true);
      await waitForMode('custom');
      const checkFamily = async (selectors) => {
        for (const font of await styles(selectors)) {
          assert.equal(font.split(',')[0].replace(/^"|"$/g, ''), family);
        }
      };
      await checkFamily(surfaces);
      await click('[data-view-mode="edit"]');
      await waitFor("Boolean(document.querySelector('.live-editor-cm .cm-editor'))");
      await checkFamily(['.live-editor-cm .cm-editor']);
      await click('[data-editor-mode="wysiwyg"]');
      await waitFor("Boolean(document.querySelector('.rich-editor-prosemirror h1'))");
      await checkFamily(['.rich-editor-prosemirror h1', '.rich-editor-prosemirror p']);
      await win.loadFile(entry, { query: { lang: 'en' } });
      await waitForMode('custom');
      await waitFor("Boolean(document.querySelector('.rich-editor-prosemirror h1'))");
      await checkFamily(['.rich-editor-prosemirror h1']);
      await click(appearance);
      await click('[data-settings-tab="typography"]');
      await click('[data-font-id="serif"]');
      await waitForMode('serif');
      assert.match((await styles(['.rich-editor-prosemirror h1']))[0], /Source Serif/);
      console.log('PASS Windows installed font selection, rendering and persistence (' + family + ')');
    }
    console.log('PASS System typography across the UI, preview and source editor');
  } finally {
    win.destroy();
  }
};
