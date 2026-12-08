import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

const {
  isUncPath,
  isExecutableOrScriptPath,
  resolveContainedPath,
} = require('../../electron/mediaTypes.cjs');
const {
  decodeFileBuffer,
  encodeUtf8Buffer,
  atomicWriteFile,
} = require('../../electron/fileCodec.cjs');
const {
  inlineExportFontsInHtml,
  inlineLocalImagesInHtml,
} = require('../../electron/exportAssets.cjs');
const {
  isAllowedExportUrl,
  hardenExportHtmlForWindow,
} = require('../../electron/exportSecurity.cjs');
const {
  createMediaAuthorizer,
  isAllowedAppNavigationUrl,
  extractPathFromArgv,
  validateCreateFileInFolder,
  shouldIgnoreFolderWatchEvent,
} = require('../../electron/mainSecurity.cjs');
const {
  DEFAULT_FOLIO_REPOSITORY,
  compareVersions,
  checkForUpdate,
  downloadUpdateAsset,
  isAllowedDownloadUrl,
} = require('../../electron/updates.cjs');
const { installThemeFromFile, isThemePackagePath } = require('../../electron/themeStore.cjs');
const { clampPinBounds, clampPinOpacity } = require('../../electron/pinStore.cjs');
const { searchFolderContent } = require('../../electron/folderSearch.cjs');
const { saveImageAsset } = require('../../electron/imageStore.cjs');

const E2E_TMP_ROOT = path.join(REPO_ROOT, 'artifacts', 'e2e-tmp');

function createTempDir(prefix) {
  fs.mkdirSync(E2E_TMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(E2E_TMP_ROOT, prefix));
}

after(() => {
  try {
    if (fs.existsSync(E2E_TMP_ROOT) && fs.readdirSync(E2E_TMP_ROOT).length === 0) {
      fs.rmdirSync(E2E_TMP_ROOT);
    }
    const artifactsDir = path.dirname(E2E_TMP_ROOT);
    if (fs.existsSync(artifactsDir) && fs.readdirSync(artifactsDir).length === 0) {
      fs.rmdirSync(artifactsDir);
    }
  } catch {
    // Ignore cleanup race
  }
});

