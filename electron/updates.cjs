'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_FOLIO_REPOSITORY = 'ZouDongj/folio-md';
const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SEMVER_PARTS = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const UPDATE_CHECK_TIMEOUT_MS = 10000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 45000;
const DOWNLOAD_MAX_RETRIES = 3;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const ALLOWED_CDN_DOWNLOAD_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

/**
 * Compares two SemVer strings numerically, ensuring a stable release (e.g. 1.4.1)
 * always ranks strictly newer than its prerelease (e.g. 1.4.1-rc.1).
 */
function compareVersions(a, b) {
  const ma = String(a || '').replace(/^v/, '').match(SEMVER_PARTS);
  const mb = String(b || '').replace(/^v/, '').match(SEMVER_PARTS);
  if (!ma || !mb) {
    return String(a || '').localeCompare(String(b || ''), 'en', { numeric: true });
  }
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff;
  }
  const preA = ma[4] || '';
  const preB = mb[4] || '';
  if (!preA && !preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;
  return preA.localeCompare(preB, 'en', { numeric: true });
}

function resolvePlatformAssetName(version, platform, arch) {
  return platform === 'darwin'
    ? `Folio-${version}-${arch}.dmg`
    : `Folio-Setup-${version}.exe`;
}

function extractReleaseTagFromUrl(rawUrl, repository = DEFAULT_FOLIO_REPOSITORY) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  try {
    const parsed = new URL(rawUrl, 'https://github.com');
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
      return null;
    }
    const prefix = `/${repository}/releases/tag/`;
    if (!parsed.pathname.toLowerCase().startsWith(prefix.toLowerCase())) {
      return null;
    }
    const rawTag = decodeURIComponent(parsed.pathname.slice(prefix.length).split('/')[0] || '');
    return rawTag || null;
  } catch {
    return null;
  }
}

function isAllowedDownloadUrl(rawUrl, repository = DEFAULT_FOLIO_REPOSITORY) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_CDN_DOWNLOAD_HOSTS.has(host)) {
      return true;
    }
    if (host === 'github.com') {
      const expectedPrefix = `/${repository}/releases/download/`;
      return parsed.pathname.toLowerCase().startsWith(expectedPrefix.toLowerCase());
    }
    return false;
  } catch {
    return false;
  }
}

function isWindowsInstalledBuild({
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
  existsSync = fs.existsSync,
} = {}) {
  if (platform !== 'win32') return false;
  if (env && env.PORTABLE_EXECUTABLE_FILE) return false;
  if (typeof execPath !== 'string' || !execPath) return false;
  try {
    const uninstallerPath = path.join(path.dirname(execPath), 'Uninstall Folio.exe');
    return Boolean(existsSync(uninstallerPath));
  } catch {
    return false;
  }
}

async function checkForUpdateViaWebRedirect(
  fetchRelease,
  currentVersion,
  { platform, arch, execPath, env, existsSync, repository = DEFAULT_FOLIO_REPOSITORY }
) {
  try {
    const latestRes = await fetchRelease(
      `https://github.com/${repository}/releases/latest`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': `Folio/${currentVersion}`,
        },
        credentials: 'omit',
        redirect: 'follow',
        signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
      }
    );

    let tag = null;
    const locationOrUrl = latestRes?.headers?.get?.('location') || latestRes?.url || '';
    if (latestRes?.ok && typeof latestRes.json === 'function') {
      try {
        const payload = await latestRes.json();
        if (typeof payload?.tag_name === 'string' && payload.tag_name) {
          tag = payload.tag_name;
        }
      } catch {
        // fall back to Location / final URL parsing below
      }
    }
    if (!tag) {
      tag = extractReleaseTagFromUrl(locationOrUrl, repository);
    }
    if (!tag) {
      return latestRes?.ok ? null : undefined;
    }

    const version = tag.replace(/^v/, '');
    if (!STABLE_VERSION.test(version) || compareVersions(version, currentVersion) <= 0) {
      return null;
    }

    const assetName = resolvePlatformAssetName(version, platform, arch);
    const downloadUrl = `https://github.com/${repository}/releases/download/${tag}/${assetName}`;

    const headRes = await fetchRelease(downloadUrl, {
      method: 'HEAD',
      headers: { 'User-Agent': `Folio/${currentVersion}` },
      credentials: 'omit',
      redirect: 'follow',
      signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
    });
    if (headRes?.status === 404) {
      return null;
    }
    if (!headRes?.ok) {
      return undefined;
    }
    if (headRes.url && !isAllowedDownloadUrl(headRes.url, repository)) {
      return null;
    }

    const contentLengthHeader = headRes.headers?.get?.('content-length');
    const assetSize = contentLengthHeader ? Number(contentLengthHeader) : 0;
    if (
      contentLengthHeader !== null &&
      contentLengthHeader !== undefined &&
      (!Number.isFinite(assetSize) || assetSize <= 0)
    ) {
      return null;
    }

    return {
      version,
      releaseUrl: `https://github.com/${repository}/releases/tag/${tag}`,
      assetName,
      downloadUrl,
      ...(assetSize > 0 ? { assetSize } : {}),
      canInstallInApp: isWindowsInstalledBuild({ platform, execPath, env, existsSync }),
    };
  } catch {
    return undefined;
  }
}

