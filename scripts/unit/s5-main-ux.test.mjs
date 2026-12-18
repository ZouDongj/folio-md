import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LIB_DIR = path.join(REPO_ROOT, 'src', 'lib');
const MAIN_CJS_PATH = path.join(REPO_ROOT, 'electron', 'main.cjs');
const LIGHTBOX_TSX_PATH = path.join(REPO_ROOT, 'src', 'components', 'MediaLightbox.tsx');
const E2E_TMP_ROOT = path.join(REPO_ROOT, 'artifacts', 'e2e-tmp');
const require = createRequire(import.meta.url);

const { buildFolderTree, searchFolderContent } = require('../../electron/folderSearch.cjs');
const { atomicWriteFile } = require('../../electron/fileCodec.cjs');
const { installThemeFromFile } = require('../../electron/themeStore.cjs');
const { resolveContainedPath } = require('../../electron/mediaTypes.cjs');
const {
  isAllowedExternalUrl,
  createMediaAuthorizer,
  extractPathsFromArgv,
  validateCreateFileInFolder,
} = require('../../electron/mainSecurity.cjs');
const { sanitizePathSegment } = require('../../electron/imageStore.cjs');

const {
  acceleratorFromEvent,
  matchShortcutEvent,
  resolveShortcutBindings,
} = await loadTsModule(path.join(LIB_DIR, 'shortcuts.ts'));
const { clampLightboxZoom } = await loadTsModule(path.join(LIB_DIR, 'lightboxMath.ts'));

function createTempDir(prefix) {
  fs.mkdirSync(E2E_TMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(E2E_TMP_ROOT, prefix));
}

after(() => {
  try {
    if (fs.existsSync(E2E_TMP_ROOT) && fs.readdirSync(E2E_TMP_ROOT).length === 0) {
      fs.rmdirSync(E2E_TMP_ROOT);
    }
  } catch {
    // ignore cleanup race
  }
});

function buildZipWithRawNames(entries) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.isBuffer(entry.nameBytes)
      ? entry.nameBytes
      : Buffer.from(entry.name, 'utf8');
    const flags = entry.flags ?? 0;
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = entry.store ? raw : zlib.deflateRawSync(raw);
    const method = entry.store ? 0 : 8;
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

