const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow } = require('electron');

function installFileFixture(dir) {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const fixture = window.saveFixture = { closePrompts: 0, closed: 0, holdWrite: false, writes: 0 };
  const fileInfo = (filePath) => ({ ok: true, filePath, dir, name: path.basename(filePath) });
  window.confirm = () => { fixture.closePrompts++; return false; };
  window.folioAPI = {
    getInitialPath: async () => path.join(dir, 'A.md'),
    statPath: async () => ({ ok: true, isFile: true }),
    readFile: async (p) => ({ ...fileInfo(p), content: await fs.readFile(p, 'utf8'), encoding: 'utf-8' }),
    writeFile: async (p, content) => {
      if (fixture.holdWrite) {
        await new Promise((resolve) => { fixture.finishWrite = resolve; });
        fixture.holdWrite = false;
        fixture.finishWrite = null;
      }
      await fs.writeFile(p, content, 'utf8');
      fixture.writes++;
      return fileInfo(p);
    },
    saveAsDialog: async () => fileInfo(path.join(dir, 'B.md')),
    openFileDialog: async () => [path.join(dir, 'B.md')],
    onRequestClose: (cb) => { fixture.close = cb; return () => {}; },
    confirmUnsavedClose: async () => 'save',
    confirmClose: async () => { fixture.closed++; },
    onFileExternalChange: () => () => {},
    onFolderChanged: () => () => {},
    onOpenPathFromOS: () => () => {},
    checkForUpdate: async () => null,
    watchFile: async () => {},
    setThemeOverlay: async () => {},
  };
}

module.exports = async function testDocumentSaves(url, tmpDir) {
  const dir = fs.mkdtempSync(path.join(tmpDir, 'save-'));
  const a = path.join(dir, 'A.md');
  const b = path.join(dir, 'B.md');
  fs.writeFileSync(a, '# Original A\n');
  fs.writeFileSync(b, '# Original B\n');
  const preload = path.join(dir, 'preload.cjs');
  fs.writeFileSync(preload, '(' + installFileFixture.toString() + ')(' + JSON.stringify(dir) + ')');
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload, partition: 'document-saves', contextIsolation: false, sandbox: false, backgroundThrottling: false },
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const until = async (condition) => {
    for (let i = 0; i < 150; i++) {
      if (await js(condition)) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('Timed out waiting for ' + condition + ' in ' + await js('document.title'));
  };
  const key = (letter, shift = false) =>
    `window.dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(letter)}, ctrlKey:true, shiftKey:${shift}, bubbles:true}));`;
  const editHeading = (value) => js(`{
    const heading = document.querySelector('.ProseMirror h1');
    heading.parentElement.focus();
    const range = document.createRange();
    range.selectNodeContents(heading);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, ${JSON.stringify(value)});
  }`);
  const headingIs = (v) => until("document.querySelector('.ProseMirror h1')?.textContent === " + JSON.stringify(v));
  const selectTab = (name) => `Array.from(document.querySelectorAll('.doc-tab')).find(el => el.textContent.trim() === '${name}').click();`;
  try {
    await win.loadURL(url + '/?lang=en');
    await until("document.title.includes('A.md')");
    await js(key('o'));
    await until("document.title.includes('B.md')");
    await js("document.querySelector('[data-view-mode=edit]').click()");
    await headingIs('Original B');
    await editHeading('Draft B');
    await js(selectTab('A'));
    await headingIs('Original A');
    await editHeading('Draft A');
    await js(key('w'));
    await until("saveFixture.closePrompts === 1 && document.querySelectorAll('.doc-tab').length === 2");
    await js(selectTab('B'));
    await headingIs('Draft B');

    await js('saveFixture.close()');
    assert.equal(await js('saveFixture.closed'), 1);
    assert.equal(fs.readFileSync(a, 'utf8').trim(), '# Draft A');
    assert.equal(fs.readFileSync(b, 'utf8').trim(), '# Draft B');

    await editHeading('Private B draft');
    await js(selectTab('A'));
    await headingIs('Draft A');
    await js(key('s', true));
    await until("Array.from(document.querySelectorAll('.toast')).some(el => el.textContent.includes('another tab'))");
    assert.equal(fs.readFileSync(b, 'utf8').trim(), '# Draft B');
    await js(selectTab('B'));
    await headingIs('Private B draft');

    await js("saveFixture.holdWrite = true;" + key('s'));
    await until("typeof saveFixture.finishWrite === 'function'");
    await editHeading('B typed during save');
    await js('saveFixture.finishWrite()');
    await until("!saveFixture.holdWrite && document.title.includes('●')");
    await headingIs('B typed during save');
    // A second save waits for the first write to complete.
    await js(key('s'));
    await until("!document.title.includes('●')");
    assert.equal(fs.readFileSync(b, 'utf8').trim(), '# B typed during save');

    await js(selectTab('A'));
    await headingIs('Draft A');
    await js("saveFixture.holdWrite = true;" + key('s', true));
    await until("typeof saveFixture.finishWrite === 'function'");
    await js(selectTab('B'));
    await headingIs('B typed during save');
    await editHeading('New draft at destination');
    const writesBeforeRelease = await js('saveFixture.writes');
    await js('saveFixture.finishWrite()');
    await until(`saveFixture.writes === ${writesBeforeRelease + 1} && document.title.includes('● B.md')`);
    await headingIs('New draft at destination');
    await js(key('s'));
    await until(`saveFixture.writes === ${writesBeforeRelease + 2} && !document.title.includes('●')`);
    assert.equal(fs.readFileSync(b, 'utf8').trim(), '# New draft at destination');
    await js(selectTab('A'));
    await headingIs('Draft A');
    await js(key('s', true));
    await until("document.title.includes('B.md') && !document.querySelector('.doc-tab')");
    assert.equal(fs.readFileSync(b, 'utf8').trim(), '# Draft A');
    console.log('PASS Saving, closing and switching tabs preserves each document on disk and edits in flight');
  } finally {
    win.destroy();
  }
};