async function checkForUpdate(
  fetchRelease,
  currentVersion,
  {
    platform = process.platform,
    arch = process.arch,
    execPath = process.execPath,
    env = process.env,
    existsSync = fs.existsSync,
    repository = DEFAULT_FOLIO_REPOSITORY,
  } = process
) {
  if (!['win32', 'darwin'].includes(platform)) return null;

  try {
    const response = await fetchRelease(
      `https://api.github.com/repos/${repository}/releases/latest`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Folio/${currentVersion}`,
        },
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
      }
    );
    if (!response.ok) {
      return checkForUpdateViaWebRedirect(fetchRelease, currentVersion, {
        platform,
        arch,
        execPath,
        env,
        existsSync,
        repository,
      });
    }

    const release = await response.json();
    if (typeof release?.tag_name !== 'string' || release.draft || release.prerelease) return null;

    const tag = release.tag_name;
    const version = tag.replace(/^v/, '');
    if (!STABLE_VERSION.test(version) || compareVersions(version, currentVersion) <= 0) {
      return null;
    }

    const assetName = resolvePlatformAssetName(version, platform, arch);
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const matchedAsset = assets.find(
      (asset) => asset?.name === assetName && asset.state === 'uploaded' && asset.size > 0
    );
    if (!matchedAsset) {
      return null;
    }

    const baseInfo = {
      version,
      releaseUrl: `https://github.com/${repository}/releases/tag/${tag}`,
    };

    if (isAllowedDownloadUrl(matchedAsset.browser_download_url, repository)) {
      return {
        ...baseInfo,
        assetName: matchedAsset.name,
        downloadUrl: matchedAsset.browser_download_url,
        assetSize: matchedAsset.size,
        assetDigest: typeof matchedAsset.digest === 'string' ? matchedAsset.digest : undefined,
        canInstallInApp: isWindowsInstalledBuild({ platform, execPath, env, existsSync }),
      };
    }

    return baseInfo;
  } catch {
    return checkForUpdateViaWebRedirect(fetchRelease, currentVersion, {
      platform,
      arch,
      execPath,
      env,
      existsSync,
      repository,
    });
  }
}