function loadMainHarness({
  platform = 'win32',
  argv = ['Folio.exe'],
  cwd = process.cwd(),
  userDataDir,
  fsOverride,
  shellOpenExternalImpl,
} = {}) {
  const mainSource = fs.readFileSync(MAIN_CJS_PATH, 'utf8');
  const ipcHandlers = new Map();
  const appListeners = new Map();
  const globalShortcuts = new Map();
  const createdWindows = [];
  let quitCalls = 0;
  let dialogShowMessageBoxImpl = async () => ({ response: 2 });
  let dialogShowSaveDialogImpl = async () => ({ canceled: true });
  let windowOpenHandler = null;
  let exportJsScripts = [];

  class FakeWebContents extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      this._crashed = false;
    }
    isCrashed() {
      return this._crashed;
    }
    send(channel, ...args) {
      this.sent.push({ channel, args });
    }
    setWindowOpenHandler(fn) {
      windowOpenHandler = fn;
    }
    async executeJavaScript(code) {
      exportJsScripts.push(code);
      return 800;
    }
    async printToPDF() {
      return Buffer.from('%PDF-1.4\n%fake\n');
    }
  }

  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new FakeWebContents();
      this._destroyed = false;
      this._visible = false;
      this._minimized = false;
      this._bounds = { x: 100, y: 100, width: options.width || 400, height: options.height || 400 };
      this.restoreCalls = 0;
      this.moveTopCalls = 0;
      this.showInactiveCalls = 0;
      this.hideCalls = 0;
      createdWindows.push(this);
    }
    isDestroyed() {
      return this._destroyed;
    }
    isMinimized() {
      return this._minimized;
    }
    isVisible() {
      return this._visible;
    }
    restore() {
      this.restoreCalls += 1;
      this._minimized = false;
      this.emit('restore');
    }
    minimize() {
      this._minimized = true;
      this.emit('minimize');
    }
    showInactive() {
      this.showInactiveCalls += 1;
      this._visible = true;
      this.emit('show');
    }
    show() {
      this._visible = true;
      this.emit('show');
    }
    hide() {
      this.hideCalls += 1;
      this._visible = false;
      this.emit('hide');
    }
    moveTop() {
      this.moveTopCalls += 1;
    }
    focus() {}
    setAlwaysOnTop() {}
    setOpacity() {}
    setResizable() {}
    setMinimumSize() {}
    setBounds(b) {
      this._bounds = { ...this._bounds, ...b };
    }
    getBounds() {
      return { ...this._bounds };
    }
    setVisibleOnAllWorkspaces() {}
    async loadURL() {}
    async loadFile() {}
    setBackgroundColor() {}
    setTitleBarOverlay() {}
    close() {
      if (this._destroyed) return { prevented: false };
      let prevented = false;
      const evt = {
        preventDefault() {
          prevented = true;
        },
        get defaultPrevented() {
          return prevented;
        },
      };
      this.emit('close', evt);
      if (!prevented) {
        this._destroyed = true;
        this.emit('closed');
      }
      return { prevented };
    }
    destroy() {
      if (this._destroyed) return;
      this._destroyed = true;
      this.emit('closed');
    }
  }

  const fakeElectron = {
    app: {
      isPackaged: true,
      requestSingleInstanceLock: () => true,
      getPath: () => userDataDir || E2E_TMP_ROOT,
      setPath: () => {},
      getLocale: () => 'en-US',
      getVersion: () => '1.5.1',
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on: (event, fn) => {
        if (!appListeners.has(event)) appListeners.set(event, []);
        appListeners.get(event).push(fn);
      },
      quit: () => {
        quitCalls += 1;
      },
    },
    BrowserWindow: FakeBrowserWindow,
    ipcMain: {
      handle: (channel, handler) => {
        ipcHandlers.set(channel, handler);
      },
    },
    dialog: {
      showMessageBox: (...args) => dialogShowMessageBoxImpl(...args),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: (...args) => dialogShowSaveDialogImpl(...args),
    },
    shell: {
      openExternal: (...args) =>
        shellOpenExternalImpl ? shellOpenExternalImpl(...args) : Promise.resolve(),
      openPath: async () => '',
      showItemInFolder: () => {},
    },
    protocol: {
      registerSchemesAsPrivileged: () => {},
      handle: () => {},
    },
    net: {
      fetch: async () => ({ ok: false, status: 404, headers: { get: () => null } }),
    },
    Menu: {
      buildFromTemplate: () => ({}),
      setApplicationMenu: () => {},
    },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getAllDisplays: () => [],
    },
    globalShortcut: {
      register: (accel, fn) => {
        globalShortcuts.set(accel, fn);
        return true;
      },
      unregisterAll: () => {},
    },
    session: {
      defaultSession: { protocol: { handle: () => {} } },
      fromPartition: () => ({
        protocol: { handle: () => {} },
        webRequest: { onBeforeRequest: () => {} },
      }),
    },
  };

  const electronDir = path.dirname(MAIN_CJS_PATH);
  const customRequire = (specifier) => {
    if (specifier === 'electron') return fakeElectron;
    if ((specifier === 'fs' || specifier === 'node:fs') && fsOverride) {
      return fsOverride;
    }
    if (specifier.startsWith('.')) {
      return require(path.resolve(electronDir, specifier));
    }
    return require(specifier);
  };

  const fakeProcess = new Proxy(process, {
    get(target, prop) {
      if (prop === 'platform') return platform;
      if (prop === 'argv') return argv;
      if (prop === 'cwd') return () => cwd;
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  vm.runInNewContext(
    mainSource,
    {
      require: customRequire,
      module: { exports: {} },
      exports: {},
      __filename: MAIN_CJS_PATH,
      __dirname: electronDir,
      process: fakeProcess,
      console,
      Buffer,
      URL,
      Response,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      setImmediate,
      clearImmediate,
    },
    { filename: MAIN_CJS_PATH }
  );

  return {
    ipcHandlers,
    appListeners,
    globalShortcuts,
    createdWindows,
    getMainWindow: () => createdWindows[0],
    getPinWindow: () => createdWindows.find((w) => w.options?.title?.includes('Desktop Reference')),
    getWindowOpenHandler: () => windowOpenHandler,
    getExportJsScripts: () => exportJsScripts,
    getQuitCalls: () => quitCalls,
    setDialogShowMessageBox: (fn) => {
      dialogShowMessageBoxImpl = fn;
    },
    setDialogShowSaveDialog: (fn) => {
      dialogShowSaveDialogImpl = fn;
    },
    emitAppEvent: (name, ...args) => {
      for (const fn of appListeners.get(name) || []) fn(...args);
    },
    async ready() {
      await new Promise((r) => setTimeout(r, 25));
    },
  };
}

test('EL-03: buildFolderTree and searchFolderContent resolve symlinks/junctions, guard cycles, and reject UNC targets', async () => {
  const dir = createTempDir('s5-el03-');
  const workspace = path.join(dir, 'workspace');
  const externalDir = path.join(dir, 'external-docs');
  const subDir = path.join(workspace, 'sub');
  const ignoredTarget = path.join(dir, 'ignored-ext');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(externalDir, { recursive: true });
  fs.mkdirSync(ignoredTarget, { recursive: true });

  try {
    fs.writeFileSync(path.join(workspace, 'root.md'), '# Root\n\nCommonMarker root.\n', 'utf8');
    fs.writeFileSync(path.join(externalDir, 'linked-guide.md'), '# Linked Guide\n\nSymlinkDirToken found.\n', 'utf8');
    fs.writeFileSync(path.join(ignoredTarget, 'hidden.md'), '# Ignored\n\nSymlinkDirToken ignored.\n', 'utf8');
    const externalFile = path.join(dir, 'external-single.md');
    fs.writeFileSync(externalFile, '# External Single\n\nSymlinkFileToken found.\n', 'utf8');

    // Directory junction/symlink + cycle back to workspace root + ignored node_modules symlink
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(externalDir, path.join(workspace, 'ext-link'), linkType);
    fs.symlinkSync(workspace, path.join(subDir, 'loop-back'), linkType);
    fs.symlinkSync(ignoredTarget, path.join(workspace, 'node_modules'), linkType);

    // File symlink (where OS permits non-elevated file symlinks)
    let fileSymlinkCreated = false;
    try {
      fs.symlinkSync(externalFile, path.join(workspace, 'single-link.md'));
      fileSymlinkCreated = true;
    } catch (err) {
      if (!(process.platform === 'win32' && err && err.code === 'EPERM')) {
        throw err;
      }
    }

    const mdExtensions = new Set(['.md']);
    const ignoredDirs = new Set(['node_modules']);

    const tree = await buildFolderTree(workspace, { ignoredDirs, mdExtensions });
    const extFolderNode = tree.find((n) => n.type === 'folder' && n.name === 'ext-link');
    assert.ok(extFolderNode, 'Junctioned/symlinked subdirectory must appear in sidebar tree');
    assert.ok(
      extFolderNode.children.some((c) => c.type === 'file' && c.name === 'linked-guide.md'),
      'Files inside junctioned/symlinked subdirectory must be listed'
    );
    assert.equal(
      tree.some((n) => n.name === 'node_modules'),
      false,
      'Symlinked ignored directory (node_modules) must be skipped'
    );
    assert.equal(
      tree.some((n) => n.name === 'sub'),
      false,
      'Cycle-only subdirectory must terminate cleanly and prune empty cycle'
    );
    if (fileSymlinkCreated) {
      assert.ok(
        tree.some((n) => n.type === 'file' && n.name === 'single-link.md'),
        'Symlinked .md file must appear in sidebar tree'
      );
    }

    // Folder full-text search follows junctions/symlinks and blocks cycles
    const dirSearch = await searchFolderContent(workspace, 'SymlinkDirToken', {
      ignoredDirs,
      mdExtensions,
    });
    assert.equal(dirSearch.ok, true);
    assert.equal(dirSearch.files.length, 1, 'Should find linked-guide.md once and ignore node_modules symlink');
    assert.equal(dirSearch.files[0].fileName, 'linked-guide.md');

    const rootSearch = await searchFolderContent(workspace, 'CommonMarker', {
      ignoredDirs,
      mdExtensions,
    });
    assert.equal(rootSearch.files.length, 1, 'Cycle back to root must not duplicate root.md matches');

    if (fileSymlinkCreated) {
      const fileSearch = await searchFolderContent(workspace, 'SymlinkFileToken', {
        ignoredDirs,
        mdExtensions,
      });
      assert.equal(fileSearch.files.length, 1);
      assert.equal(fileSearch.files[0].fileName, 'single-link.md');
    }

    // UNC target rejection via mocked realpath for BOTH symlinked AND regular directory entries (e.g. mountpoints/reparse points)
    const realMountDir = path.join(workspace, 'real-mount-dir');
    fs.mkdirSync(realMountDir, { recursive: true });
    fs.writeFileSync(path.join(realMountDir, 'mounted.md'), '# Mounted\n\nMountedUncToken here.\n', 'utf8');
    const origRealpath = fs.promises.realpath.bind(fs.promises);
    const rpMock = mock.method(fs.promises, 'realpath', async (p) => {
      const s = String(p);
      if (s.endsWith('ext-link') || s.endsWith('real-mount-dir')) {
        return '\\\\evil-server\\share\\docs';
      }
      return origRealpath(p);
    });
    try {
      const uncTree = await buildFolderTree(workspace, { ignoredDirs, mdExtensions });
      assert.equal(
        uncTree.some((n) => n.name === 'ext-link'),
        false,
        'UNC symlink target must be rejected in buildFolderTree'
      );
      assert.equal(
        uncTree.some((n) => n.name === 'real-mount-dir'),
        false,
        'Regular directory resolving to UNC must be rejected in buildFolderTree'
      );
      const uncSearch = await searchFolderContent(workspace, 'SymlinkDirToken', {
        ignoredDirs,
        mdExtensions,
      });
      assert.equal(uncSearch.files.length, 0, 'UNC symlink target must be rejected in searchFolderContent');
      const uncMountSearch = await searchFolderContent(workspace, 'MountedUncToken', {
        ignoredDirs,
        mdExtensions,
      });
      assert.equal(
        uncMountSearch.files.length,
        0,
        'Regular directory resolving to UNC must be rejected in searchFolderContent'
      );
    } finally {
      rpMock.mock.restore();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-04: watch:file resolves symlink target realpath for fs.watch while emitting original tab path', async () => {
  const dir = createTempDir('s5-el04-');
  const linkDir = path.join(dir, 'links');
  const realDir = path.join(dir, 'real-targets');
  fs.mkdirSync(linkDir, { recursive: true });
  fs.mkdirSync(realDir, { recursive: true });

  const aliasPath = path.join(linkDir, 'alias.md');
  const uncAliasPath = path.join(linkDir, 'unc-alias.md');
  const realTargetPath = path.join(realDir, 'source-doc.md');
  fs.writeFileSync(aliasPath, '# Initial\n', 'utf8');
  fs.writeFileSync(uncAliasPath, '# Local stub\n', 'utf8');
  fs.writeFileSync(realTargetPath, '# Updated Externally\n', 'utf8');

  let watchedDir = null;
  let watchCallback = null;
  let watchCalls = 0;
  const fakeWatcher = Object.assign(new EventEmitter(), { close() {} });

  const resolveFakeReal = (p) => {
    if (path.resolve(p) === path.resolve(aliasPath)) return realTargetPath;
    if (path.resolve(p) === path.resolve(uncAliasPath)) return '\\\\evil-server\\share\\secret.md';
    return (fs.realpathSync.native || fs.realpathSync)(p);
  };
  const fakeRealpathSync = Object.assign(resolveFakeReal, { native: resolveFakeReal });

  const fsOverride = {
    ...fs,
    realpathSync: fakeRealpathSync,
    watch: (targetDir, cb) => {
      watchCalls += 1;
      watchedDir = targetDir;
      watchCallback = cb;
      return fakeWatcher;
    },
    promises: {
      ...fs.promises,
      readFile: (p, ...rest) =>
        path.resolve(p) === path.resolve(aliasPath)
          ? fs.promises.readFile(realTargetPath, ...rest)
          : fs.promises.readFile(p, ...rest),
      stat: (p, ...rest) =>
        path.resolve(p) === path.resolve(aliasPath)
          ? fs.promises.stat(realTargetPath, ...rest)
          : fs.promises.stat(p, ...rest),
    },
  };

  try {
    const h = loadMainHarness({ userDataDir: dir, fsOverride });
    await h.ready();

    // Raw UNC filePath must be rejected without calling fs.watch
    assert.equal(await h.ipcHandlers.get('watch:file')({}, '\\\\evil-server\\share\\doc.md'), false);
    assert.equal(watchCalls, 0, 'watch:file must never call fs.watch for raw UNC paths');

    // Local symlink whose realpath resolves to UNC must be rejected without calling fs.watch
    assert.equal(await h.ipcHandlers.get('watch:file')({}, uncAliasPath), false);
    assert.equal(watchCalls, 0, 'watch:file must never call fs.watch when realpath resolves to UNC');

    const ok = await h.ipcHandlers.get('watch:file')({}, aliasPath);
    assert.equal(ok, true);
    assert.equal(watchCalls, 1);
    assert.equal(
      path.resolve(watchedDir),
      path.resolve(realDir),
      'watch:file must watch the resolved realpath parent directory'
    );

    // Unrelated file in realDir must be ignored
    watchCallback('change', 'other.md');
    await new Promise((r) => setTimeout(r, 280));
    const win = h.getMainWindow();
    assert.equal(
      win.webContents.sent.filter((m) => m.channel === 'file:external-change').length,
      0
    );

    // Matching real target basename must emit file:external-change with the ORIGINAL aliasPath
    watchCallback('change', 'source-doc.md');
    await new Promise((r) => setTimeout(r, 300));
    const changes = win.webContents.sent.filter((m) => m.channel === 'file:external-change');
    assert.equal(changes.length, 1);
    assert.equal(changes[0].args[0].filePath, aliasPath);
    assert.equal(changes[0].args[0].content, '# Updated Externally\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-05 & EL-06: atomicWriteFile recreates missing parent dirs and uses fixed-length temp filename', async () => {
  const dir = createTempDir('s5-el05-06-');
  try {
    // EL-05: Missing nested parent directories are created before opening temp file
    const recreatedTarget = path.join(dir, 'removed-parent', 'nested-child', 'recreated.md');
    assert.equal(fs.existsSync(path.dirname(recreatedTarget)), false);
    await atomicWriteFile(recreatedTarget, '# Recreated\n');
    assert.equal(fs.readFileSync(recreatedTarget, 'utf8'), '# Recreated\n');

    // EL-06: Temp file uses short fixed-length `.folio-tmp-<pid>-<12hex>` without full basename
    const longCjkName = `${'长中文测试文档名称'.repeat(12)}.md`;
    const longTarget = path.join(dir, longCjkName);
    const openedPaths = [];
    const origOpen = fs.promises.open.bind(fs.promises);
    const openMock = mock.method(fs.promises, 'open', async (p, ...rest) => {
      openedPaths.push(String(p));
      return origOpen(p, ...rest);
    });
    try {
      await atomicWriteFile(longTarget, '长文件名内容');
    } finally {
      openMock.mock.restore();
    }

    assert.equal(openedPaths.length, 1);
    const tmpBase = path.basename(openedPaths[0]);
    assert.match(
      tmpBase,
      /^\.folio-tmp-\d+-[0-9a-f]{12}$/,
      `Temp filename must be fixed-length without original basename, got: ${tmpBase}`
    );
    assert.equal(fs.readFileSync(longTarget, 'utf8'), '长文件名内容');
    assert.equal(
      fs.readdirSync(dir).some((n) => n.startsWith('.folio-tmp-')),
      false,
      'No temp file should remain after rename'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-07, EL-09, EL-10: PinBoard un-minimize/moveTop, cancel-quit preserves PinBoard, and PDF export waits for lazy images', async () => {
  const dir = createTempDir('s5-main-lifecycle-');
  const outPdf = path.join(dir, 'out.pdf');
  try {
    const h = loadMainHarness({ platform: 'darwin', userDataDir: dir });
    await h.ready();
    const mainWin = h.getMainWindow();
    await h.ipcHandlers.get('app:get-initial-path')();

    // Open PinBoard via pin:add-excerpt
    await h.ipcHandlers.get('pin:add-excerpt')({}, {
      kind: 'code',
      title: 'Snippet',
      html: '<pre><code>hi</code></pre>',
      plainText: 'hi',
    });
    const pinWin = h.getPinWindow();
    assert.ok(pinWin, 'PinBoard window must be created');
    assert.equal(pinWin.isVisible(), true);
    assert.ok(pinWin.moveTopCalls >= 1, 'showPinWindowInactive must call moveTop()');

    // EL-07: Minimize PinBoard -> visible becomes false, Alt+Shift+P restores & surfaces instead of hiding
    pinWin.minimize();
    const minState = await h.ipcHandlers.get('pin:get-state')();
    assert.equal(minState.visible, false, 'Minimized PinBoard must report visible: false');
    const prevRestore = pinWin.restoreCalls;
    const prevMoveTop = pinWin.moveTopCalls;
    const prevHide = pinWin.hideCalls;
    h.globalShortcuts.get('Alt+Shift+P')();
    assert.equal(pinWin.restoreCalls, prevRestore + 1, 'Alt+Shift+P on minimized PinBoard must restore()');
    assert.equal(pinWin.moveTopCalls, prevMoveTop + 1, 'Alt+Shift+P on minimized PinBoard must moveTop()');
    assert.equal(pinWin.hideCalls, prevHide, 'Alt+Shift+P on minimized PinBoard must not hide()');

    // EL-09: before-quit must NOT destroy PinBoard prematurely; canceling unsaved dialog preserves PinBoard & resets isAppQuitting
    h.emitAppEvent('before-quit');
    assert.equal(pinWin.isDestroyed(), false, 'before-quit must NOT destroy PinBoard before close confirmation');

    // PinBoard close event during pending quit must not destroy it while mainWindow is unconfirmed
    const pinCloseDuringQuit = pinWin.close();
    assert.equal(pinCloseDuringQuit.prevented, true);
    assert.equal(pinWin.isDestroyed(), false);

    // Main window requests close -> user cancels unsaved-changes dialog
    h.setDialogShowMessageBox(async () => ({ response: 2 }));
    assert.equal(mainWin.close().prevented, true);
    const choice = await h.ipcHandlers.get('dialog:confirm-unsaved-close')({}, ['dirty.md']);
    assert.equal(choice, 'cancel');
    assert.equal(pinWin.isDestroyed(), false, 'Canceled quit must keep PinBoard alive');

    // Because isAppQuitting was reset on cancel, closing PinBoard directly now hides it instead of destroying it
    const hideBefore = pinWin.hideCalls;
    pinWin.close();
    assert.equal(pinWin.isDestroyed(), false, 'PinBoard must hide rather than destroy after canceled quit');
    assert.equal(pinWin.hideCalls, hideBefore + 1);

    // EL-09 (Save & Close write failure): before-quit + failed file:write resets isAppQuitting
    await h.ipcHandlers.get('pin:show')();
    h.emitAppEvent('before-quit');
    const failedWrite = await h.ipcHandlers.get('file:write')({}, {
      filePath: dir, // writing a file onto an existing directory fails cleanly in catch(err)
      content: 'fail',
      lineEnding: '\n',
      hasBom: false,
      force: true,
    });
    assert.equal(failedWrite.ok, false);
    const hideBefore2 = pinWin.hideCalls;
    pinWin.close();
    assert.equal(pinWin.isDestroyed(), false);
    assert.equal(
      pinWin.hideCalls,
      hideBefore2 + 1,
      'Failed file:write during quit must reset isAppQuitting so PinBoard hides on direct close'
    );

    // EL-10: export:pdf uses the shared bounded fonts + eager lazy-image load helper
    h.setDialogShowSaveDialog(async () => ({ canceled: false, filePath: outPdf }));
    const pdfRes = await h.ipcHandlers.get('export:pdf')({}, {
      html: '<!doctype html><html><body><img loading="lazy" src="data:image/png;base64,AA=="></body></html>',
      defaultName: 'report',
    });
    assert.equal(pdfRes.ok, true, pdfRes.error);
    const pdfScript = h.getExportJsScripts().find((s) => s.includes('document.images'));
    assert.ok(pdfScript, 'export:pdf must wait for document.images');
    assert.ok(pdfScript.includes("img.loading = 'eager'"), 'export:pdf must promote lazy images to eager');
    assert.ok(pdfScript.includes('document.fonts.ready'), 'export:pdf must wait for document.fonts.ready with timeout');

    // Confirming mainWindow close destroys PinBoard cleanly on closed
    await h.ipcHandlers.get('app:confirm-close')();
    assert.equal(mainWin.isDestroyed(), true);
    assert.equal(pinWin.isDestroyed(), true, 'PinBoard must be destroyed once mainWindow closes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-12: themeStore normalizes ./assets paths, strips UTF-8 BOM, and decodes GBK/CP936 ZIP entry names', () => {
  const dir = createTempDir('s5-el12-');
  const themesRoot = path.join(dir, 'themes');
  fs.mkdirSync(themesRoot, { recursive: true });
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );

  try {
    // 1. Standalone JSON theme with UTF-8 BOM
    const bomManifest =
      '\uFEFF' +
      JSON.stringify({
        id: 'bom-theme',
        name: 'BOM Theme',
        mode: 'light',
        colors: { bgCanvas: '#faf9f5', textPrimary: '#222222', accent: '#c96442' },
      });
    const bomPath = path.join(dir, 'bom.folio-theme');
    fs.writeFileSync(bomPath, bomManifest, 'utf8');
    const bomRes = installThemeFromFile(bomPath, themesRoot);
    assert.equal(bomRes.ok, true, bomRes.error);
    assert.equal(bomRes.theme.id, 'bom-theme');

    // 2. ZIP theme with UTF-8 BOM manifest, schema-valid `./assets/...` path, and GBK/CP936 Chinese ZIP entry name (bit 11 unset!)
    // "背景.png" in GBK/CP936: 背 = B1 B3, 景 = BE B0
    const gbkAssetNameBytes = Buffer.concat([
      Buffer.from('assets/', 'ascii'),
      Buffer.from([0xb1, 0xb3, 0xbe, 0xb0]),
      Buffer.from('.png', 'ascii'),
    ]);
    const zipManifest =
      '\uFEFF' +
      JSON.stringify({
        id: 'gbk-dot-slash',
        name: 'GBK Theme',
        mode: 'light',
        colors: { bgCanvas: '#faf9f5', textPrimary: '#222222', accent: '#c96442' },
        background: { type: 'image', asset: './assets/背景.png' },
      });
    const zipBuf = buildZipWithRawNames([
      { name: './theme.json', data: zipManifest, flags: 0 },
      { nameBytes: gbkAssetNameBytes, data: tinyPng, flags: 0 },
    ]);
    const zipPath = path.join(dir, 'gbk-theme.folio-theme.zip');
    fs.writeFileSync(zipPath, zipBuf);

    const zipRes = installThemeFromFile(zipPath, themesRoot);
    assert.equal(zipRes.ok, true, zipRes.error);
    assert.equal(zipRes.theme.background.asset, 'assets/背景.png');
    assert.ok(zipRes.theme.resolvedAssetPath && fs.existsSync(zipRes.theme.resolvedAssetPath));

    // 3. Traversal via ./../ must still be rejected
    const badZipBuf = buildZipWithRawNames([
      {
        name: 'theme.json',
        data: JSON.stringify({
          id: 'bad-traversal',
          name: 'Bad',
          mode: 'light',
          colors: { bgCanvas: '#ffffff', textPrimary: '#111111', accent: '#c96442' },
          background: { type: 'image', asset: './../escape.png' },
        }),
      },
    ]);
    const badZipPath = path.join(dir, 'bad.folio-theme.zip');
    fs.writeFileSync(badZipPath, badZipBuf);
    const badRes = installThemeFromFile(badZipPath, themesRoot);
    assert.equal(badRes.ok, false, './../ traversal must still be rejected');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-13: case-insensitive containment on darwin & win32, case-sensitive on linux, native realpathSync default', () => {
  const dir = createTempDir('s5-el13-');
  const mixedRoot = path.join(dir, 'MyWorkspace');
  const lowerChild = path.join(dir, 'myworkspace', 'photo.png');
  fs.mkdirSync(mixedRoot, { recursive: true });

  try {
    assert.ok(
      resolveContainedPath(mixedRoot, lowerChild, { platform: 'darwin' }),
      'macOS APFS containment must match case-insensitively'
    );
    assert.ok(
      resolveContainedPath(mixedRoot, lowerChild, { platform: 'win32' }),
      'Windows containment must match case-insensitively'
    );
    assert.equal(
      resolveContainedPath(mixedRoot, lowerChild, { platform: 'linux' }),
      null,
      'Linux containment must stay case-sensitive'
    );

    const macAuth = createMediaAuthorizer({
      platform: 'darwin',
      realpathSync: (p) => p,
    });
    macAuth.authorizeRoot(mixedRoot);
    assert.equal(
      macAuth.isAuthorizedPath(lowerChild),
      true,
      'createMediaAuthorizer on darwin must authorize case-variant APFS realpaths'
    );

    const linuxAuth = createMediaAuthorizer({
      platform: 'linux',
      realpathSync: (p) => p,
    });
    linuxAuth.authorizeRoot(mixedRoot);
    assert.equal(linuxAuth.isAuthorizedPath(lowerChild), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-14: validateCreateFileInFolder & imageStore reject Windows illegal chars, trailing dots/spaces, and reserved names', () => {
  const dir = createTempDir('s5-el14-');
  try {
    for (const bad of [
      'bad*name',
      'bad?name',
      'bad"name',
      'bad<name>',
      'bad|name',
      'bad\nname',
      'bad\tname',
      'bad\x1fname',
      'trailing.',
      'trailing ',
      'trailing.md.',
      'trailing.md ',
      'con',
      'CON.md',
      'prn',
      'aux.md',
      'nul',
      'COM1',
      'lpt9.md',
      'con.v2',
      'NUL.backup.md',
    ]) {
      assert.equal(
        validateCreateFileInFolder(dir, bad).ok,
        false,
        `validateCreateFileInFolder must reject "${JSON.stringify(bad)}"`
      );
    }

    for (const good of ['console', 'console.md', 'notes-2026', 'my note.md', 'con_notes.md']) {
      assert.equal(
        validateCreateFileInFolder(dir, good).ok,
        true,
        `validateCreateFileInFolder must allow "${good}"`
      );
    }

    assert.equal(sanitizePathSegment('con.v2'), '_con.v2');
    assert.equal(sanitizePathSegment('NUL.1'), '_NUL.1');
    assert.equal(sanitizePathSegment('COM3.log'), '_COM3.log');
    assert.equal(sanitizePathSegment('console.v2'), 'console.v2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-15: external URL validation and try/catch guards on shell:open-external and setWindowOpenHandler', async () => {
  assert.equal(isAllowedExternalUrl('https://example.com/docs'), true);
  assert.equal(isAllowedExternalUrl('HTTP://EXAMPLE.COM'), true);
  assert.equal(isAllowedExternalUrl('mailto:user@example.com'), true);
  assert.equal(isAllowedExternalUrl('https://'), false);
  assert.equal(isAllowedExternalUrl('http://'), false);
  assert.equal(isAllowedExternalUrl('mailto:'), false);
  assert.equal(isAllowedExternalUrl('mailto:   '), false);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('file:///C:/Windows/cmd.exe'), false);
  assert.equal(isAllowedExternalUrl('ms-msdt:/id'), false);

  const dir = createTempDir('s5-el15-');
  try {
    let calls = 0;
    const h = loadMainHarness({
      userDataDir: dir,
      shellOpenExternalImpl: async () => {
        calls += 1;
        throw new Error('No default mail client');
      },
    });
    await h.ready();

    // Malformed URL rejected without invoking shell.openExternal
    assert.equal(await h.ipcHandlers.get('shell:open-external')({}, 'https://'), false);
    assert.equal(calls, 0);

    // Failing shell.openExternal returns false cleanly instead of throwing
    assert.equal(await h.ipcHandlers.get('shell:open-external')({}, 'mailto:test@example.com'), false);
    assert.equal(calls, 1);

    // setWindowOpenHandler denies and swallows async openExternal failure cleanly
    const handler = h.getWindowOpenHandler();
    assert.deepEqual({ ...handler({ url: 'https://example.com' }) }, { action: 'deny' });
    assert.deepEqual({ ...handler({ url: 'https://' }) }, { action: 'deny' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EL-16: extractPathsFromArgv returns all valid paths and main.cjs queues all on startup and second-instance', async () => {
  const dir = createTempDir('s5-el16-');
  const f1 = path.join(dir, 'one.md');
  const f2 = path.join(dir, 'two.md');
  const f3 = path.join(dir, 'three.md');
  const sub = path.join(dir, 'notes');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(f1, '# One\n', 'utf8');
  fs.writeFileSync(f2, '# Two\n', 'utf8');
  fs.writeFileSync(f3, '# Three\n', 'utf8');

  try {
    const parsed = extractPathsFromArgv(
      ['Folio.exe', '--user-data-dir', dir, 'one.md', 'two.md', 'one.md', 'notes', '\\\\evil\\share\\a.md'],
      dir,
      { isPackaged: true }
    );
    assert.deepEqual(parsed, [f1, f2, sub]);

    // Startup queues all CLI paths: get-initial-path returns f1 and dispatches f2 via app:open-path
    const h = loadMainHarness({
      userDataDir: dir,
      argv: ['Folio.exe', f1, f2],
      cwd: dir,
    });
    await h.ready();
    const first = await h.ipcHandlers.get('app:get-initial-path')();
    assert.equal(first, f1);
    await new Promise((r) => setTimeout(r, 20));
    const win = h.getMainWindow();
    const opened = win.webContents.sent
      .filter((m) => m.channel === 'app:open-path')
      .map((m) => m.args[0]);
    assert.deepEqual(opened, [f2]);

    // second-instance delivers ALL passed paths
    h.emitAppEvent('second-instance', {}, ['Folio.exe', f3, sub], dir);
    const openedAfter = win.webContents.sent
      .filter((m) => m.channel === 'app:open-path')
      .map((m) => m.args[0]);
    assert.deepEqual(openedAfter, [f2, f3, sub]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UX-06 & UX-14: ISO/JIS Shift+Digit shortcuts resolve cleanly and Windows LeftCtrl+LeftAlt AltGr chars are protected', () => {
  const defaults = resolveShortcutBindings();

  // UX-06: DE/ES/IT/Nordic Shift+Digit7 produces '/', JIS produces "'"
  assert.deepEqual(
    acceleratorFromEvent({ key: '/', code: 'Digit7', ctrlKey: true, shiftKey: true }, false),
    { ok: true, accel: 'Mod+Shift+7' }
  );
  assert.equal(
    matchShortcutEvent({ key: '/', code: 'Digit7', ctrlKey: true, shiftKey: true }, defaults, false, true, 'editor'),
    'editor.insertOrderedList'
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: "'", code: 'Digit7', ctrlKey: true, shiftKey: true }, false),
    { ok: true, accel: 'Mod+Shift+7' }
  );
  assert.equal(
    matchShortcutEvent({ key: "'", code: 'Digit7', ctrlKey: true, shiftKey: true }, defaults, false, true, 'editor'),
    'editor.insertOrderedList'
  );
  // DE Shift+Digit0 produces '='
  assert.deepEqual(
    acceleratorFromEvent({ key: '=', code: 'Digit0', ctrlKey: true, shiftKey: true }, false),
    { ok: true, accel: 'Mod+Shift+0' }
  );
  // French AZERTY Shift+Digit7 produces '7'
  assert.deepEqual(
    acceleratorFromEvent({ key: '7', code: 'Digit7', ctrlKey: true, shiftKey: true }, false),
    { ok: true, accel: 'Mod+Shift+7' }
  );

  // UX-14: Windows LeftCtrl+LeftAlt (AltGraph === false) producing composed characters
  for (const evt of [
    { key: 'ć', code: 'KeyC', ctrlKey: true, altKey: true, getModifierState: () => false },
    { key: '€', code: 'KeyE', ctrlKey: true, altKey: true, getModifierState: () => false },
    { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: () => false },
    { key: '{', code: 'Digit7', ctrlKey: true, altKey: true, getModifierState: () => false },
    { key: '#', code: 'Digit3', ctrlKey: true, altKey: true, getModifierState: () => false },
  ]) {
    assert.deepEqual(
      acceleratorFromEvent(evt, false),
      { ok: false, reason: 'altgr' },
      `Windows LeftCtrl+LeftAlt composed char "${evt.key}" (${evt.code}) must be treated as altgr`
    );
  }

  // Genuine US/CN Ctrl+Alt shortcuts without composed chars remain valid
  assert.deepEqual(
    acceleratorFromEvent(
      { key: 'q', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: () => false },
      false
    ),
    { ok: true, accel: 'Mod+Alt+Q' }
  );
  assert.deepEqual(
    acceleratorFromEvent(
      { key: '7', code: 'Digit7', ctrlKey: true, altKey: true, getModifierState: () => false },
      false
    ),
    { ok: true, accel: 'Mod+Alt+7' }
  );
});

test('UX-13: MediaLightbox scaleLightboxPanForStep scales pan proportionally by nextZoom / oldZoom', () => {
  const tsxSource = fs.readFileSync(LIGHTBOX_TSX_PATH, 'utf8');
  const match = tsxSource.match(/export function scaleLightboxPanForStep\([\s\S]*?\n\}/);
  assert.ok(match, 'scaleLightboxPanForStep must be exported in MediaLightbox.tsx');
  const stripped = stripTypeScriptTypes(match[0].replace(/^export\s+/, ''), { mode: 'transform' });
  const scaleLightboxPanForStep = vm.runInNewContext(`(${stripped})`, { clampLightboxZoom });

  const clone = (v) => JSON.parse(JSON.stringify(v));

  // Zooming out from 2.0x to 1.5x (ratio = 0.75) scales pan cleanly toward center
  assert.deepEqual(clone(scaleLightboxPanForStep(2, { x: 200, y: -120 }, -0.5)), {
    zoom: 1.5,
    pan: { x: 150, y: -90 },
  });

  // Zooming in from 1.0x to 1.25x (ratio = 1.25) scales pan proportionally
  assert.deepEqual(clone(scaleLightboxPanForStep(1, { x: 100, y: 40 }, 0.25)), {
    zoom: 1.25,
    pan: { x: 125, y: 50 },
  });

  // At min zoom clamp (0.25x), pan stays unchanged
  assert.deepEqual(clone(scaleLightboxPanForStep(0.25, { x: 30, y: -15 }, -0.25)), {
    zoom: 0.25,
    pan: { x: 30, y: -15 },
  });
});