function buildCustomZip(entries) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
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
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = entry.store ? raw : zlib.deflateRawSync(raw);
    const method = entry.store ? 0 : 8;
    const crc = crc32(raw);
    const headerUncompSize = entry.forgedUncompSize ?? raw.length;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(headerUncompSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(headerUncompSize, 24);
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

test('mediaTypes: UNC (including mixed slashes), ADS/executable classification, and path containment', () => {
  assert.equal(isUncPath('\\\\attacker\\share\\a.png'), true);
  assert.equal(isUncPath('//attacker/share/a.png'), true);
  assert.equal(isUncPath('/\\attacker\\share\\a.png'), true);
  assert.equal(isUncPath('\\/attacker/share/a.png'), true);
  assert.equal(isUncPath('\\\\?\\UNC\\attacker\\share\\a.png'), true);
  assert.equal(isUncPath('C:\\Users\\demo\\a.png'), false);
  assert.equal(isUncPath('/Users/demo/a.png'), false);

  assert.equal(isExecutableOrScriptPath('C:\\docs\\run.bat'), true);
  assert.equal(isExecutableOrScriptPath('C:\\docs\\run.BAT. '), true);
  assert.equal(isExecutableOrScriptPath('C:\\docs\\payload.bat::$DATA'), true);
  assert.equal(isExecutableOrScriptPath('C:\\docs\\installer.msix'), true);
  assert.equal(isExecutableOrScriptPath('/tmp/script.sh'), true);
  assert.equal(isExecutableOrScriptPath('/tmp/app.desktop'), true);
  assert.equal(isExecutableOrScriptPath('C:\\docs\\payload.lnk'), true);
  assert.equal(isExecutableOrScriptPath('C:\\docs\\report.pdf'), false);
  assert.equal(isExecutableOrScriptPath('C:\\docs\\sheet.xlsx'), false);

  const root = path.join(os.tmpdir(), 'folio-root-check');
  assert.equal(resolveContainedPath(root, '../outside.md'), null);
  assert.equal(resolveContainedPath(root, path.resolve(root, '..', 'outside.md')), null);
  assert.equal(resolveContainedPath(root, 'sub/note.md'), path.resolve(root, 'sub/note.md'));
  assert.equal(resolveContainedPath(root, '.'), null);
  assert.equal(resolveContainedPath(root, '.', { allowSelf: true }), path.resolve(root));
});

test('mainSecurity: media root scoping, navigation URL guard, CLI argv parser, file creation & watcher filter', () => {
  const dir = createTempDir('main-sec-');
  try {
    const fakeHome = path.join(dir, 'home');
    const downloadsDir = path.join(fakeHome, 'Downloads');
    const picturesDir = path.join(fakeHome, 'Pictures');
    const repoDocsDir = path.join(dir, 'repo', 'docs');
    const repoImgDir = path.join(dir, 'repo', 'images');
    fs.mkdirSync(downloadsDir, { recursive: true });
    fs.mkdirSync(picturesDir, { recursive: true });
    fs.mkdirSync(repoDocsDir, { recursive: true });
    fs.mkdirSync(repoImgDir, { recursive: true });

    const authorizer = createMediaAuthorizer({
      homedir: () => fakeHome,
      tmpdir: () => path.join(dir, 'tmp'),
    });

    // Opening Downloads/untrusted.md MUST NOT widen access to home/Pictures
    authorizer.authorizeDocumentDir(path.join(downloadsDir, 'untrusted.md'));
    assert.equal(authorizer.isAuthorizedPath(path.join(downloadsDir, 'ok.png')), true);
    assert.equal(authorizer.isAuthorizedPath(path.join(picturesDir, 'secret.png')), false);

    // Opening repo/docs/guide.md allows sibling repo/images/fig.png via repo/ parent
    authorizer.authorizeDocumentDir(path.join(repoDocsDir, 'guide.md'));
    assert.equal(authorizer.isAuthorizedPath(path.join(repoImgDir, 'fig.png')), true);
    assert.equal(authorizer.isAuthorizedPath('\\\\attacker\\share\\a.png'), false);

    // Navigation URL guard
    const distIndex = path.join(REPO_ROOT, 'dist', 'index.html');
    const distIndexUrl = new URL(`file:///${distIndex.replace(/\\/g, '/')}`).href;
    assert.equal(isAllowedAppNavigationUrl(`${distIndexUrl}?window=pin`, { isDev: false, appIndexPath: distIndex }), true);
    assert.equal(isAllowedAppNavigationUrl('file:///C:/Users/victim/payload.html', { isDev: false, appIndexPath: distIndex }), false);
    assert.equal(isAllowedAppNavigationUrl('http://localhost:5173/?window=pin', { isDev: true, appIndexPath: distIndex }), true);
    assert.equal(isAllowedAppNavigationUrl('https://evil.example/', { isDev: true, appIndexPath: distIndex }), false);

    // CLI argv extraction skips value flags, resolves relative cwd, recognizes .folio-theme, rejects UNC
    const notePath = path.join(repoDocsDir, 'readme.md');
    const themePath = path.join(repoDocsDir, 'my.folio-theme');
    fs.writeFileSync(notePath, '# Hi\n', 'utf8');
    fs.writeFileSync(themePath, '{}', 'utf8');

    const extracted = extractPathFromArgv(
      ['folio.exe', '--user-data-dir', dir, 'readme.md'],
      repoDocsDir,
      { isPackaged: true, isThemePackagePath }
    );
    assert.equal(extracted, notePath);

    const extractedTheme = extractPathFromArgv(
      ['folio.exe', 'my.folio-theme'],
      repoDocsDir,
      { isPackaged: true, isThemePackagePath }
    );
    assert.equal(extractedTheme, themePath);

    const rejectedUnc = extractPathFromArgv(
      ['folio.exe', '/\\evil\\share\\doc.md'],
      repoDocsDir,
      { isPackaged: true, isThemePackagePath }
    );
    assert.equal(rejectedUnc, null);

    // file:create-in-folder validation
    assert.equal(validateCreateFileInFolder(repoDocsDir, '../escape.md').ok, false);
    assert.equal(validateCreateFileInFolder(repoDocsDir, 'D:escape.md').ok, false);
    assert.equal(validateCreateFileInFolder(repoDocsDir, 'bad\0name').ok, false);
    const upperMd = validateCreateFileInFolder(repoDocsDir, 'README.MD');
    assert.equal(upperMd.ok, true);
    assert.equal(upperMd.cleanName, 'README.MD');
    const plainMd = validateCreateFileInFolder(repoDocsDir, 'notes');
    assert.equal(plainMd.ok, true);
    assert.equal(plainMd.cleanName, 'notes.md');

    // Folder watcher ignore filter
    const ignoredDirs = new Set(['node_modules', '.git']);
    assert.equal(shouldIgnoreFolderWatchEvent('.git/index.lock', ignoredDirs), true);
    assert.equal(shouldIgnoreFolderWatchEvent('sub/node_modules/pkg/a.md', ignoredDirs), true);
    assert.equal(shouldIgnoreFolderWatchEvent('.doc.md.folio-tmp-1234', ignoredDirs), true);
    assert.equal(shouldIgnoreFolderWatchEvent('docs/guide.md', ignoredDirs), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fileCodec: atomicWriteFile retries transient Windows locks and preserves symlinks', async () => {
  const dir = createTempDir('codec-');
  try {
    const filePath = path.join(dir, 'doc.md');
    fs.writeFileSync(filePath, 'initial', 'utf8');

    const origRename = fs.promises.rename.bind(fs.promises);
    let attempts = 0;
    const renameMock = mock.method(fs.promises, 'rename', async (...args) => {
      attempts += 1;
      if (attempts <= 2) {
        throw Object.assign(new Error('Busy'), { code: attempts === 1 ? 'EBUSY' : 'EPERM' });
      }
      return origRename(...args);
    });
    try {
      await atomicWriteFile(filePath, 'updated content', { maxRetries: 4, retryDelayMs: 5 });
    } finally {
      renameMock.mock.restore();
    }

    assert.equal(attempts, 3);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'updated content');
    assert.deepEqual(fs.readdirSync(dir), ['doc.md']);

    // Verify symlink preservation where OS permits creating file symlinks
    const realTarget = path.join(dir, 'real-target.md');
    const symLinkPath = path.join(dir, 'linked.md');
    fs.writeFileSync(realTarget, 'before', 'utf8');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(realTarget, symLinkPath);
      symlinkCreated = true;
    } catch (err) {
      if (!(process.platform === 'win32' && err && err.code === 'EPERM')) {
        throw err;
      }
    }
    if (symlinkCreated) {
      await atomicWriteFile(symLinkPath, 'after via symlink');
      assert.equal(fs.lstatSync(symLinkPath).isSymbolicLink(), true, 'Symlink must remain a symlink after save');
      assert.equal(fs.readFileSync(realTarget, 'utf8'), 'after via symlink');
    }

    const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('标题\r\n内容', 'utf16le')]);
    const decoded = decodeFileBuffer(utf16Buf);
    assert.equal(decoded.encoding, 'utf-16le');
    assert.equal(decoded.hasBom, true);
    assert.equal(decoded.lineEnding, '\r\n');
    const utf8NoBom = encodeUtf8Buffer(decoded.content, decoded.lineEnding, false);
    assert.equal(utf8NoBom[0] === 0xef && utf8NoBom[1] === 0xbb && utf8NoBom[2] === 0xbf, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('exportAssets: inlines unquoted/quoted Vite parenthesized font URLs, apostrophe images, and enforces path authorization', async () => {
  const dir = createTempDir('export-assets-');
  try {
    const allowedDir = path.join(dir, "O'Reilly");
    const forbiddenDir = path.join(dir, 'private');
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(forbiddenDir, { recursive: true });

    const imgPath = path.join(allowedDir, "author's chart.png");
    const secretImgPath = path.join(forbiddenDir, 'secret.png');
    const pngBytes = fs.readFileSync(path.join(REPO_ROOT, 'build', 'icon.png'));
    fs.writeFileSync(imgPath, pngBytes);
    fs.writeFileSync(secretImgPath, pngBytes);

    const folioUrl = `folio-file://local?path=${encodeURIComponent(imgPath)}`;
    const secretUrl = `folio-file://local?path=${encodeURIComponent(secretImgPath)}`;
    const uncUrl = `folio-file://local?path=${encodeURIComponent('\\\\attacker\\share\\a.png')}`;
    const rawHtml =
      `<img id="ok" src="${folioUrl}">` +
      `<img id="secret" src="${secretUrl}">` +
      `<img id="unc" src="${uncUrl}">` +
      `<img id="unc2" src="file://attacker/share/a.png">`;

    const authorizer = createMediaAuthorizer();
    authorizer.authorizeRoot(allowedDir);

    const inlined = await inlineLocalImagesInHtml(rawHtml, {
      isPathAllowed: (p) => authorizer.isAuthorizedPath(p),
    });
    assert.ok(inlined.includes(`id="ok" src="data:image/png;base64,${pngBytes.toString('base64')}"`), 'Must inline authorized apostrophe image');
    assert.ok(inlined.includes(`id="secret" src="${secretUrl}"`), 'Unauthorized local image must NOT be inlined');
    assert.ok(inlined.includes(uncUrl), 'UNC folio-file URL must not be read or inlined');
    assert.ok(inlined.includes('file://attacker/share/a.png'), 'UNC file:// URL must not be read or inlined');

    // Exact unquoted Vite production format with balanced parentheses in Program Files (x86)
    const fontHtml =
      '<style>' +
      '@font-face{font-family:KaTeX_Main;src:url(file:///C:/Program%20Files%20(x86)/Folio/resources/app.asar/dist/assets/KaTeX_Main-Regular.woff2)format("woff2"),url(file:///C:/Program%20Files%20(x86)/Folio/resources/app.asar/dist/assets/KaTeX_Main-Regular.woff)format("woff")}' +
      '@font-face{font-family:KaTeX_Size3;src:url(data:font/woff2;base64,AAAA) format("woff2"),url(http://127.0.0.1:9999/assets/KaTeX_Size3-Regular.woff) format("woff")}' +
      '</style>';
    const withFonts = await inlineExportFontsInHtml(fontHtml, { repoRoot: REPO_ROOT });
    const katexMainBlock = withFonts.match(/@font-face\{font-family:KaTeX_Main;[^}]*\}/)?.[0] || '';
    assert.ok(katexMainBlock.includes('data:font/woff2;base64,'), `Unquoted Vite parenthesized URL must inline KaTeX_Main, got: ${katexMainBlock}`);
    assert.ok(!withFonts.includes('Program%20Files%20(x86)'), 'Original unquoted file:// path must be fully replaced');
    assert.ok(!withFonts.includes('http://127.0.0.1:9999'), 'Trailing fallback URLs after unquoted data: URI must be stripped');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('exportSecurity: blocks all UNC file:// variants and strips multiple on* handlers without corrupting quoted text', () => {
  assert.equal(isAllowedExportUrl('file:///C:/tmp/doc.html'), true);
  assert.equal(isAllowedExportUrl('file://localhost/C:/tmp/doc.html'), true);
  assert.equal(isAllowedExportUrl('file://evil.example/share/a.png'), false);
  assert.equal(isAllowedExportUrl('file:////evil/share/a.png'), false);
  assert.equal(isAllowedExportUrl('file://\\\\evil\\share\\a.png'), false);
  assert.equal(isAllowedExportUrl('file:///%5C%5Cevil%5Cshare%5Ca.png'), false);
  assert.equal(isAllowedExportUrl('file://127.0.0.1/c$/a.png'), false);
  assert.equal(isAllowedExportUrl('https://evil.example/beacon.png'), false);

  const raw =
    '<!DOCTYPE html><html><head><style>.a { content: "onClick=keep"; }</style></head>' +
    '<body><img src="x" onload="a()" onerror="b()" onclick=c() />' +
    '<a title="click onClick=foo bar" href="#top" onmouseover="bad()">Link</a></body></html>';
  const hardened = hardenExportHtmlForWindow(raw);
  assert.ok(!/\bonload\s*=/i.test(hardened), 'Must strip first handler');
  assert.ok(!/\bonerror\s*=/i.test(hardened), 'Must strip second handler');
  assert.ok(!/\bonclick\s*=c\(\)/i.test(hardened), 'Must strip unquoted handler');
  assert.ok(!/\bonmouseover\s*=/i.test(hardened), 'Must strip handler after quoted attribute');
  assert.ok(hardened.includes('title="click onClick=foo bar"'), 'Must preserve benign onClick= inside quoted attribute value');
  assert.ok(hardened.includes('content: "onClick=keep"'), 'Must preserve <style> block verbatim');
});

test('updates: defaults to ZouDongj/folio-md, restricts GitHub download repos, handles prerelease semver, 416, and misaligned 206', async () => {
  assert.equal(DEFAULT_FOLIO_REPOSITORY, 'ZouDongj/folio-md');
  assert.equal(
    isAllowedDownloadUrl('https://github.com/ZouDongj/folio-md/releases/download/v1.5.0/Folio-Setup-1.5.0.exe'),
    true
  );
  assert.equal(
    isAllowedDownloadUrl('https://github.com/attacker/evil/releases/download/v1.5.0/Folio-Setup-1.5.0.exe'),
    false
  );
  assert.equal(
    isAllowedDownloadUrl('https://github.com/amber616314-byte/folio-md/releases/download/v1.5.0/Folio-Setup-1.5.0.exe'),
    false
  );
  assert.equal(
    isAllowedDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123'),
    true
  );

  assert.ok(compareVersions('1.4.1', '1.4.1-rc.1') > 0, 'Stable release must outrank prerelease');
  assert.ok(compareVersions('1.4.1-rc.2', '1.4.1-rc.1') > 0);

  const releaseCheck = await checkForUpdate(
    async () => ({
      ok: true,
      json: async () => ({
        tag_name: 'v1.4.1',
        assets: [
          {
            name: 'Folio-Setup-1.4.1.exe',
            state: 'uploaded',
            size: 1024,
            browser_download_url: 'https://github.com/ZouDongj/folio-md/releases/download/v1.4.1/Folio-Setup-1.4.1.exe',
          },
        ],
      }),
    }),
    '1.4.1-rc.1',
    { platform: 'win32', arch: 'x64', execPath: '', env: {}, existsSync: () => false }
  );
  assert.equal(releaseCheck?.version, '1.4.1');

  const dir = createTempDir('updates-');
  try {
    const payload = Buffer.from('MZ-FOLIO-UPDATE-RECOVERY-PAYLOAD-1234567890');
    const digest = `sha256:${crypto.createHash('sha256').update(payload).digest('hex')}`;
    const meta = {
      version: '1.5.0',
      assetName: 'Folio-Setup-1.5.0.exe',
      downloadUrl: 'https://github.com/ZouDongj/folio-md/releases/download/v1.5.0/Folio-Setup-1.5.0.exe',
      assetSize: payload.length,
      assetDigest: digest,
    };

    // Case A: HTTP 416 Range Not Satisfiable resets buffer and restarts cleanly from byte 0
    let calls416 = 0;
    const res416 = await downloadUpdateAsset(
      async (_url, opts = {}) => {
        calls416 += 1;
        if (calls416 === 1) {
          let sent = false;
          return {
            ok: true,
            status: 200,
            url: '',
            headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(payload.length) : null) },
            body: {
              getReader: () => ({
                read: async () => {
                  if (!sent) {
                    sent = true;
                    return { done: false, value: payload.subarray(0, 10) };
                  }
                  throw new Error('drop');
                },
              }),
            },
          };
        }
        if (calls416 === 2) {
          assert.equal(opts.headers?.Range, 'bytes=10-');
          return { ok: false, status: 416, headers: { get: () => null } };
        }
        assert.equal(opts.headers?.Range, undefined, 'After HTTP 416, retry must restart from byte 0 without Range');
        return {
          ok: true,
          status: 200,
          url: '',
          headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(payload.length) : null) },
          arrayBuffer: async () => payload,
        };
      },
      meta,
      { tempDir: dir, maxRetries: 3 }
    );
    assert.equal(res416.ok, true, res416.error);
    assert.deepEqual(fs.readFileSync(res416.installerPath), payload);

    // Case B: HTTP 206 with missing Content-Range must NOT corrupt byte 0 — must reset & retry cleanly from 0
    let calls206 = 0;
    const res206 = await downloadUpdateAsset(
      async (_url, opts = {}) => {
        calls206 += 1;
        if (calls206 === 1) {
          let sent = false;
          return {
            ok: true,
            status: 200,
            url: '',
            headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(payload.length) : null) },
            body: {
              getReader: () => ({
                read: async () => {
                  if (!sent) {
                    sent = true;
                    return { done: false, value: payload.subarray(0, 10) };
                  }
                  throw new Error('drop');
                },
              }),
            },
          };
        }
        if (calls206 === 2) {
          assert.equal(opts.headers?.Range, 'bytes=10-');
          return {
            ok: true,
            status: 206,
            url: '',
            headers: { get: () => null }, // missing Content-Range!
            arrayBuffer: async () => payload.subarray(10),
          };
        }
        assert.equal(opts.headers?.Range, undefined, 'After misaligned 206, retry must restart from byte 0');
        return {
          ok: true,
          status: 200,
          url: '',
          headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(payload.length) : null) },
          arrayBuffer: async () => payload,
        };
      },
      meta,
      { tempDir: dir, maxRetries: 3 }
    );
    assert.equal(res206.ok, true, res206.error);
    assert.equal(calls206, 3);
    assert.deepEqual(fs.readFileSync(res206.installerPath), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('themeStore: rejects forged-uncompSize ZIP bombs, accepts .folio-theme in ZIP, validates ambient assets & rolls back failed reinstall', () => {
  const dir = createTempDir('theme-sec-');
  const themesRoot = path.join(dir, 'themes');
  fs.mkdirSync(themesRoot, { recursive: true });
  try {
    // 1. Forged Central Directory uncompSize = 1 on 3 x 10MB deflated files (30MB > 25MB cap)
    const tenMbZeros = Buffer.alloc(10 * 1024 * 1024, 0x41);
    const bombManifest = JSON.stringify({
      id: 'zip-bomb',
      name: 'Zip Bomb',
      mode: 'light',
      colors: { bgCanvas: '#ffffff', textPrimary: '#111111', accent: '#c96442' },
    });
    const bombZip = buildCustomZip([
      { name: 'theme.json', data: bombManifest },
      { name: 'a.txt', data: tenMbZeros, forgedUncompSize: 1 },
      { name: 'b.txt', data: tenMbZeros, forgedUncompSize: 1 },
      { name: 'c.txt', data: tenMbZeros, forgedUncompSize: 1 },
    ]);
    const bombPath = path.join(dir, 'bomb.folio-theme.zip');
    fs.writeFileSync(bombPath, bombZip);
    const bombRes = installThemeFromFile(bombPath, themesRoot);
    assert.equal(bombRes.ok, false, 'Forged-header ZIP bomb exceeding 25 MB must be rejected');
    assert.match(bombRes.error, /25 MB/i);

    // 2. .folio-theme manifest inside ZIP succeeds
    const validManifestV1 = JSON.stringify({
      id: 'folio-ext-theme',
      name: 'Folio Ext Theme V1',
      mode: 'light',
      colors: { bgCanvas: '#faf9f5', textPrimary: '#222222', accent: '#c96442' },
    });
    const extZipPathV1 = path.join(dir, 'ext-v1.folio-theme.zip');
    fs.writeFileSync(extZipPathV1, buildCustomZip([{ name: 'my.folio-theme', data: validManifestV1 }]));
    const extRes = installThemeFromFile(extZipPathV1, themesRoot);
    assert.equal(extRes.ok, true, extRes.error);

    // 3. Reinstall failure restores previous installed theme from backup
    const validManifestV2 = JSON.stringify({
      id: 'folio-ext-theme',
      name: 'Folio Ext Theme V2',
      mode: 'dark',
      colors: { bgCanvas: '#1c1c1b', textPrimary: '#f2f0e8', accent: '#d97757' },
    });
    const extZipPathV2 = path.join(dir, 'ext-v2.folio-theme.zip');
    fs.writeFileSync(extZipPathV2, buildCustomZip([{ name: 'theme.json', data: validManifestV2 }]));
    const origRenameSync = fs.renameSync.bind(fs);
    let renameCall = 0;
    const renameMock = mock.method(fs, 'renameSync', (src, dst) => {
      renameCall += 1;
      if (renameCall === 2) {
        throw Object.assign(new Error('Simulated staging swap failure'), { code: 'EBUSY' });
      }
      return origRenameSync(src, dst);
    });
    let rollbackRes;
    try {
      rollbackRes = installThemeFromFile(extZipPathV2, themesRoot);
    } finally {
      renameMock.mock.restore();
    }
    assert.equal(rollbackRes.ok, false);
    const restoredManifest = JSON.parse(
      fs.readFileSync(path.join(themesRoot, 'folio-ext-theme', 'theme.json'), 'utf8')
    );
    assert.equal(restoredManifest.name, 'Folio Ext Theme V1', 'Previous theme must be rolled back intact on reinstall failure');

    // 4. Ambient particle theme (leaves) with missing relative asset fails validation
    const missingBackdropJson = path.join(dir, 'missing-backdrop.folio-theme');
    fs.writeFileSync(
      missingBackdropJson,
      JSON.stringify({
        id: 'missing-backdrop',
        name: 'Missing Backdrop',
        mode: 'light',
        colors: { bgCanvas: '#faf9f5', textPrimary: '#222222', accent: '#c96442' },
        background: { type: 'leaves', asset: 'assets/branch.jpg' },
      })
    );
    const missingRes = installThemeFromFile(missingBackdropJson, themesRoot);
    assert.equal(missingRes.ok, false, 'Ambient theme referencing missing relative backdrop asset must fail');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pinStore: clamps dimensions against target secondary display rather than primary', () => {
  const primary = { workArea: { x: 0, y: 0, width: 2560, height: 1440 } };
  const secondary = { workArea: { x: 2560, y: 0, width: 1280, height: 680 } };
  const clamped = clampPinBounds(
    { x: 2700, y: 40, width: 420, height: 820, expandedHeight: 820, collapsed: false },
    [primary, secondary],
    primary
  );
  assert.ok(clamped.expandedHeight <= 680 - 48, `Expected height clamped to secondary display, got ${clamped.expandedHeight}`);
  assert.equal(clampPinOpacity(0.1), 0.45);
  assert.equal(clampPinOpacity(1.5), 1);
});

test('folderSearch: highlights exact token on tab-indented lines', async () => {
  const dir = createTempDir('fts-tab-');
  try {
    fs.writeFileSync(path.join(dir, 'tabs.md'), '\t\tconst target = 1;\n', 'utf8');
    const res = await searchFolderContent(dir, 'target', {
      mdExtensions: new Set(['.md']),
    });
    assert.equal(res.ok, true);
    assert.equal(res.files.length, 1);
    const m = res.files[0].matches[0];
    assert.equal(m.snippet.slice(m.matchStart, m.matchStart + m.matchLength), 'target');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('imageStore: rejects unsupported clipboard binary formats instead of saving as .png', () => {
  const dir = createTempDir('img-store-');
  try {
    const docPath = path.join(dir, 'note.md');
    fs.writeFileSync(docPath, '# Note\n', 'utf8');
    const fakeTiff = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
    const rejected = saveImageAsset({
      documentPath: docPath,
      bytes: fakeTiff,
      mimeType: 'image/tiff',
      fileName: 'clipboard.tiff',
    });
    assert.equal(rejected.ok, false, 'Unsupported clipboard image format must fail cleanly');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
