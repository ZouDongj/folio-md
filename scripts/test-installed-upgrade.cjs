'use strict';

// Deliberately restricted to disposable GitHub-hosted Windows runners.
// Never install or upgrade over a developer's everyday Folio profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const source = process.argv[2];
const target = '1.4.0';
const hashes = {
  '1.3.5': 'a501e8f01611452a42030ba89b5fca7fb29e9315dee0e2fb8c42e870b1aeeac1',
  '1.3.7': '0679ad0b9ec6619df0011970e8dfcfb1fe2381b071b5af5fed591cb68284542a',
  '1.4.0': '76ca815c1d64ca95b12e711a35355a64086ee52a4932a103c1ab7d9ea759fcd2',
};
assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.GITHUB_REPOSITORY, 'amber616314-byte/folio-md');
assert.ok(process.env.RUNNER_TEMP);
assert.ok(['1.3.5', '1.3.7'].includes(source), 'Unsupported source release');

const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'folio-upgrade-'));
const installDir = path.join(root, 'install');
const exe = path.join(installDir, 'Folio.exe');
const fixture = path.join(root, 'fixture.md');
const text = '# Folio upgrade smoke fixture\n\nA local document must survive unchanged.\n';
const settingsKey = 'folio-md-settings-v2';
const expected = { theme: 'sepia', fontSize: 20, language: 'zh-CN', contentWidth: 'wide' };
const digest = filename => crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
fs.writeFileSync(fixture, text);
const fixtureHash = digest(fixture);

function command(file, args, options = {}) {
  return execFileSync(file, args, {
    encoding: 'utf8', timeout: 180000, windowsHide: true, ...options,
  });
}

function running() {
  return command('tasklist.exe', ['/FI', 'IMAGENAME eq Folio.exe', '/FO', 'CSV', '/NH'])
    .toLowerCase().includes('"folio.exe"');
}

async function until(fn, label, ms = 60000) {
  const end = Date.now() + ms;
  let lastError;
  do {
    try {
      const result = await fn();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(500);
  } while (Date.now() < end);
  throw new Error('Timed out: ' + label + (lastError ? ' (' + lastError.message + ')' : ''));
}

function stopFolio() {
  if (running()) command('taskkill.exe', ['/IM', 'Folio.exe', '/T', '/F']);
}

function download(version) {
  const name = 'Folio-Setup-' + version + '.exe';
  command('gh', ['release', 'download', 'v' + version, '--repo', process.env.GITHUB_REPOSITORY,
    '--pattern', name, '--dir', root], { stdio: 'inherit', timeout: 240000 });
  const file = path.join(root, name);
  assert.equal(digest(file), hashes[version], 'Installer SHA-256 mismatch: ' + version);
  console.log('Verified installer SHA-256: ' + version);
  return file;
}

function install(file, args) {
  // NSIS requires the initial /D= argument to be last and unquoted.
  command(file, args, { stdio: 'ignore', windowsVerbatimArguments: true, timeout: 240000 });
}

function checkVersion(version) {
  assert.ok(fs.existsSync(exe), 'Folio.exe missing from original custom install path');
  const ps = '(Get-Item -LiteralPath $env:FOLIO_SMOKE_EXE).VersionInfo.ProductVersion';
  const actual = command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    env: { ...process.env, FOLIO_SMOKE_EXE: exe },
  }).trim();
  assert.ok(actual === version || actual.startsWith(version + '.'), 'Unexpected product version: ' + actual);
  console.log('Installed version ' + actual + ' at ' + installDir);
}

