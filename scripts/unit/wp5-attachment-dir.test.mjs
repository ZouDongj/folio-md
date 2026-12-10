import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  validateAttachmentDir,
  loadAttachmentDirSync,
  saveAttachmentDirSync,
  clearAttachmentDirSync,
} = require('../../electron/attachmentConfig.cjs');
const { saveImageAsset, computeMarkdownImagePath } = require('../../electron/imageStore.cjs');
const { createMediaAuthorizer } = require('../../electron/mainSecurity.cjs');
const { inlineLocalImagesInHtml } = require('../../electron/exportAssets.cjs');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X2kAAAAASUVORK5CYII=',
  'base64'
);

test('wp5 attachmentConfig: validates boundaries and atomically persists/reloads/clears config', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-wp5-cfg-'));
  try {
    const auth = createMediaAuthorizer();
    const opts = { isBroadSystemDir: auth.isBroadSystemDir };
    const validDir = path.join(tmpRoot, 'Attachments 图库');
    fs.mkdirSync(validDir, { recursive: true });
    const regularFile = path.join(tmpRoot, 'not-a-dir.txt');
    fs.writeFileSync(regularFile, 'hi', 'utf8');
    const configPath = path.join(tmpRoot, 'profile', 'folio-attachments.json');

    // Reject empty, NUL byte, relative, UNC, broad system dirs (including homeParent), and regular files
    assert.equal(validateAttachmentDir('', opts).ok, false);
    assert.equal(validateAttachmentDir(`${validDir}\0evil`, opts).reason, 'invalid-char');
    assert.equal(validateAttachmentDir('./relative/assets', opts).reason, 'not-absolute');
    assert.equal(validateAttachmentDir('\\\\evil-host\\share\\imgs', opts).reason, 'unc');
    assert.equal(validateAttachmentDir('//evil-host/share/imgs', opts).reason, 'unc');
    assert.equal(validateAttachmentDir(os.homedir(), opts).reason, 'broad-system-dir');
    assert.equal(validateAttachmentDir(path.dirname(os.homedir()), opts).reason, 'broad-system-dir');
    assert.equal(validateAttachmentDir(os.tmpdir(), opts).reason, 'broad-system-dir');
    assert.equal(validateAttachmentDir(path.parse(validDir).root, opts).reason, 'broad-system-dir');
    assert.equal(validateAttachmentDir(regularFile, opts).reason, 'not-directory');

    // Reject symlink escaping to broad system dir or UNC, dangling symlinks, and non-existent subdirs under UNC symlink
    assert.equal(
      validateAttachmentDir(validDir, {
        isBroadSystemDir: auth.isBroadSystemDir,
        realpathSync: () => os.homedir(),
      }).reason,
      'broad-system-dir'
    );
    assert.equal(
      validateAttachmentDir(validDir, {
        isBroadSystemDir: auth.isBroadSystemDir,
        realpathSync: () => '\\\\evil-host\\share\\escape',
      }).reason,
      'unc'
    );
    const danglingPath = path.join(tmpRoot, 'dangling-link');
    assert.equal(
      validateAttachmentDir(danglingPath, {
        isBroadSystemDir: auth.isBroadSystemDir,
        existsSync: () => false,
        lstatSync: () => ({ isSymbolicLink: () => true }),
      }).reason,
      'dangling-symlink'
    );
    const childUnderUncLink = path.join(validDir, 'nested', 'new-folder');
    assert.equal(
      validateAttachmentDir(childUnderUncLink, {
        isBroadSystemDir: auth.isBroadSystemDir,
        existsSync: (p) => path.resolve(p) === path.resolve(validDir),
        lstatSync: () => {
          const e = new Error('ENOENT');
          e.code = 'ENOENT';
          throw e;
        },
        statSync: () => ({ isDirectory: () => true }),
        realpathSync: () => '\\\\evil-host\\share\\linked',
      }).reason,
      'unc'
    );

    // isBroadSystemDir matches realpath-resolved tmpdir (macOS /private/var/... or Windows 8.3 short paths)
    const shortTmpAuth = createMediaAuthorizer({
      platform: 'win32',
      homedir: () => 'C:\\Users\\Alice',
      tmpdir: () => 'C:\\Users\\ALICE~1\\AppData\\Local\\Temp',
      realpathSync: (p) =>
        p.includes('ALICE~1') ? 'C:\\Users\\AliceLongName\\AppData\\Local\\Temp' : p,
    });
    assert.equal(
      shortTmpAuth.isBroadSystemDir('C:\\Users\\AliceLongName\\AppData\\Local\\Temp'),
      true
    );

    // Save -> Load -> Clear round-trip + invalid configPath guard + Windows EPERM rename-lock retry
    assert.equal(saveAttachmentDirSync('', validDir, opts).ok, false);
    let renameCalls = 0;
    const savedWithRetry = saveAttachmentDirSync(configPath, validDir, {
      ...opts,
      renameSync: (from, to) => {
        renameCalls += 1;
        if (renameCalls < 3) {
          const err = new Error('locked');
          err.code = 'EPERM';
          throw err;
        }
        fs.renameSync(from, to);
      },
    });
    assert.equal(savedWithRetry.ok, true);
    assert.equal(renameCalls, 3);
    assert.equal(savedWithRetry.dirPath, path.resolve(validDir));
    assert.equal(loadAttachmentDirSync(configPath, opts), path.resolve(validDir));

    // Tampered config pointing at homedir is rejected on load
    fs.writeFileSync(configPath, JSON.stringify({ version: 1, attachmentDir: os.homedir() }), 'utf8');
    assert.equal(loadAttachmentDirSync(configPath, opts), null);

    // Corrupted JSON falls back cleanly to null
    fs.writeFileSync(configPath, '{bad json', 'utf8');
    assert.equal(loadAttachmentDirSync(configPath, opts), null);

    // Clear removes file cleanly
    saveAttachmentDirSync(configPath, validDir, opts);
    assert.equal(clearAttachmentDirSync(configPath).ok, true);
    assert.equal(fs.existsSync(configPath), false);
    assert.equal(loadAttachmentDirSync(configPath, opts), null);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('wp5 mediaAuthorizer & exportAssets: setAttachmentRoot revokes prior dir immediately on change or clear', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-wp5-auth-'));
  try {
    const dirA = path.join(tmpRoot, 'attach-a');
    const dirB = path.join(tmpRoot, 'attach-b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    const imgA = path.join(dirA, 'a.png');
    const imgB = path.join(dirB, 'b.png');
    fs.writeFileSync(imgA, TINY_PNG);
    fs.writeFileSync(imgB, TINY_PNG);

    const auth = createMediaAuthorizer();
    assert.equal(auth.isAuthorizedPath(imgA), false);

    // Authorize dirA -> imgA allowed & inlined by exportAssets
    auth.setAttachmentRoot(dirA);
    assert.equal(auth.isAuthorizedPath(imgA), true);
    assert.equal(auth.isAuthorizedPath(imgB), false);

    const htmlA = `<img src="folio-file://local?path=${encodeURIComponent(imgA)}">`;
    const inlinedA = await inlineLocalImagesInHtml(htmlA, { isPathAllowed: auth.isAuthorizedPath });
    assert.ok(inlinedA.includes('data:image/png;base64,'), 'Authorized attachment image must inline in HTML export');

    // Switch to dirB -> dirA is IMMEDIATELY revoked!
    auth.setAttachmentRoot(dirB);
    assert.equal(auth.isAuthorizedPath(imgA), false, 'Prior attachment dir must be revoked on switch');
    assert.equal(auth.isAuthorizedPath(imgB), true);

    const blockedAfterSwitch = await inlineLocalImagesInHtml(htmlA, { isPathAllowed: auth.isAuthorizedPath });
    assert.equal(blockedAfterSwitch.includes('data:image/png;base64,'), false, 'Revoked attachment image must not inline');

    // Clear -> dirB is IMMEDIATELY revoked!
    auth.setAttachmentRoot(null);
    assert.equal(auth.isAuthorizedPath(imgB), false, 'Attachment dir must be revoked on clear');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('wp5 imageStore: flat custom attachment dir supports unsaved drafts, smart relative/absolute paths, and reuse', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-wp5-img-'));
  try {
    const customDir = path.join(tmpRoot, 'My Assets (图库)');
    const notesDir = path.join(tmpRoot, 'notes', 'nested');
    fs.mkdirSync(notesDir, { recursive: true });
    const docPath = path.join(notesDir, 'guide.md');
    fs.writeFileSync(docPath, '# Guide\n', 'utf8');
    const fixedDate = new Date(2026, 11, 10, 9, 35, 16);

    // 1. Default mode (no customAssetDir) still requires saved document
    const defaultUnsaved = saveImageAsset({
      bytes: TINY_PNG,
      mimeType: 'image/png',
      now: fixedDate,
    });
    assert.equal(defaultUnsaved.ok, false);
    assert.equal(defaultUnsaved.needsSave, true);

    // 2. Unsaved draft WITH customAssetDir saves flat without needsSave and returns POSIX absolute path
    const draftSaved = saveImageAsset({
      customAssetDir: customDir,
      bytes: TINY_PNG,
      mimeType: 'image/png',
      fileName: 'image.png',
      now: fixedDate,
    });
    assert.equal(draftSaved.ok, true);
    assert.equal(draftSaved.fileName, 'image-20261210-093516.png');
    assert.equal(path.dirname(draftSaved.absolutePath), path.resolve(customDir));
    assert.equal(draftSaved.relativePath, path.resolve(draftSaved.absolutePath).replace(/\\/g, '/'));
    assert.ok(fs.existsSync(draftSaved.absolutePath));

    // 3. Saved document on same drive saves flat into customDir and returns POSIX relative path
    const docSaved = saveImageAsset({
      documentPath: docPath,
      customAssetDir: customDir,
      bytes: TINY_PNG,
      mimeType: 'image/png',
      fileName: 'screenshot.png',
      now: fixedDate,
    });
    assert.equal(docSaved.ok, true);
    assert.equal(docSaved.fileName, 'image-20261210-093516-1.png');
    assert.equal(docSaved.relativePath, '../../My Assets (图库)/image-20261210-093516-1.png');
    assert.ok(fs.existsSync(docSaved.absolutePath));

    // 4. Dragging/picking an existing file already inside customDir reuses it directly
    const reused = saveImageAsset({
      documentPath: docPath,
      customAssetDir: customDir,
      sourcePath: docSaved.absolutePath,
    });
    assert.equal(reused.ok, true);
    assert.equal(reused.reused, true);
    assert.equal(reused.relativePath, '../../My Assets (图库)/image-20261210-093516-1.png');

    // 5. Reject UNC / relative customAssetDir
    assert.equal(
      saveImageAsset({ customAssetDir: '\\\\server\\share', bytes: TINY_PNG, mimeType: 'image/png' }).ok,
      false
    );
    assert.equal(
      saveImageAsset({ customAssetDir: 'relative/dir', bytes: TINY_PNG, mimeType: 'image/png' }).ok,
      false
    );

    // 6. computeMarkdownImagePath returns relative for same-dir/child/sibling and absolute for unsaved/cross-drive
    const sameDirFile = path.join(notesDir, 'pic.png');
    assert.equal(computeMarkdownImagePath(sameDirFile, docPath), './pic.png');
    assert.equal(computeMarkdownImagePath(sameDirFile, null), path.resolve(sameDirFile).replace(/\\/g, '/'));
    if (process.platform === 'win32') {
      assert.equal(
        computeMarkdownImagePath('D:\\Attachments\\shot.png', 'C:\\Notes\\doc.md'),
        'D:/Attachments/shot.png'
      );
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
