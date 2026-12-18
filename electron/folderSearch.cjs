const fs = require('fs');
const path = require('path');
const { isUncPath } = require('./mediaTypes.cjs');
const { normalizeComparablePath } = require('./mainSecurity.cjs');

const ZH_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

async function resolveSafeRealPath(targetPath) {
  const real = await fs.promises.realpath(targetPath);
  if (!real || isUncPath(real)) return null;
  return real;
}

/**
 * Classifies a directory entry, following symlinks/junctions safely via realpath + stat
 * while rejecting broken links and UNC network targets.
 */
async function classifyDirEntry(fullPath, entry) {
  if (entry.isDirectory()) {
    try {
      const realPath = await resolveSafeRealPath(fullPath);
      if (!realPath) return null;
      return { kind: 'dir', realPath, isSymlink: false };
    } catch {
      return null;
    }
  }
  if (entry.isFile()) {
    if (isUncPath(fullPath)) return null;
    return { kind: 'file', realPath: fullPath, isSymlink: false };
  }
  if (entry.isSymbolicLink()) {
    try {
      const realPath = await resolveSafeRealPath(fullPath);
      if (!realPath) return null;
      const stat = await fs.promises.stat(realPath);
      if (stat.isDirectory()) return { kind: 'dir', realPath, isSymlink: true };
      if (stat.isFile()) return { kind: 'file', realPath, stat, isSymlink: true };
    } catch {
      // Broken or inaccessible symlink
    }
  }
  return null;
}

/**
 * Builds the sidebar Markdown folder tree, following symlinked `.md` files and
 * symlinked/junctioned subdirectories while blocking UNC targets and symlink cycles.
 */
async function buildFolderTree(
  dirPath,
  {
    depth = 0,
    maxDepth = 16,
    ignoredDirs = null,
    mdExtensions = null,
    visitedAncestors = null,
    state = null,
    maxVisitedDirs = 2000,
  } = {}
) {
  if (depth > maxDepth) return [];
  const budget = state || { visitedCount: 0 };
  if (budget.visitedCount >= maxVisitedDirs) return [];

  let ancestors = visitedAncestors;
  if (!ancestors) {
    ancestors = new Set();
    try {
      const rootReal = await resolveSafeRealPath(dirPath);
      if (!rootReal) return [];
      ancestors.add(normalizeComparablePath(rootReal));
    } catch {
      if (isUncPath(dirPath)) return [];
      ancestors.add(normalizeComparablePath(dirPath));
    }
  }

  let entries;
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const folderEntries = [];
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    const classified = await classifyDirEntry(fullPath, entry);
    if (!classified) continue;

    if (classified.kind === 'dir') {
      if (entry.name.startsWith('.')) continue;
      if (ignoredDirs && ignoredDirs.has(entry.name)) continue;
      const realKey = normalizeComparablePath(classified.realPath);
      if (ancestors.has(realKey)) continue;
      folderEntries.push({ name: entry.name, fullPath, realKey });
    } else if (classified.kind === 'file') {
      const ext = path.extname(entry.name).toLowerCase();
      if (!mdExtensions || mdExtensions.has(ext)) {
        files.push({
          name: entry.name,
          path: fullPath,
          type: 'file',
          ext,
        });
      }
    }
  }

  const resolvedFolders = await Promise.all(
    folderEntries.map(async ({ name, fullPath, realKey }) => {
      if (budget.visitedCount >= maxVisitedDirs) return null;
      budget.visitedCount += 1;
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(realKey);
      const children = await buildFolderTree(fullPath, {
        depth: depth + 1,
        maxDepth,
        ignoredDirs,
        mdExtensions,
        visitedAncestors: nextAncestors,
        state: budget,
        maxVisitedDirs,
      });
      if (children.length === 0) return null;
      return {
        name,
        path: fullPath,
        type: 'folder',
        children,
      };
    })
  );

  const folders = resolvedFolders.filter(Boolean);
  folders.sort((a, b) => ZH_COLLATOR.compare(a.name, b.name));
  files.sort((a, b) => ZH_COLLATOR.compare(a.name, b.name));

  return [...folders, ...files];
}

function buildSnippet(lineText, matchIdx, queryLen) {
  const expandedPrefix = lineText.slice(0, matchIdx).replace(/\t/g, '  ');
  const expandedMatch = lineText.slice(matchIdx, matchIdx + queryLen).replace(/\t/g, '  ');
  const raw = lineText.replace(/\t/g, '  ');
  const trimmedLeading = raw.length - raw.trimStart().length;
  const clean = raw.trim();
  const adjustedIdx = Math.max(0, expandedPrefix.length - trimmedLeading);
  const adjustedLen = expandedMatch.length;
  const maxLen = 96;

  if (clean.length <= maxLen) {
    return {
      snippet: clean,
      matchStart: Math.min(adjustedIdx, clean.length),
      matchLength: Math.min(adjustedLen, Math.max(0, clean.length - adjustedIdx)),
    };
  }

  const contextBefore = 28;
  let start = Math.max(0, adjustedIdx - contextBefore);
  let end = Math.min(clean.length, start + maxLen);
  if (end - start < maxLen) {
    start = Math.max(0, end - maxLen);
  }

  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  const slice = clean.slice(start, end);
  return {
    snippet: `${prefix}${slice}${suffix}`,
    matchStart: prefix.length + Math.max(0, adjustedIdx - start),
    matchLength: Math.min(adjustedLen, Math.max(0, slice.length - Math.max(0, adjustedIdx - start))),
  };
}