async function renameWithRetry(srcPath, destPath, maxRetries = 5, retryDelayMs = 60) {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(srcPath, destPath);
      return;
    } catch (err) {
      const code = err && typeof err.code === 'string' ? err.code : '';
      if (attempt < maxRetries && RETRYABLE_RENAME_CODES.has(code)) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

/**
 * Downloads a verified release installer into a dedicated temp directory with real-time progress,
 * per-chunk inactivity timeout (never cuts off slow-but-steady downloads), automatic HTTP Range resume,
 * byte-length verification, and optional SHA-256 digest check before atomic rename.
 */
async function downloadUpdateAsset(
  fetchFn,
  updateInfo,
  {
    tempDir,
    onProgress,
    idleTimeoutMs = DOWNLOAD_IDLE_TIMEOUT_MS,
    maxRetries = DOWNLOAD_MAX_RETRIES,
    repository = DEFAULT_FOLIO_REPOSITORY,
  } = {}
) {
  if (!updateInfo || !isAllowedDownloadUrl(updateInfo.downloadUrl, repository) || !updateInfo.assetName) {
    return { ok: false, error: 'Invalid update download metadata' };
  }

  const safeName = path.basename(updateInfo.assetName);
  if (!/^Folio-Setup-[0-9.]+\.exe$/i.test(safeName)) {
    return { ok: false, error: 'Unsupported installer filename' };
  }

  const updateDir = path.join(tempDir || os.tmpdir(), 'folio-updates');
  await fs.promises.mkdir(updateDir, { recursive: true });
  const finalPath = path.join(updateDir, safeName);
  const partPath = `${finalPath}.part-${process.pid}-${Date.now()}`;

  const emitProgress = (payload) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress(payload);
      } catch {
        // ignore progress listener errors
      }
    }
  };

  let handle = null;
  let total = updateInfo.assetSize || 0;
  let downloaded = 0;
  let hash = crypto.createHash('sha256');
  let lastEmitAt = 0;

  const resetDownloadBuffer = async () => {
    if (handle) {
      await handle.close().catch(() => {});
    }
    handle = await fs.promises.open(partPath, 'w');
    downloaded = 0;
    hash = crypto.createHash('sha256');
  };

  try {
    emitProgress({
      phase: 'downloading',
      version: updateInfo.version,
      downloaded: 0,
      total,
      percent: 0,
    });

    handle = await fs.promises.open(partPath, 'w');

    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      let idleTimer = null;
      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          controller.abort(new Error(`Download stalled for ${Math.round(idleTimeoutMs / 1000)}s`));
        }, idleTimeoutMs);
      };

      try {
        resetIdleTimer();
        const headers = { 'User-Agent': `Folio/${updateInfo.version}` };
        if (downloaded > 0) {
          headers.Range = `bytes=${downloaded}-`;
        }

        const response = await fetchFn(updateInfo.downloadUrl, {
          headers,
          credentials: 'omit',
          redirect: 'follow',
          signal: controller.signal,
        });

        // If a Range resume fails with 416 (Range Not Satisfiable), restart cleanly from byte 0
        if (response.status === 416 && downloaded > 0) {
          await resetDownloadBuffer();
          throw new Error('HTTP 416 Range reset');
        }

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        if (response.url && !isAllowedDownloadUrl(response.url, repository)) {
          throw new Error('Unexpected redirect host');
        }

        // If we requested a byte range, only append when server explicitly honors exact start offset with 206 + Content-Range
        const contentRange = response.headers?.get?.('content-range');
        const rangeMatches =
          response.status === 206 &&
          typeof contentRange === 'string' &&
          contentRange.startsWith(`bytes ${downloaded}-`);
        if (downloaded > 0 && !rangeMatches) {
          await resetDownloadBuffer();
          if (response.status === 206) {
            throw new Error('HTTP 206 Content-Range mismatch');
          }
        }

        if (response.status === 206 && typeof contentRange === 'string') {
          const match = contentRange.match(/\/(\d+)$/);
          if (match) total = Number(match[1]) || total;
        } else {
          const contentLen = Number(response.headers?.get?.('content-length')) || 0;
          if (contentLen > 0) total = contentLen;
        }

        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader();
          while (true) {
            resetIdleTimer();
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.length === 0) continue;
            resetIdleTimer();
            const chunk = Buffer.from(value);
            await handle.writeFile(chunk);
            hash.update(chunk);
            downloaded += chunk.length;
            const now = Date.now();
            if (now - lastEmitAt >= 120 || (total > 0 && downloaded >= total)) {
              lastEmitAt = now;
              const percent = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0;
              emitProgress({
                phase: 'downloading',
                version: updateInfo.version,
                downloaded,
                total,
                percent,
              });
            }
          }
        } else {
          const buf = Buffer.from(await response.arrayBuffer());
          resetIdleTimer();
          await handle.writeFile(buf);
          hash.update(buf);
          downloaded += buf.length;
        }

        if (idleTimer) clearTimeout(idleTimer);

        // If server closed connection prematurely before total bytes arrived, retry with Range
        const expectedTotal = updateInfo.assetSize || total;
        if (expectedTotal > 0 && downloaded < expectedTotal) {
          throw new Error(`Incomplete download (${downloaded}/${expectedTotal})`);
        }
        break;
      } catch (err) {
        if (idleTimer) clearTimeout(idleTimer);
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('Unexpected redirect host') || attempt >= maxRetries) {
          throw err;
        }
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * attempt, 3000)));
      }
    }

    await handle.sync().catch(() => {});
    await handle.close();
    handle = null;

    emitProgress({
      phase: 'verifying',
      version: updateInfo.version,
      downloaded,
      total: total || downloaded,
      percent: 100,
    });

    if (updateInfo.assetSize && downloaded !== updateInfo.assetSize) {
      throw new Error(`Size mismatch (${downloaded} != ${updateInfo.assetSize})`);
    }
    if (typeof updateInfo.assetDigest === 'string' && updateInfo.assetDigest.startsWith('sha256:')) {
      const expectedHex = updateInfo.assetDigest.slice('sha256:'.length).trim().toLowerCase();
      const actualHex = hash.digest('hex').toLowerCase();
      if (expectedHex && actualHex !== expectedHex) {
        throw new Error('SHA-256 digest verification failed');
      }
    }

    await renameWithRetry(partPath, finalPath);

    emitProgress({
      phase: 'ready',
      version: updateInfo.version,
      downloaded,
      total: total || downloaded,
      percent: 100,
    });

    return { ok: true, installerPath: finalPath, version: updateInfo.version };
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.promises.unlink(partPath).catch(() => {});
    const message = err instanceof Error ? err.message : String(err);
    emitProgress({
      phase: 'error',
      version: updateInfo.version,
      error: message,
    });
    return { ok: false, error: message };
  }
}

module.exports = {
  DEFAULT_FOLIO_REPOSITORY,
  compareVersions,
  checkForUpdate,
  downloadUpdateAsset,
  isAllowedDownloadUrl,
  isWindowsInstalledBuild,
};
