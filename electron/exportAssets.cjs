'use strict';

/**
 * Pure Node.js asset inlining helpers for standalone HTML, PDF, and PNG exports.
 * Handles quoted AND unquoted CSS url(...) containing balanced parentheses
 * (e.g. Vite's "file:///C:/Program%20Files%20(x86)/...") and image paths with apostrophes,
 * while rejecting UNC network paths and enforcing optional path authorization + realpath containment.
 */

const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('node:url');
const { MEDIA_MIME_TYPES, isUncPath, resolveContainedPath } = require('./mediaTypes.cjs');

const DEFAULT_REPO_ROOT = path.join(__dirname, '..');

/**
 * Resolves a KaTeX or bundled font filename (e.g. KaTeX_Main-Regular-xxxx.woff2)
 * strictly inside dist/ or node_modules/katex/dist/fonts.
 */
function findLocalFontFile(rawFontUrl, repoRoot = DEFAULT_REPO_ROOT) {
  const clean = rawFontUrl
    .split(/[?#]/)[0]
    .replace(/^file:\/\/\/?/i, '')
    .replace(/^https?:\/\/[^/]+/i, '');
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // Keep raw if percent-encoding is malformed
  }
  const baseName = path.basename(decoded);
  const candidates = [];

  const distRoot = path.join(repoRoot, 'dist');
  const distCandidate = resolveContainedPath(distRoot, decoded.replace(/^\/+/, ''));
  if (distCandidate) candidates.push(distCandidate);

  const distAssetCandidate = resolveContainedPath(path.join(distRoot, 'assets'), baseName);
  if (distAssetCandidate) candidates.push(distAssetCandidate);

  const katexDir = path.join(repoRoot, 'node_modules', 'katex', 'dist', 'fonts');
  const katexCandidate = resolveContainedPath(katexDir, baseName);
  if (katexCandidate) candidates.push(katexCandidate);

  const unhashed = baseName.replace(/-[A-Za-z0-9_-]{6,12}(\.(?:woff2?|ttf))$/i, '$1');
  if (unhashed !== baseName) {
    const unhashedCandidate = resolveContainedPath(katexDir, unhashed);
    if (unhashedCandidate) candidates.push(unhashedCandidate);
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Scans CSS url(...) spans starting at `startIdx` (pointing at 'u' of 'url('),
 * supporting single/double quotes as well as unquoted URLs with balanced parentheses
 * like `url(file:///C:/Program%20Files%20(x86)/Folio/dist/assets/KaTeX.woff2)`.
 */
function scanCssUrlToken(text, startIdx) {
  const len = text.length;
  let i = startIdx + 4; // right after 'url('
  while (i < len && /\s/.test(text[i])) i++;
  if (i >= len) return null;

  let value = '';
  if (text[i] === '"' || text[i] === "'") {
    const quote = text[i++];
    const valStart = i;
    while (i < len && text[i] !== quote) {
      if (text[i] === '\\' && i + 1 < len) i += 2;
      else i++;
    }
    if (i >= len) return null;
    value = text.slice(valStart, i).trim();
    i++; // consume closing quote
    while (i < len && /\s/.test(text[i])) i++;
    if (i >= len || text[i] !== ')') return null;
    return { value, endIdx: i + 1 };
  }

  // Unquoted url(...) with balanced parenthesis depth tracking
  const valStart = i;
  let depth = 1;
  while (i < len && depth > 0) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
    i++;
  }
  if (depth !== 0) return null;
  value = text.slice(valStart, i).trim();
  return { value, endIdx: i + 1 };
}

function extractCssUrls(block) {
  const urls = [];
  let i = 0;
  const lower = block.toLowerCase();
  while (i < block.length) {
    const idx = lower.indexOf('url(', i);
    if (idx === -1) break;
    const tok = scanCssUrlToken(block, idx);
    if (tok) {
      if (tok.value) urls.push(tok.value);
      i = tok.endIdx;
    } else {
      i = idx + 4;
    }
  }
  return urls;
}

/**
 * Replaces the full `src: ...;` declaration inside an `@font-face` block,
 * cleanly spanning semicolons inside `data:` URIs and balanced parentheses inside unquoted `url(...)`.
 */
function replaceFontFaceSrc(block, newSrcValue) {
  const match = /\bsrc\s*:/i.exec(block);
  if (!match) return block;

  const start = match.index;
  let i = start + match[0].length;
  const len = block.length;
  const lower = block.toLowerCase();

  while (i < len) {
    const ch = block[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len && block[i] !== quote) {
        if (block[i] === '\\' && i + 1 < len) i += 2;
        else i++;
      }
      if (i < len) i++;
      continue;
    }
    if (lower.startsWith('url(', i)) {
      const tok = scanCssUrlToken(block, i);
      if (tok) {
        i = tok.endIdx;
        continue;
      }
    }
    if (ch === ';') {
      i++;
      break;
    }
    if (ch === '}') {
      break;
    }
    i++;
  }

  return `${block.slice(0, start)}src:${newSrcValue};${block.slice(i)}`;
}

/**
 * Inlines bundled math fonts (preferring .woff2, falling back to .woff / .ttf) as Base64 data URIs
 * inside exported HTML so ZERO local or host font paths remain (required for standalone HTML and
 * sandboxed file:// PDF/PNG export windows).
 */
async function inlineExportFontsInHtml(html, { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const fontFaceRegex = /@font-face\s*\{[^}]*\}/gi;
  const matches = Array.from(html.matchAll(fontFaceRegex));
  if (matches.length === 0) return html;

  const fontCache = new Map();
  const formatOrder = [
    { ext: 'woff2', mime: 'font/woff2', fmt: 'woff2' },
    { ext: 'woff', mime: 'font/woff', fmt: 'woff' },
    { ext: 'ttf', mime: 'font/ttf', fmt: 'truetype' },
  ];

  let result = html;
  for (const m of matches) {
    const block = m[0];
    if (!/url\(/i.test(block)) continue;

    const urls = extractCssUrls(block);
    if (urls.length === 0) continue;

    // 1. If Vite already inlined the woff2 as a data URI, keep just that woff2 data URI and drop trailing URLs
    const existingDataWoff2 = urls.find((u) => /^data:font\/woff2;base64,[A-Za-z0-9+/=]+$/i.test(u));
    if (existingDataWoff2) {
      const updatedBlock = replaceFontFaceSrc(block, `url(${existingDataWoff2}) format("woff2")`);
      result = result.replace(block, updatedBlock);
      continue;
    }

    // 2. Otherwise pick highest-priority local font URL (woff2 -> woff -> ttf) and inline as Base64
    let chosen = null;
    for (const spec of formatOrder) {
      const extRe = new RegExp(`\\.${spec.ext}(?:[?#].*)?$`, 'i');
      const matchedUrl = urls.find((u) => !u.startsWith('data:') && extRe.test(u));
      if (matchedUrl) {
        chosen = { rawUrl: matchedUrl, ...spec };
        break;
      }
    }
    if (!chosen) continue;

    const cacheKey = `${chosen.ext}:${chosen.rawUrl}`;
    let dataUri = fontCache.get(cacheKey);
    if (dataUri === undefined) {
      const localFontPath = findLocalFontFile(chosen.rawUrl, repoRoot);
      if (localFontPath) {
        try {
          const buf = await fs.promises.readFile(localFontPath);
          dataUri = `data:${chosen.mime};base64,${buf.toString('base64')}`;
        } catch {
          dataUri = null;
        }
      } else {
        dataUri = null;
      }
      fontCache.set(cacheKey, dataUri);
    }

    if (dataUri) {
      const updatedBlock = replaceFontFaceSrc(block, `url(${dataUri}) format("${chosen.fmt}")`);
      result = result.replace(block, updatedBlock);
    }
  }

  return result;
}

/**
 * Quote-aware HTML scanner that locates local `folio-file://` and `file://` `src` attribute value
 * spans inside `<img>` tags, safely handling `>` inside quoted attributes (e.g. `alt="A -> B"`).
 */
function findLocalImageSrcSpans(html) {
  const spans = [];
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    // Skip HTML comments
    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    // Skip <style> blocks
    if (/^<style(?=[\s>])/i.test(html.slice(lt, lt + 7))) {
      const closeStyle = html.slice(lt + 6).search(/<\/style\s*>/i);
      i = closeStyle === -1 ? len : lt + 6 + closeStyle + 8;
      continue;
    }

    // Match `<img` followed by ASCII whitespace (not `<image`)
    if (
      lt + 4 < len &&
      (html[lt + 1] === 'i' || html[lt + 1] === 'I') &&
      (html[lt + 2] === 'm' || html[lt + 2] === 'M') &&
      (html[lt + 3] === 'g' || html[lt + 3] === 'G') &&
      /[\s/]/.test(html[lt + 4])
    ) {
      let pos = lt + 4;
      while (pos < len) {
        while (pos < len && /[\s/]/.test(html[pos])) pos++;
        if (pos >= len || html[pos] === '>') {
          pos++;
          break;
        }
        const nameStart = pos;
        while (pos < len && !/[\s=/>"']/.test(html[pos])) pos++;
        if (pos === nameStart) {
          pos++;
          continue;
        }
        const attrName = html.slice(nameStart, pos).toLowerCase();
        while (pos < len && /\s/.test(html[pos])) pos++;
        if (pos >= len || html[pos] !== '=') {
          continue;
        }
        pos++; // consume '='
        while (pos < len && /\s/.test(html[pos])) pos++;
        if (pos >= len) break;

        let valStart = pos;
        let valEnd = pos;
        if (html[pos] === '"' || html[pos] === "'") {
          const quote = html[pos++];
          valStart = pos;
          while (pos < len && html[pos] !== quote) pos++;
          valEnd = pos;
          if (pos < len && html[pos] === quote) pos++;
        } else {
          valStart = pos;
          while (pos < len && !/[\s>]/.test(html[pos])) pos++;
          valEnd = pos;
        }

        if (attrName === 'src' && valEnd > valStart) {
          const rawUrl = html.slice(valStart, valEnd);
          if (/^(?:folio-file:\/\/local\?path=|file:\/\/)/i.test(rawUrl)) {
            spans.push({ valStart, valEnd, rawUrl });
          }
        }
      }
      i = pos;
      continue;
    }

    i = lt + 1;
  }

  return spans;
}

function unescapeHtmlAttrEntities(raw) {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"');
}

/**
 * Convert local folio-file:// and file:/// <img src="..."> URLs in exported HTML
 * into self-contained Base64 data URIs so the standalone .html file renders images
 * cleanly on any computer without broken local paths. Uses quote-aware tag scanning
 * (supporting `alt="A -> B"` and apostrophes), unescapes `&amp;` before `fileURLToPath`,
 * handles `?query`/`#hash`, resolves symlinks via realpath, rejects UNC network paths,
 * and enforces optional `isPathAllowed`.
 */
async function inlineLocalImagesInHtml(html, { isPathAllowed } = {}) {
  const spans = findLocalImageSrcSpans(html);
  if (spans.length === 0) return html;

  const replacementCache = new Map();

  for (const span of spans) {
    const rawUrl = span.rawUrl;
    if (!rawUrl || replacementCache.has(rawUrl)) continue;

    const unescapedUrl = unescapeHtmlAttrEntities(rawUrl);
    let localPath = null;
    try {
      if (/^folio-file:\/\/local\?path=/i.test(unescapedUrl)) {
        const encodedParam = unescapedUrl.slice('folio-file://local?path='.length);
        const decodedPath = decodeURIComponent(encodedParam);
        // Reject UNC both before and after iterative percent decoding
        let checkDecoded = decodedPath;
        try {
          checkDecoded = decodeURIComponent(decodedPath);
        } catch {
          // keep single-decoded check
        }
        if (!isUncPath(decodedPath) && !isUncPath(checkDecoded)) {
          localPath = path.normalize(decodedPath);
        }
      } else if (/^file:\/\//i.test(unescapedUrl)) {
        const parsed = new URL(unescapedUrl);
        if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
          localPath = null;
        } else {
          const candidate = fileURLToPath(parsed);
          if (!isUncPath(candidate)) {
            localPath = path.normalize(candidate);
          }
        }
      }
    } catch {
      localPath = null;
    }

    if (!localPath || !path.isAbsolute(localPath) || isUncPath(localPath)) continue;

    try {
      const realPath = await fs.promises.realpath(localPath);
      if (isUncPath(realPath)) continue;
      if (typeof isPathAllowed === 'function' && !isPathAllowed(realPath)) continue;

      const ext = path.extname(realPath).toLowerCase();
      const mime = MEDIA_MIME_TYPES[ext];
      if (!mime || !mime.startsWith('image/')) continue;

      const stat = await fs.promises.stat(realPath);
      if (!stat.isFile()) continue;
      const buf = await fs.promises.readFile(realPath);
      replacementCache.set(rawUrl, `data:${mime};base64,${buf.toString('base64')}`);
    } catch {
      // If file is missing, unauthorized, or unreadable, leave src unchanged
    }
  }

  if (replacementCache.size === 0) return html;
  const parts = [];
  let cursor = 0;
  for (const span of spans) {
    const dataUri = replacementCache.get(span.rawUrl);
    if (!dataUri) continue;
    parts.push(html.slice(cursor, span.valStart), dataUri);
    cursor = span.valEnd;
  }
  parts.push(html.slice(cursor));
  return parts.join('');
}

module.exports = {
  findLocalFontFile,
  findLocalImageSrcSpans,
  inlineExportFontsInHtml,
  inlineLocalImagesInHtml,
};