/**
 * Recursively searches Markdown/text documents in a workspace folder,
 * honoring ignored directories, file size caps, and legacy encodings via decodeFileBuffer.
 */
async function searchFolderContent(
  folderPath,
  query,
  {
    decodeFileBuffer,
    ignoredDirs,
    mdExtensions,
    maxFiles = 300,
    maxMatchesPerFile = 8,
    maxTotalMatches = 120,
    maxFileBytes = 2 * 1024 * 1024,
  } = {}
) {
  const trimmed = String(query || '').trim();
  if (!folderPath || !trimmed) {
    return { ok: true, query: trimmed, files: [], totalMatches: 0, truncated: false };
  }

  const lowerQuery = trimmed.toLowerCase();
  const files = [];
  const visitedDirs = new Set();
  let totalMatches = 0;
  let scannedFiles = 0;
  let truncated = false;

  try {
    const rootReal = await resolveSafeRealPath(folderPath);
    if (!rootReal) {
      return { ok: true, query: trimmed, files: [], totalMatches: 0, truncated: false };
    }
    visitedDirs.add(normalizeComparablePath(rootReal));
  } catch {
    if (isUncPath(folderPath)) {
      return { ok: true, query: trimmed, files: [], totalMatches: 0, truncated: false };
    }
    visitedDirs.add(normalizeComparablePath(folderPath));
  }

  async function walk(dirPath, depth) {
    if (depth > 8 || totalMatches >= maxTotalMatches || scannedFiles >= maxFiles) {
      truncated = true;
      return;
    }

    let entries;
    try {
      entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const pendingSubdirs = [];

    for (const entry of entries) {
      if (totalMatches >= maxTotalMatches || scannedFiles >= maxFiles) {
        truncated = true;
        break;
      }
      if (entry.name.startsWith('.')) continue;

      const fullPath = path.join(dirPath, entry.name);
      const classified = await classifyDirEntry(fullPath, entry);
      if (!classified) continue;

      if (classified.kind === 'dir') {
        if (ignoredDirs && ignoredDirs.has(entry.name)) continue;
        pendingSubdirs.push({
          fullPath,
          realKey: normalizeComparablePath(classified.realPath),
          isSymlink: classified.isSymlink,
        });
      } else if (classified.kind === 'file') {
        const ext = path.extname(entry.name).toLowerCase();
        if (mdExtensions && !mdExtensions.has(ext)) continue;

        scannedFiles += 1;
        let stat = classified.stat;
        if (!stat) {
          try {
            stat = await fs.promises.stat(fullPath);
          } catch {
            continue;
          }
        }
        if (stat.size > maxFileBytes) continue;

        let content;
        try {
          const buf = await fs.promises.readFile(classified.realPath);
          content = typeof decodeFileBuffer === 'function'
            ? decodeFileBuffer(buf).content
            : buf.toString('utf-8');
        } catch {
          continue;
        }

        const lowerContent = content.toLowerCase();
        if (!lowerContent.includes(lowerQuery)) continue;

        const lines = content.split(/\r?\n/);
        const matches = [];
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx];
          const hitIdx = line.toLowerCase().indexOf(lowerQuery);
          if (hitIdx === -1) continue;
          const { snippet, matchStart, matchLength } = buildSnippet(line, hitIdx, trimmed.length);
          matches.push({
            line: lineIdx,
            snippet,
            matchStart,
            matchLength,
          });
          totalMatches += 1;
          if (matches.length >= maxMatchesPerFile || totalMatches >= maxTotalMatches) {
            if (totalMatches >= maxTotalMatches) truncated = true;
            break;
          }
        }

        if (matches.length > 0) {
          files.push({
            filePath: fullPath,
            fileName: entry.name,
            relPath: path.relative(folderPath, fullPath).replace(/\\/g, '/'),
            matches,
          });
        }
      }
    }

    // Visit real subdirectories before symlinked subdirectories so canonical paths win deduplication
    const orderedSubdirs = [
      ...pendingSubdirs.filter((d) => !d.isSymlink),
      ...pendingSubdirs.filter((d) => d.isSymlink),
    ];
    for (const subdir of orderedSubdirs) {
      if (totalMatches >= maxTotalMatches || scannedFiles >= maxFiles) {
        truncated = true;
        break;
      }
      if (visitedDirs.has(subdir.realKey)) continue;
      visitedDirs.add(subdir.realKey);
      await walk(subdir.fullPath, depth + 1);
    }
  }

  await walk(folderPath, 0);
  return { ok: true, query: trimmed, files, totalMatches, truncated };
}

module.exports = {
  buildFolderTree,
  searchFolderContent,
};
