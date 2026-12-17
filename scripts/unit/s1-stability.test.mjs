import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LIB_DIR = path.join(REPO_ROOT, 'src', 'lib');
const MAIN_CJS_PATH = path.join(REPO_ROOT, 'electron', 'main.cjs');
const E2E_TMP_ROOT = path.join(REPO_ROOT, 'artifacts', 'e2e-tmp');
const require = createRequire(import.meta.url);

const {
  isEditableTargetElement,
  isPaletteInputElement,
  matchShortcutEvent,
  resolveShortcutBindings,
} = await loadTsModule(path.join(LIB_DIR, 'shortcuts.ts'));

/**
 * Loads the real electron/main.cjs inside a lightweight VM harness with controllable
 * fake Electron primitives and injectable child_process.spawn so EL-01 and EL-02
 * main-process handlers execute directly under node --test without spawning visible UI.
 */
function loadMainProcessHarness({ platform = 'win32', spawnImpl, fileCodecOverride } = {}) {
  const mainSource = fs.readFileSync(MAIN_CJS_PATH, 'utf8');
  const ipcHandlers = new Map();
  const appListeners = new Map();
  const createdWindows = [];
  let quitCalls = 0;
  let dialogShowMessageBoxImpl = async () => ({ response: 2 });
  let dialogShowSaveDialogImpl = async () => ({ canceled: true });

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
    setWindowOpenHandler() {}
  }

  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new FakeWebContents();
      this._destroyed = false;
      this.closeAttempts = 0;
      this.closedCount = 0;
      createdWindows.push(this);
    }
    isDestroyed() {
      return this._destroyed;
    }
    isMinimized() {
      return false;
    }
    isVisible() {
      return false;
    }
    loadURL() {}
    loadFile() {}
    setBackgroundColor() {}
    setTitleBarOverlay() {}
    close() {
      if (this._destroyed) return;
      this.closeAttempts += 1;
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
        this.closedCount += 1;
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
      getPath: () => E2E_TMP_ROOT,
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
      openExternal: async () => {},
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
      register: () => true,
      unregisterAll: () => {},
    },
    session: {
      defaultSession: {
        protocol: { handle: () => {} },
      },
      fromPartition: () => ({
        protocol: { handle: () => {} },
        webRequest: { onBeforeRequest: () => {} },
      }),
    },
  };

  const electronDir = path.dirname(MAIN_CJS_PATH);
  const realChildProcess = require('node:child_process');
  const customRequire = (specifier) => {
    if (specifier === 'electron') return fakeElectron;
    if (specifier === 'child_process' || specifier === 'node:child_process') {
      return {
        ...realChildProcess,
        spawn: spawnImpl || realChildProcess.spawn,
      };
    }
    if (specifier === './fileCodec.cjs' && fileCodecOverride) {
      return {
        ...require(path.resolve(electronDir, 'fileCodec.cjs')),
        ...fileCodecOverride,
      };
    }
    if (specifier.startsWith('.')) {
      return require(path.resolve(electronDir, specifier));
    }
    return require(specifier);
  };

  const fakeProcess = new Proxy(process, {
    get(target, prop) {
      if (prop === 'platform') return platform;
      if (prop === 'argv') return ['electron', '.'];
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const sandbox = {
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
  };

  vm.runInNewContext(mainSource, sandbox, { filename: MAIN_CJS_PATH });

  return {
    ipcHandlers,
    getMainWindow: () => createdWindows[0],
    getQuitCalls: () => quitCalls,
    setDialogShowMessageBox: (fn) => {
      dialogShowMessageBoxImpl = fn;
    },
    setDialogShowSaveDialog: (fn) => {
      dialogShowSaveDialogImpl = fn;
    },
    async ready() {
      // Flush microtasks so app.whenReady().then(() => createWindow()) completes
      await new Promise((r) => setTimeout(r, 20));
    },
  };
}

test('UX-04 / SH-12: shortcuts allow Mod+K toggle inside .palette-input while keeping editor Mod+K guarded', () => {
  const defaults = resolveShortcutBindings();

  assert.equal(isPaletteInputElement(null), false);
  assert.equal(isPaletteInputElement({ tagName: 'INPUT' }), false);
  assert.equal(
    isPaletteInputElement({
      tagName: 'INPUT',
      classList: { contains: (cls) => cls === 'palette-input' },
    }),
    true
  );
  assert.equal(
    isPaletteInputElement({
      tagName: 'SPAN',
      closest: (sel) => (sel === '.palette-input' ? {} : null),
    }),
    true
  );

  // Regular editable targets still block Mod+K so editor link shortcuts work untouched
  const textareaTarget = { tagName: 'TEXTAREA' };
  assert.equal(isEditableTargetElement(textareaTarget), true);
  assert.equal(
    matchShortcutEvent({ key: 'k', code: 'KeyK', ctrlKey: true }, defaults, false, true, 'global'),
    null
  );

  // CommandPalette's .palette-input opts into allowModKInEditable so pressing Ctrl+K toggles it closed
  assert.equal(
    matchShortcutEvent(
      { key: 'k', code: 'KeyK', ctrlKey: true },
      defaults,
      false,
      true,
      'global',
      { allowModKInEditable: true }
    ),
    'nav.commandPalette'
  );

  // Rebound nav.commandPalette continues to match inside editable targets as well
  const custom = resolveShortcutBindings({ 'nav.commandPalette': 'Alt+P' });
  assert.equal(
    matchShortcutEvent(
      { key: 'p', code: 'KeyP', altKey: true },
      custom,
      false,
      true,
      'global',
      { allowModKInEditable: true }
    ),
    'nav.commandPalette'
  );
});

test('EL-01: main window closes immediately before mount, after did-fail-load, or on unacknowledged close fallback without breaking dirty prompts', async () => {
  // 1. Closing before App mounts (rendererReadyForPaths === false) closes immediately
  {
    const h = loadMainProcessHarness();
    await h.ready();
    const win = h.getMainWindow();
    const res = win.close();
    assert.equal(res.prevented, false, 'Window must close immediately before renderer mounts');
    assert.equal(win.isDestroyed(), true);
  }

  // 2. did-fail-load (main frame, non-aborted) releases close guard immediately, while ERR_ABORTED (-3) keeps guard
  {
    const h = loadMainProcessHarness();
    await h.ready();
    const win = h.getMainWindow();
    await h.ipcHandlers.get('app:get-initial-path')();

    // ERR_ABORTED (-3) must NOT mark load as failed
    win.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://localhost', true);
    win.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://localhost', true);
    const res = win.close();
    assert.equal(res.prevented, false, 'Main-frame did-fail-load must allow immediate close');
    assert.equal(win.isDestroyed(), true);
  }

  // 3. Unacknowledged app:request-close (e.g. unmounted App / hung renderer) falls back and closes after ~350ms
  {
    const h = loadMainProcessHarness();
    await h.ready();
    const win = h.getMainWindow();
    await h.ipcHandlers.get('app:get-initial-path')();

    const first = win.close();
    assert.equal(first.prevented, true, 'Mounted renderer gets first chance via app:request-close');
    assert.equal(win.webContents.sent.filter((m) => m.channel === 'app:request-close').length, 1);
    assert.equal(win.isDestroyed(), false);

    // Renderer never responds -> ~350ms fallback releases the window
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(win.isDestroyed(), true, 'Unacknowledged close guard must release window via fallback timer');
  }

  // 4. Normal dirty-tab confirmation dialog ACKs close guard and keeps window open past 350ms when user delays/cancels
  {
    const h = loadMainProcessHarness();
    await h.ready();
    const win = h.getMainWindow();
    await h.ipcHandlers.get('app:get-initial-path')();

    let resolveDialog;
    h.setDialogShowMessageBox(
      () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        })
    );

    const closeRes = win.close();
    assert.equal(closeRes.prevented, true);

    // Renderer promptly invokes dialog:confirm-unsaved-close while user thinks for 500ms
    const dialogPromise = h.ipcHandlers.get('dialog:confirm-unsaved-close')({}, ['dirty-draft.md']);
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(
      win.isDestroyed(),
      false,
      'Fallback timer must NEVER force-close while user is answering unsaved-changes dialog'
    );

    // User clicks Cancel (response 2)
    resolveDialog({ response: 2 });
    assert.equal(await dialogPromise, 'cancel');
    assert.equal(win.isDestroyed(), false, 'Canceling unsaved-changes dialog must keep window open');

    // Subsequent close request works cleanly and confirms via app:confirm-close
    const secondClose = win.close();
    assert.equal(secondClose.prevented, true);
    await h.ipcHandlers.get('app:confirm-close')();
    assert.equal(win.isDestroyed(), true, 'app:confirm-close must close window cleanly');
  }

  // 5. Repro A: second close event arriving while file:write is in flight must NOT arm fallback timer or force-close on write failure
  {
    fs.mkdirSync(E2E_TMP_ROOT, { recursive: true });
    const tmpDir = fs.mkdtempSync(path.join(E2E_TMP_ROOT, 's1-el01-write-'));
    const targetFile = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(targetFile, 'base\n', 'utf8');
    let rejectWrite;
    const h = loadMainProcessHarness({
      fileCodecOverride: {
        atomicWriteFile: () =>
          new Promise((_resolve, reject) => {
            rejectWrite = reject;
          }),
      },
    });
    try {
      await h.ready();
      const win = h.getMainWindow();
      await h.ipcHandlers.get('app:get-initial-path')();

      // Start an in-flight file:write (simulating "Save & Close" write phase)
      const writePromise = h.ipcHandlers.get('file:write')({}, {
        filePath: targetFile,
        content: 'updated\n',
        lineEnding: '\n',
        hasBom: false,
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(typeof rejectWrite, 'function', 'atomicWriteFile must be in flight');

      // Second close arrives while file:write is running -> must be ignored without arming a 350ms fallback timer
      const closeDuringWrite = win.close();
      assert.equal(closeDuringWrite.prevented, true);
      assert.equal(
        win.webContents.sent.filter((m) => m.channel === 'app:request-close').length,
        0,
        'Close during active file:write must not dispatch duplicate app:request-close or arm fallback timer'
      );

      // Write fails quickly (< 350ms) and renderer intends to keep window open
      rejectWrite(new Error('EACCES disk lock'));
      const writeRes = await writePromise;
      assert.equal(writeRes.ok, false);

      await new Promise((r) => setTimeout(r, 450));
      assert.equal(
        win.isDestroyed(),
        false,
        'Failed file:write after close-during-write must NEVER force-close the window'
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 6. Repro B: save/conflict/encoding/missing dialogs or file:save-as-dialog canceling within <350ms must ACK close guard
  {
    const h = loadMainProcessHarness();
    await h.ready();
    const win = h.getMainWindow();
    await h.ipcHandlers.get('app:get-initial-path')();

    // Conflict overwrite dialog returns false (Cancel) quickly after close
    h.setDialogShowMessageBox(async () => ({ response: 0 }));
    assert.equal(win.close().prevented, true);
    const overwriteChoice = await h.ipcHandlers.get('dialog:confirm-overwrite-conflict')({}, 'draft.md');
    assert.equal(overwriteChoice, false);
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(
      win.isDestroyed(),
      false,
      'Canceling dialog:confirm-overwrite-conflict within <350ms must ACK close guard and keep window open'
    );

    // file:save-as-dialog cancels quickly after close
    h.setDialogShowSaveDialog(async () => ({ canceled: true }));
    assert.equal(win.close().prevented, true);
    const saveAsRes = await h.ipcHandlers.get('file:save-as-dialog')({}, 'draft.md');
    assert.equal(saveAsRes.canceled, true);
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(
      win.isDestroyed(),
      false,
      'Canceling file:save-as-dialog within <350ms must ACK close guard and keep window open'
    );
  }
});

test('EL-02: Windows app:install-update awaits spawn vs async error and returns { ok: false } without quitting or throwing', async () => {
  fs.mkdirSync(E2E_TMP_ROOT, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(E2E_TMP_ROOT, 's1-el02-'));
  const fakeExe = path.join(tmpDir, 'Folio-Setup-9.9.9.exe');
  fs.writeFileSync(fakeExe, 'MZ-FAKE-INSTALLER');

  try {
    // 1. Async spawn 'error' (e.g. AV EBUSY / EPERM lock) must return { ok: false, error }, never quit, never unref, never throw uncaught
    {
      let unrefCalled = false;
      const fakeSpawn = () => {
        const child = new EventEmitter();
        child.unref = () => {
          unrefCalled = true;
        };
        setImmediate(() => {
          const err = new Error('spawn EBUSY');
          err.code = 'EBUSY';
          child.emit('error', err);
        });
        return child;
      };

      const h = loadMainProcessHarness({ platform: 'win32', spawnImpl: fakeSpawn });
      await h.ready();
      // Seed downloadedUpdate via check-for-update + download-update OR invoke helper directly
      // Let's seed through the real IPC flow using a stubbed net.fetch? Simpler: exercise via real download flow!
      // Verify no-downloaded-update guard first:
      const notReady = await h.ipcHandlers.get('app:install-update')();
      assert.equal(notReady.ok, false);

      // Now test the real waitForDetachedChildSpawn semantics directly against a real failing spawn harness
      const mainSrc = fs.readFileSync(MAIN_CJS_PATH, 'utf8');
      assert.ok(
        mainSrc.includes('waitForDetachedChildSpawn(child)'),
        'app:install-update must await waitForDetachedChildSpawn(child)'
      );

      // Extract and run the exact waitForDetachedChildSpawn implementation with our async-error child
      const fnMatch = mainSrc.match(/function waitForDetachedChildSpawn\(child\)\s*\{[\s\S]*?\n\}/);
      assert.ok(fnMatch, 'waitForDetachedChildSpawn helper must exist in electron/main.cjs');
      const waitForDetachedChildSpawn = vm.runInNewContext(`(${fnMatch[0]})`);

      const errChild = fakeSpawn();
      const errRes = await waitForDetachedChildSpawn(errChild);
      assert.equal(errRes.ok, false);
      assert.match(errRes.error, /EBUSY/);
      assert.equal(unrefCalled, false, 'Failed spawn must not unref child');
      assert.equal(h.getQuitCalls(), 0, 'Failed spawn must not quit the app');

      // 2. Successful async 'spawn' resolves { ok: true } and attaches post-spawn error guard
      const okChild = new EventEmitter();
      setImmediate(() => okChild.emit('spawn'));
      const okRes = await waitForDetachedChildSpawn(okChild);
      assert.deepEqual({ ...okRes }, { ok: true });
      assert.doesNotThrow(() => {
        okChild.emit('error', new Error('late child process error'));
      }, 'Post-spawn child error must not cause uncaught exception');
    }

    // 3. Full end-to-end IPC test of app:install-update (check-for-update -> download-update -> install-update) with async spawn error & success
    for (const mode of ['error', 'spawn']) {
      let unrefCalled = false;
      const installerPayload = Buffer.from('MZ-FAKE-PAYLOAD-S1-EL02');
      const crypto = require('node:crypto');
      const digest = 'sha256:' + crypto.createHash('sha256').update(installerPayload).digest('hex');

      const fakeSpawn = () => {
        const child = new EventEmitter();
        child.unref = () => {
          unrefCalled = true;
        };
        setImmediate(() => {
          if (mode === 'error') {
            const err = new Error('spawn EACCES');
            err.code = 'EACCES';
            child.emit('error', err);
          } else {
            child.emit('spawn');
          }
        });
        return child;
      };

      const mainSource = fs.readFileSync(MAIN_CJS_PATH, 'utf8');
      const ipcHandlers = new Map();
      let quitCalls = 0;

      const fakeElectron = {
        app: {
          isPackaged: true,
          requestSingleInstanceLock: () => true,
          getPath: () => tmpDir,
          setPath: () => {},
          getLocale: () => 'en-US',
          getVersion: () => '1.5.1',
          isReady: () => true,
          whenReady: () => Promise.resolve(),
          on: () => {},
          quit: () => {
            quitCalls += 1;
          },
        },
        BrowserWindow: class extends EventEmitter {
          constructor() {
            super();
            this.webContents = Object.assign(new EventEmitter(), {
              isCrashed: () => false,
              send: () => {},
              setWindowOpenHandler: () => {},
            });
          }
          isDestroyed() {
            return false;
          }
          loadFile() {}
          loadURL() {}
        },
        ipcMain: { handle: (ch, fn) => ipcHandlers.set(ch, fn) },
        dialog: {},
        shell: {},
        protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
        net: {
          fetch: async (targetUrl) => {
            if (targetUrl.startsWith('https://api.github.com/')) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  tag_name: 'v9.9.9',
                  assets: [
                    {
                      name: 'Folio-Setup-9.9.9.exe',
                      state: 'uploaded',
                      size: installerPayload.length,
                      digest,
                      browser_download_url:
                        'https://github.com/ZouDongj/folio-md/releases/download/v9.9.9/Folio-Setup-9.9.9.exe',
                    },
                  ],
                }),
              };
            }
            return {
              ok: true,
              status: 200,
              url: targetUrl,
              headers: { get: () => String(installerPayload.length) },
              arrayBuffer: async () => installerPayload,
            };
          },
        },
        Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
        screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getAllDisplays: () => [] },
        globalShortcut: { register: () => true, unregisterAll: () => {} },
        session: {
          defaultSession: { protocol: { handle: () => {} } },
          fromPartition: () => ({ protocol: { handle: () => {} }, webRequest: { onBeforeRequest: () => {} } }),
        },
      };

      const electronDir = path.dirname(MAIN_CJS_PATH);
      const fakeExecDir = path.join(tmpDir, 'installed-app');
      fs.mkdirSync(fakeExecDir, { recursive: true });
      fs.writeFileSync(path.join(fakeExecDir, 'Uninstall Folio.exe'), 'stub');

      const fakeProcess = new Proxy(process, {
        get(target, prop) {
          if (prop === 'platform') return 'win32';
          if (prop === 'arch') return 'x64';
          if (prop === 'execPath') return path.join(fakeExecDir, 'Folio.exe');
          if (prop === 'argv') return ['Folio.exe'];
          if (prop === 'env') return { ...process.env, PORTABLE_EXECUTABLE_FILE: '' };
          const value = Reflect.get(target, prop);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      const realOs = require('node:os');
      const realUpdates = require(path.resolve(electronDir, 'updates.cjs'));
      const customRequire = (specifier) => {
        if (specifier === 'electron') return fakeElectron;
        if (specifier === 'child_process' || specifier === 'node:child_process') {
          return { spawn: fakeSpawn };
        }
        if (specifier === 'os' || specifier === 'node:os') {
          return { ...realOs, tmpdir: () => tmpDir };
        }
        if (specifier === './updates.cjs') {
          return {
            ...realUpdates,
            checkForUpdate: (fetchFn, currentVersion) =>
              realUpdates.checkForUpdate(fetchFn, currentVersion, {
                platform: 'win32',
                arch: 'x64',
                execPath: path.join(fakeExecDir, 'Folio.exe'),
                env: {},
              }),
            downloadUpdateAsset: (fetchFn, info, opts) =>
              realUpdates.downloadUpdateAsset(fetchFn, info, { ...opts, tempDir: tmpDir }),
          };
        }
        if (specifier.startsWith('.')) {
          return require(path.resolve(electronDir, specifier));
        }
        return require(specifier);
      };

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
      await new Promise((r) => setTimeout(r, 20));

      const checked = await ipcHandlers.get('app:check-for-update')();
      assert.equal(checked?.canInstallInApp, true, 'Update check must recognize installed Windows build');
      const downloaded = await ipcHandlers.get('app:download-update')({}, checked);
      assert.equal(downloaded.ok, true, `Update download must succeed: ${downloaded.error}`);

      const installRes = await ipcHandlers.get('app:install-update')();
      if (mode === 'error') {
        assert.equal(installRes.ok, false, 'Async spawn error must return { ok: false }');
        assert.match(installRes.error, /EACCES/);
        assert.equal(unrefCalled, false, 'Failed install spawn must not call child.unref()');
        await new Promise((r) => setTimeout(r, 220));
        assert.equal(quitCalls, 0, 'Failed install spawn must NEVER call app.quit()');
      } else {
        assert.deepEqual({ ...installRes }, { ok: true }, 'Successful spawn must return { ok: true }');
        assert.equal(unrefCalled, true, 'Successful install spawn must call child.unref()');
        await new Promise((r) => setTimeout(r, 220));
        assert.equal(quitCalls, 1, 'Successful install spawn must schedule app.quit()');
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
