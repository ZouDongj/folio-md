const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mock } = require('node:test');

module.exports = async function testFileIntegrity({ atomicWriteFile, tmpDir }) {
  const folder = await fs.promises.mkdtemp(path.join(tmpDir, 'save-integrity-'));
  const target = path.join(folder, 'document.md');
  await fs.promises.writeFile(target, 'original');

  const open = fs.promises.open.bind(fs.promises);
  const syncError = Object.assign(new Error('Disk flush failed'), { code: 'EIO' });
  const openMock = mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args);
    handle.sync = async () => { throw syncError; };
    return handle;
  });
  try {
    await assert.rejects(atomicWriteFile(target, 'edited'), syncError);
  } finally {
    openMock.mock.restore();
  }

  assert.equal(await fs.promises.readFile(target, 'utf8'), 'original');
  assert.deepEqual(await fs.promises.readdir(folder), ['document.md']);
};