function association(ext) {
  try {
    const result = command('reg.exe', ['query',
      'HKCU\\Software\\Folio\\Capabilities\\FileAssociations', '/v', ext],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    return result.match(/REG_SZ\s+([^\r\n]+)/)?.[1].trim() || null;
  } catch (err) {
    if (err.status === 1) return null;
    throw err;
  }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function evaluate(port, expression) {
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list',
    { signal: AbortSignal.timeout(3000) })).json();
  const page = targets.find(t => t.type === 'page' && t.url.startsWith('file:') &&
    t.url.includes('/dist/index.html'));
  if (!page) throw new Error('Folio renderer not available yet');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    const timer = setTimeout(() => done(new Error('CDP request timed out')), 10000);
    function done(error, value) {
      clearTimeout(timer);
      ws.close();
      error ? reject(error) : resolve(value);
    }
    ws.addEventListener('open', () => ws.send(JSON.stringify({
      id: 1, method: 'Runtime.evaluate',
      params: { expression, returnByValue: true, awaitPromise: true },
    })));
    ws.addEventListener('error', () => done(new Error('CDP WebSocket error')));
    ws.addEventListener('message', event => {
      const reply = JSON.parse(event.data);
      if (reply.id !== 1) return;
      if (reply.error || reply.result?.exceptionDetails) {
        done(new Error(JSON.stringify(reply.error || reply.result.exceptionDetails)));
      } else done(null, reply.result.result.value);
    });
  });
}

async function launch() {
  assert.ok(!running(), 'Another Folio process is running');
  const port = await freePort();
  const child = spawn(exe, ['--remote-debugging-port=' + port,
    '--remote-debugging-address=127.0.0.1', fixture], { stdio: 'ignore', windowsHide: false });
  child.on('error', error => console.error('Failed to launch Folio:', error.message));
  await until(() => evaluate(port,
    'document.body.innerText.includes("Folio upgrade smoke fixture")'),
    'Folio opens unchanged local Markdown');
  return port;
}

async function close(port) {
  await evaluate(port, 'setTimeout(() => window.close(), 100); true');
  await until(() => !running(), 'normal application close');
}

async function main() {
  assert.ok(!running(), 'Run only on a clean Windows runner');
  const oldSetup = download(source);
  const newSetup = download(target);

  install(oldSetup, ['/S', '/D=' + installDir]);
  checkVersion(source);
  // A silent fresh installer can also start the program.
  if (running()) {
    stopFolio();
    await until(() => !running(), 'initial installer process exit');
  }
  const oldAssociations = { md: association('.md'), txt: association('.txt') };
  assert.equal(oldAssociations.md, 'Folio.Markdown', 'Old installer did not register Markdown');
  console.log('Original association choices:', oldAssociations);

  let port = await launch();
  const key = JSON.stringify(settingsKey);
  const patch = JSON.stringify(expected);
  await evaluate(port,
    'localStorage.setItem(' + key + ', JSON.stringify(Object.assign({}, JSON.parse(localStorage.getItem(' +
    key + ') || "{}"), ' + patch + '))); true');
  await close(port);
  port = await launch();
  await until(() => evaluate(port, 'document.documentElement.dataset.theme === "sepia"'),
    'old version loads seeded theme');
  await close(port);

  // Use the exact silent updater flags from the application.
  install(newSetup, ['--updated', '--force-run', '/S']);
  checkVersion(target);
  await until(() => running(), 'installer relaunches upgraded Folio');
  assert.deepEqual({ md: association('.md'), txt: association('.txt') }, oldAssociations,
    'Existing file association choices changed');
  stopFolio();
  await until(() => !running(), 'upgraded application stopped');

  port = await launch();
  const actual = await evaluate(port, 'JSON.parse(localStorage.getItem(' + key + '))');
  for (const [k, value] of Object.entries(expected)) {
    assert.equal(actual?.[k], value, 'Migrated preference changed: ' + k);
  }
  await until(() => evaluate(port, 'document.documentElement.dataset.theme === "sepia"'),
    'upgraded renderer applies the saved theme');
  assert.equal(digest(fixture), fixtureHash, 'Local Markdown file changed during upgrade');
  await close(port);
  console.log('PASS: ' + source + ' -> ' + target +
    ' custom path, installer relaunch, saved preferences, file associations, and document integrity');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  try { stopFolio(); } catch (error) { console.error('Cleanup:', error.message); }
});
