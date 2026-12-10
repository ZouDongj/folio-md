'use strict';

const { BrowserWindow, ipcMain, net, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  loadAttachmentDirSync,
  saveAttachmentDirSync,
  clearAttachmentDirSync,
} = require('../electron/attachmentConfig.cjs');
const { saveImageAsset } = require('../electron/imageStore.cjs');
const { createMediaAuthorizer } = require('../electron/mainSecurity.cjs');
const { MEDIA_EXTENSIONS, isUncPath } = require('../electron/mediaTypes.cjs');

async function until(win, expr, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const val = await win.webContents.executeJavaScript(expr, true);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`Timed out waiting for: ${expr}`);
}

module.exports = async function testWp5AttachmentDir({ url, tmpDir }) {
  const workDir = fs.mkdtempSync(path.join(tmpDir, 'wp5-attach-'));
  const customAttachDir = path.join(workDir, 'My Attachments (图库)');
  // Place notes 3 levels deep so authorizeDocumentDir (docDir + 1 parent) stays strictly inside workspace/deep
  // and never overlaps customAttachDir or forgedDir — testing real setAttachmentRoot authorization & revocation.
  const notesDir = path.join(workDir, 'workspace', 'deep', 'notes');
  const forgedDir = path.join(workDir, 'forged-outside');
  fs.mkdirSync(customAttachDir, { recursive: true });
  fs.mkdirSync(notesDir, { recursive: true });
  fs.mkdirSync(forgedDir, { recursive: true });

  const savedDocPath = path.join(notesDir, 'meeting.md');
  fs.writeFileSync(savedDocPath, '# Meeting Notes\n\nBody text.\n', 'utf8');

  const configPath = path.join(workDir, 'folio-attachments.json');
  const iconBytes = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'));
  const iconB64 = iconBytes.toString('base64');

  const mediaAuth = createMediaAuthorizer();
  let configuredDir = loadAttachmentDirSync(configPath, {
    isBroadSystemDir: mediaAuth.isBroadSystemDir,
  });
  let nextPickCandidate = customAttachDir;
  let confirmSaveCount = 0;
  let saveAsCount = 0;
  let openDirCount = 0;
  let lastSavedResult = null;

  const partitionName = `wp5-attach-${Date.now()}`;
  const partSession = session.fromPartition(partitionName);
  partSession.protocol.handle('folio-file', async (request) => {
    try {
      const parsed = new URL(request.url);
      const filePath = parsed.searchParams.get('path');
      if (!filePath || isUncPath(filePath)) return new Response('Forbidden', { status: 403 });
      const realPath = await fs.promises.realpath(path.normalize(filePath));
      if (!MEDIA_EXTENSIONS.has(path.extname(realPath).toLowerCase())) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!mediaAuth.isAuthorizedPath(realPath)) {
        return new Response('Forbidden', { status: 403 });
      }
      return net.fetch(pathToFileURL(realPath).href, { bypassCustomProtocolHandlers: true });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  const chPrefix = `wp5-${Date.now()}`;
  const handlers = {
    [`${chPrefix}:get-dir`]: () => {
      configuredDir = loadAttachmentDirSync(configPath, {
        isBroadSystemDir: mediaAuth.isBroadSystemDir,
      });
      mediaAuth.setAttachmentRoot(configuredDir);
      return configuredDir;
    },
    [`${chPrefix}:pick-dir`]: () => {
      const saved = saveAttachmentDirSync(configPath, nextPickCandidate, {
        isBroadSystemDir: mediaAuth.isBroadSystemDir,
      });
      if (!saved.ok) {
        return { ok: false, error: 'Invalid attachment directory selected' };
      }
      configuredDir = saved.dirPath;
      mediaAuth.setAttachmentRoot(saved.dirPath);
      return { ok: true, dirPath: saved.dirPath };
    },
    [`${chPrefix}:clear-dir`]: () => {
      const res = clearAttachmentDirSync(configPath);
      if (res.ok) {
        configuredDir = null;
        mediaAuth.setAttachmentRoot(null);
      }
      return res;
    },
    [`${chPrefix}:open-dir`]: () => {
      if (!configuredDir) return { ok: false, error: 'Missing dir' };
      openDirCount += 1;
      return { ok: true };
    },
    [`${chPrefix}:save-asset`]: (_evt, payload) => {
      // Mirror main.cjs: strip any forged customAssetDir, enforce main-process config,
      // and do NOT authorize untrusted documentPath when saving into custom attachment dir.
      const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
      delete safePayload.customAssetDir;
      const activeDir = loadAttachmentDirSync(configPath, {
        isBroadSystemDir: mediaAuth.isBroadSystemDir,
      });
      if (activeDir) safePayload.customAssetDir = activeDir;
      const res = saveImageAsset(safePayload);
      if (res && res.ok) {
        if (activeDir) {
          mediaAuth.setAttachmentRoot(activeDir);
        } else if (typeof safePayload.documentPath === 'string' && safePayload.documentPath.trim()) {
          mediaAuth.authorizeDocumentDir(safePayload.documentPath);
        }
      }
      lastSavedResult = res;
      return res;
    },
    [`${chPrefix}:confirm-save`]: () => {
      confirmSaveCount += 1;
      return false;
    },
    [`${chPrefix}:save-as`]: () => {
      saveAsCount += 1;
      return { canceled: true };
    },
    [`${chPrefix}:open-file`]: () => [savedDocPath],
    [`${chPrefix}:read-file`]: (_evt, p) => {
      mediaAuth.authorizeDocumentDir(p);
      return {
        ok: true,
        filePath: p,
        dir: path.dirname(p),
        name: path.basename(p),
        content: fs.readFileSync(p, 'utf8'),
        mtimeMs: 1000,
        encoding: 'utf-8',
        lineEnding: '\n',
        hasBom: false,
      };
    },
  };

  for (const [ch, fn] of Object.entries(handlers)) {
    ipcMain.handle(ch, fn);
  }

  const preloadPath = path.join(workDir, 'wp5-mock-preload.cjs');
  fs.writeFileSync(
    preloadPath,
    `'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('folioAPI', {
  platform: process.platform,
  getInitialPath: async () => null,
  readFile: (p) => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:read-file`)}, p),
  writeFile: async () => ({ ok: true, mtimeMs: 2000 }),
  statPath: async () => ({ ok: true, isFile: true, isDirectory: false, ext: '.md' }),
  readFolderTree: async () => ({ ok: false }),
  openFolderDialog: async () => null,
  openFileDialog: () => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:open-file`)}),
  saveAsDialog: () => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:save-as`)}),
  saveImageAsset: (payload) => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:save-asset`)}, payload),
  confirmSaveBeforeImage: () => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:confirm-save`)}),
  getAttachmentDir: () => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:get-dir`)}),
  pickAttachmentDir: () => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:pick-dir`)}),
  clearAttachmentDir: () => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:clear-dir`)}),
  openAttachmentDir: () => ipcRenderer.invoke(${JSON.stringify(`${chPrefix}:open-dir`)}),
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
      partition: partitionName,
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') console.error('[WP5 RENDERER ERROR]', details.message);
  });

  const pastePngInLivePreview = async () => {
    await evalJS(`(() => {
      const bin = atob(${JSON.stringify(iconB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'image.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const cm = document.querySelector('.live-editor-cm .cm-content');
      cm.focus();
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      cm.dispatchEvent(ev);
    })()`);
  };

  try {
    await win.loadURL(`${url}/?lang=en`);
    await until(win, `Boolean(document.querySelector('.md-body'))`);

    // -------------------------------------------------------------------------
    // WP5-1: Configure custom attachment folder in Settings -> General, persist across reload,
    // and paste screenshot into an UNSAVED tab with ZERO save prompt & immediate inline render!
    // -------------------------------------------------------------------------
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-action="pick-attachment-dir"]'))`);

    assert.equal(
      await evalJS(`document.querySelector('.attachment-dir-box')?.getAttribute('data-attachment-dir')`),
      '',
      'Attachment directory must start unset'
    );

    await evalJS(`document.querySelector('[data-action="pick-attachment-dir"]')?.click()`);
    await until(
      win,
      `document.querySelector('.attachment-dir-box')?.getAttribute('data-attachment-dir') === ${JSON.stringify(path.resolve(customAttachDir))}`
    );

    // Reload window -> main-process persisted attachment dir must reload and authorize folio-file:// automatically
    await win.reload();
    await until(win, `Boolean(document.querySelector('.md-body'))`);

    // Enter Live Preview & open a brand-new UNSAVED blank tab
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `document.title.includes('Untitled') && (document.querySelector('.live-editor-cm .cm-content')?.textContent || '').includes('Untitled')`);

    // Paste clipboard PNG directly into unsaved tab -> ZERO prompts, flat save, immediate inline render!
    await pastePngInLivePreview();
    await until(
      win,
      `(() => {
        const img = document.querySelector('.cm-lp-kind-image img.cm-lp-block-img');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      })()`,
      10000
    );

    assert.equal(confirmSaveCount, 0, 'Pasting into unsaved draft with configured attachment folder must NOT prompt to save');
    assert.equal(saveAsCount, 0, 'Pasting into unsaved draft with configured attachment folder must NOT open Save As dialog');
    assert.ok(lastSavedResult && lastSavedResult.ok, 'Image save must succeed');
    assert.equal(
      path.dirname(lastSavedResult.absolutePath),
      path.resolve(customAttachDir),
      'Image must be saved flat directly inside configured attachment folder'
    );
    assert.ok(
      fs.existsSync(lastSavedResult.absolutePath),
      'Saved image file must exist on disk inside attachment folder'
    );

    // Switch to Source briefly to verify clean Markdown image syntax with <...> for spaces/parens,
    // and also verify POSIX absolute image path rewriting & UNC rejection on unsaved Read preview!
    const savedUnsavedAbsPath = lastSavedResult.absolutePath;
    await evalJS(`document.querySelector('[data-editor-mode="source"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const draftMarkdown = await evalJS(`document.querySelector('.editor-textarea')?.value || ''`);
    assert.ok(
      draftMarkdown.includes(`![image](<${lastSavedResult.relativePath}>)`),
      `Unsaved draft must insert CommonMark angle-bracket absolute path, got: ${draftMarkdown}`
    );

    // Also verify WYSIWYG unsaved paste works with zero prompts
    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror'))`);
    await evalJS(`(() => {
      const bin = atob(${JSON.stringify(iconB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'wysiwyg.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const pm = document.querySelector('.rich-editor-prosemirror');
      pm.focus();
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `document.querySelectorAll('.rich-editor-prosemirror img').length >= 2`, 10000);
    assert.equal(confirmSaveCount, 0, 'WYSIWYG unsaved paste with attachment dir must NOT prompt to save');

    // Verify Read mode on unsaved draft rewrites POSIX absolute image path to folio-file:// and rejects //evil UNC
    await evalJS(`document.querySelector('[data-editor-mode="source"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    await evalJS(`(() => {
      const ta = document.querySelector('.editor-textarea');
      const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setVal.call(ta, '![Posix](/Users/alice/Attachments/shot.png)\\n\\n![Unc](//evil-host/share/leak.png)\\n');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `document.querySelectorAll('.preview-pane article img').length >= 2`);
    const posixCheck = await evalJS(`Array.from(document.querySelectorAll('.preview-pane article img')).map((i) => ({ alt: i.alt, src: i.getAttribute('src') || '' }))`);
    const posixImg = posixCheck.find((i) => i.alt === 'Posix');
    const uncImg = posixCheck.find((i) => i.alt === 'Unc');
    assert.ok(
      posixImg && posixImg.src === 'folio-file://local?path=%2FUsers%2Falice%2FAttachments%2Fshot.png',
      `Unsaved Read preview must rewrite POSIX absolute image path, got: ${JSON.stringify(posixImg)}`
    );
    assert.ok(
      uncImg && !uncImg.src.startsWith('folio-file://'),
      `Protocol-relative/UNC image path must NOT rewrite to folio-file://, got: ${JSON.stringify(uncImg)}`
    );

    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    console.log('PASS [WP5 1/3] Configured attachment dir persists & enables zero-prompt Live/WYSIWYG paste + POSIX rewrite');

    // -------------------------------------------------------------------------
    // WP5-2: Saved document on same drive inserts clean relative path & renderer cannot forge customAssetDir
    // -------------------------------------------------------------------------
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `document.title.includes('meeting.md') && (document.querySelector('.live-editor-cm .cm-content')?.textContent || '').includes('Meeting Notes')`);

    await pastePngInLivePreview();
    await until(
      win,
      `(() => {
        const img = document.querySelector('.cm-lp-kind-image img.cm-lp-block-img');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      })()`,
      10000
    );
    assert.ok(
      lastSavedResult.relativePath.startsWith('../../../My Attachments (图库)/'),
      `Saved same-drive doc must insert clean relative path, got: ${lastSavedResult.relativePath}`
    );

    // Verify Read mode renders the relative image from the attachment folder cleanly too
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(
      win,
      `(() => {
        const img = document.querySelector('.preview-pane article img');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      })()`,
      10000
    );

    // Security check: forged customAssetDir AND forged documentPath from renderer cannot write outside or widen mediaAuthorizer
    const forgedSecretImg = path.join(forgedDir, 'secret.png');
    fs.writeFileSync(forgedSecretImg, iconBytes);
    const forgedCheck = await evalJS(`(async () => {
      const bin = atob(${JSON.stringify(iconB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return window.folioAPI.saveImageAsset({
        documentPath: ${JSON.stringify(path.join(forgedDir, 'fake.md'))},
        customAssetDir: ${JSON.stringify(forgedDir)},
        bytes,
        mimeType: 'image/png',
        fileName: 'forged.png',
      });
    })()`);
    assert.equal(forgedCheck.ok, true);
    assert.equal(
      path.dirname(forgedCheck.absolutePath),
      path.resolve(customAttachDir),
      'Main process must ignore forged renderer customAssetDir and write strictly into configured dir'
    );
    assert.equal(
      mediaAuth.isAuthorizedPath(forgedSecretImg),
      false,
      'Forged documentPath passed while custom attachment dir is active must NOT widen mediaAuthorizer'
    );
    console.log('PASS [WP5 2/3] Saved doc uses relative path into custom dir, Read renders cleanly, & forged paths blocked');

    // -------------------------------------------------------------------------
    // WP5-3: Broad dir rejection, Open Folder button, Reset restores default unsaved save prompt
    // -------------------------------------------------------------------------
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.settings-popover'))`);
    await evalJS(`document.querySelector('[data-settings-tab="general"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-action="open-attachment-dir"]'))`);

    // Open folder button invokes IPC cleanly
    await evalJS(`document.querySelector('[data-action="open-attachment-dir"]')?.click()`);
    await until(win, `true`);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(openDirCount, 1, 'Open Folder button must invoke openAttachmentDir IPC');

    // Picking broad system dir (homedir) must be rejected and keep existing valid folder intact
    nextPickCandidate = os.homedir();
    await evalJS(`document.querySelector('[data-action="pick-attachment-dir"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.toast.error'))`);
    assert.equal(
      await evalJS(`document.querySelector('.attachment-dir-box')?.getAttribute('data-attachment-dir')`),
      path.resolve(customAttachDir),
      'Rejected broad system dir must not overwrite configured attachment folder'
    );

    // Reset clears configured attachment dir & immediately revokes folio-file:// access to old attachment dir
    await evalJS(`document.querySelector('[data-action="clear-attachment-dir"]')?.click()`);
    await until(win, `document.querySelector('.attachment-dir-box')?.getAttribute('data-attachment-dir') === ''`);
    assert.equal(
      mediaAuth.isAuthorizedPath(savedUnsavedAbsPath),
      false,
      'Resetting attachment dir must immediately revoke mediaAuthorizer access to prior folder'
    );
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`);
    await until(win, `!document.querySelector('.settings-popover')`);

    // Create a new unsaved tab in Live Preview and paste -> must restore default confirmSaveBeforeImage prompt
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-content'))`);
    await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await until(win, `document.title.includes('Untitled')`);
    await pastePngInLivePreview();
    const endWait = Date.now() + 5000;
    while (confirmSaveCount === 0 && Date.now() < endWait) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(confirmSaveCount, 1, 'Clearing custom attachment folder must restore default unsaved-doc save prompt');
    console.log('PASS [WP5 3/3] Broad-dir rejection, Open Folder, & Reset restoring default prompt verified');
  } finally {
    if (!win.isDestroyed()) win.destroy();
    for (const ch of Object.keys(handlers)) {
      ipcMain.removeHandler(ch);
    }
    fs.rmSync(workDir, { recursive: true, force: true });
  }
};
