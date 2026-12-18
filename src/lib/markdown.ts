import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import footnote from 'markdown-it-footnote';
import hljs from 'highlight.js/lib/common';
import powershell from 'highlight.js/lib/languages/powershell';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import katex from 'katex';
import DOMPurify from 'dompurify';
import { getMessages } from './i18n';
import type { Language, TocItem } from '../types';

hljs.registerLanguage('powershell', powershell);
hljs.registerLanguage('dockerfile', dockerfile);

function toBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function fromBase64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Allows safe absolute URLs (http, https, mailto, tel, data:image/*, blob, folio-file, file),
 * hash anchors (#...), and relative paths (e.g. beta.md, ./docs/ch2.md) while blocking
 * executable schemes such as javascript:, vbscript:, and data:text/html.
 */
export const SAFE_URI_REGEXP =
  /^(?:(?:https?|mailto|tel|blob|folio-file|file):|[a-zA-Z]:(?:[/\\]|%5c)|data:image\/|#|(?![\s\u0000-\u0020]*[a-zA-Z][a-zA-Z0-9+.-]*:))/i;

export function resolveLocalPath(baseDir: string, relPath: string): string {
  // Strip optional query string (?...) only, preserving literal '#' in local filenames like "figure #1.png"
  // (Document link callers split "#heading" anchors explicitly before calling resolveLocalPath.)
  let cleanPath = relPath.split('?')[0];
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    // Keep raw path if percent-encoding is malformed (e.g. literal % in filename)
  }
  const cleanRel = cleanPath.replace(/\\/g, '/');
  if (/^[a-zA-Z]:\//.test(cleanRel) || cleanRel.startsWith('/')) {
    return cleanRel;
  }
  const baseParts = baseDir.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
  const relParts = cleanRel.split('/');
  for (const part of relParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (baseParts.length > 1) baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join('/');
}

/**
 * Returns true if `rawSrc` represents a Windows UNC / protocol-relative network path
 * (including raw `//`, `\\`, mixed `/\` / `\/`, percent-encoded `%5C%5C` / `%2F%2F`,
 * `file://host/...`, `file:////host/...`, `file:///\\host/...`, or `folio-file://` wrapping UNC).
 */
export function isUncUri(rawSrc: string): boolean {
  const trimmed = rawSrc.trim();
  if (!trimmed) return false;

  const hasLeadingDoubleSlash = (val: string): boolean => /^[\\/]{2}/.test(val);

  // Check raw and iteratively percent-decoded forms (blocks %5C%5C, %2F%2F, and double-encoding)
  let candidate = trimmed;
  for (let pass = 0; pass < 3; pass++) {
    if (hasLeadingDoubleSlash(candidate)) return true;
    try {
      const decoded = decodeURIComponent(candidate);
      if (decoded === candidate) break;
      candidate = decoded.trim();
    } catch {
      const slashDecoded = candidate.replace(/%5c/gi, '\\').replace(/%2f/gi, '/');
      if (hasLeadingDoubleSlash(slashDecoded)) return true;
      break;
    }
  }
  if (hasLeadingDoubleSlash(candidate)) return true;

  // Check folio-file://local?path=... payloads
  if (/^folio-file:/i.test(trimmed)) {
    const qIdx = trimmed.indexOf('?');
    if (qIdx !== -1) {
      const params = new URLSearchParams(trimmed.slice(qIdx + 1));
      const innerPath = params.get('path');
      if (innerPath && isUncUri(innerPath)) return true;
    }
  }

  // Check file:// URLs: file://host/share, file:////host/share, file:///\\host, file:///%5C%5C...
  if (/^file:/i.test(trimmed)) {
    if (/^file:[\\/]{4,}/i.test(trimmed)) return true;
    const afterScheme = trimmed.slice('file:'.length);
    const afterTriple = afterScheme.replace(/^[\\/]{2}(?:localhost)?(?:[\\/])?/i, '');
    if (isUncUri(afterTriple)) return true;
    try {
      const parsed = new URL(trimmed);
      if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
        return true;
      }
      const pathPart = parsed.pathname || '';
      if (hasLeadingDoubleSlash(pathPart)) return true;
      let decodedPath = pathPart;
      try {
        decodedPath = decodeURIComponent(pathPart);
      } catch {
        decodedPath = pathPart.replace(/%5c/gi, '\\').replace(/%2f/gi, '/');
      }
      if (hasLeadingDoubleSlash(decodedPath) || /^\/[\\/]{2}/.test(decodedPath)) {
        return true;
      }
    } catch {
      const decoded = afterScheme.replace(/%5c/gi, '\\').replace(/%2f/gi, '/');
      if (/^[\\/]{2}[^\\/]+[\\/]/.test(decoded) && !/^[\\/]{3}[a-zA-Z]:/.test(decoded)) {
        return true;
      }
    }
  }

  return false;
}

const UNC_MEDIA_TAG_RE = /<(?:img|source|video|audio|track|image|feimage|use)\b/i;
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/**
 * Strips blocked UNC `src`, `poster`, `srcset`, `href`, and `xlink:href` attributes from media
 * and SVG resource elements (without touching `<a href>`) so raw network paths never survive
 * in rendered DOM or standalone HTML exports under `img-src file:`.
 */
export function neutralizeUncMedia(root: ParentNode): void {
  for (const el of Array.from(root.querySelectorAll('img, source, video, audio, track'))) {
    const src = el.getAttribute('src');
    if (src && isUncUri(src)) {
      el.removeAttribute('src');
    }
    const poster = el.getAttribute('poster');
    if (poster && isUncUri(poster)) {
      el.removeAttribute('poster');
    }
    const srcset = el.getAttribute('srcset');
    if (srcset) {
      const hasUnc = srcset
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .some((entry) => {
          const urlPart = entry.split(/\s+/)[0] || '';
          return Boolean(urlPart && isUncUri(urlPart));
        });
      if (hasUnc) {
        el.removeAttribute('srcset');
      }
    }
  }

  for (const el of Array.from(root.querySelectorAll('image, feImage, feimage, use'))) {
    const href = el.getAttribute('href');
    if (href && isUncUri(href)) {
      el.removeAttribute('href');
    }
    const xlinkHref = el.getAttribute('xlink:href') ?? el.getAttributeNS(XLINK_NS, 'href');
    if (xlinkHref && isUncUri(xlinkHref)) {
      el.removeAttribute('xlink:href');
      el.removeAttributeNS(XLINK_NS, 'href');
    }
  }
}

function resolveDocumentImages(root: ParentNode, dirPath: string | null): void {
  neutralizeUncMedia(root);
  for (const image of root.querySelectorAll('img[src]')) {
    const src = image.getAttribute('src')!.trim();
    if (!src) continue;
    if (isUncUri(src)) {
      image.removeAttribute('src');
      continue;
    }
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(src);
    const hasDrive = /^[a-z]:(?:[/\\]|%5c)/i.test(src);
    const isPosixAbs = /^\/(?!\/)/.test(src);
    if (hasScheme && !hasDrive) continue;
    if (!hasDrive && !isPosixAbs && !dirPath) continue;

    const resolved =
      hasDrive || isPosixAbs
        ? resolveLocalPath('', src)
        : resolveLocalPath(dirPath!, src);
    if (isUncUri(resolved)) {
      image.removeAttribute('src');
      continue;
    }
    image.setAttribute('src', `folio-file://local?path=${encodeURIComponent(resolved)}`);
  }
}

const CJK_OR_FULLWIDTH_PUNCT_RE =
  /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\u2018\u201c]/;

function isSpaceOrNewline(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
}

function isAsciiDigit(c: number): boolean {
  return c >= 0x30 && c <= 0x39;
}

function isAsciiLetterOrUnderscore(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
}

function isAsciiAlnum(c: number): boolean {
  return isAsciiDigit(c) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

/**
 * Finds the end index (exclusive) of a CommonMark backtick code span starting at `openPos`,
 * requiring an exact-length closing backtick run (not part of a longer run).
 */
function findClosingBacktickRun(src: string, openPos: number, max: number): number {
  let runEnd = openPos;
  while (runEnd < max && src.charCodeAt(runEnd) === 0x60) runEnd++;
  const runLen = runEnd - openPos;
  let pos = runEnd;
  while (pos < max) {
    if (src.charCodeAt(pos) === 0x60) {
      let end = pos;
      while (end < max && src.charCodeAt(end) === 0x60) end++;
      if (end - pos === runLen) return end;
      pos = end;
      continue;
    }
    pos++;
  }
  return -1;
}

/**
 * Custom KaTeX math plugin for markdown-it:
 * Supports $$...$$, \[...\], $...$, and \(...\)
 */
export function mathPlugin(md: InstanceType<typeof MarkdownIt>) {
  // Inline math: $...$ and \(...\)
  // Registered before `escape` so `\(...\)` is matched before backslash-escape consumes `\(`.
  // Code spans are still respected because markdown-it runs `backticks` when scanning starts at `` ` ``,
  // and our `$...$` scanner explicitly skips over any nested backtick code spans.
  md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
    const start = state.pos;
    const src = state.src;
    const max = state.posMax;

    // \( ... \) — scan while skipping CommonMark backtick code spans and rejecting nested `\(`
    if (src.charCodeAt(start) === 0x5c && src.charCodeAt(start + 1) === 0x28) {
      let pos = start + 2;
      let end = -1;
      while (pos < max) {
        const ch = src.charCodeAt(pos);
        if (ch === 0x60) {
          const afterCodeSpan = findClosingBacktickRun(src, pos, max);
          if (afterCodeSpan !== -1) {
            pos = afterCodeSpan;
            continue;
          }
          while (pos < max && src.charCodeAt(pos) === 0x60) pos++;
          continue;
        }
        if (ch === 0x5c && pos + 1 < max) {
          const nextCh = src.charCodeAt(pos + 1);
          if (nextCh === 0x29) {
            end = pos;
            break;
          }
          if (nextCh === 0x28) {
            return false;
          }
          pos += 2;
          continue;
        }
        pos++;
      }
      if (end > start + 2 && end + 2 <= max) {
        if (!silent) {
          const token = state.push('math_inline', 'math', 0);
          token.content = src.slice(start + 2, end).trim();
          token.markup = src.slice(start, end + 2);
        }
        state.pos = end + 2;
        return true;
      }
      return false;
    }

    // $ ... $ (not $$)
    if (src.charCodeAt(start) !== 0x24) return false;
    if (start + 1 >= max || src.charCodeAt(start + 1) === 0x24) return false;
    // Reject `$` attached directly to a preceding ASCII alphanumeric/dollar token (e.g. `price$5`)
    if (start > 0) {
      const beforeOpen = src.charCodeAt(start - 1);
      if (isAsciiAlnum(beforeOpen) || beforeOpen === 0x24) return false;
    }

    const afterOpen = src.charCodeAt(start + 1);
    if (isSpaceOrNewline(afterOpen)) return false;

    let pos = start + 1;
    let found = -1;
    while (pos < max) {
      const ch = src.charCodeAt(pos);
      if (ch === 0x5c) {
        pos += 2;
        continue;
      }
      // Do not match a closing `$` inside an inline backtick code span (e.g. `$5 and \`cost$\``)
      if (ch === 0x60) {
        const afterCodeSpan = findClosingBacktickRun(src, pos, max);
        if (afterCodeSpan !== -1) {
          pos = afterCodeSpan;
          continue;
        }
        return false;
      }
      if (ch === 0x24) {
        const beforeClose = src.charCodeAt(pos - 1);
        const afterClose = pos + 1 < max ? src.charCodeAt(pos + 1) : 0;

        // Abort candidate immediately on any rejected intermediate `$` so currency (`$100`)
        // or shell variables (`$HOME/$USER`, `"$HOME" and "$USER"`) never swallow prose
        // into a real later formula (`$x^2$`).
        if (isSpaceOrNewline(beforeClose)) return false;
        if (afterClose === 0x24 || isAsciiDigit(afterClose)) return false;

        const startsNextToken =
          isAsciiLetterOrUnderscore(afterClose) || afterClose === 0x5c || isAsciiDigit(afterClose);

        // Reject shell path/env chains (`$HOME/$USER`, `$DIR\$FILE`, `$PATH:$HOME`),
        // quoted env vars (`"$HOME" and "$USER"`), parenthesized currency (`$50 ($USD)`),
        // and comma/semicolon-separated tokens (`$HOME/$USER,$x^2$`) without breaking `$i$th`.
        if (
          beforeClose === 0x2f ||
          beforeClose === 0x5c ||
          (startsNextToken &&
            (beforeClose === 0x3a ||
              beforeClose === 0x2c ||
              beforeClose === 0x3b ||
              beforeClose === 0x28 ||
              beforeClose === 0x5b ||
              beforeClose === 0x7b ||
              beforeClose === 0x22))
        ) {
          return false;
        }

        // Reject `'$HOME' and '$USER'` without breaking derivative primes like `$f'$th`
        if (
          startsNextToken &&
          beforeClose === 0x27 &&
          pos - 2 >= start &&
          isSpaceOrNewline(src.charCodeAt(pos - 2))
        ) {
          return false;
        }

        // Reject currency/prose ending with CJK text or fullwidth punctuation right before
        // a real formula (`售价$100，公式为$x^2$。` or `售价$100，$x^2$`)
        if (
          (startsNextToken || afterClose === 0x28 || afterClose === 0x7b) &&
          beforeClose >= 0x80 &&
          CJK_OR_FULLWIDTH_PUNCT_RE.test(src[pos - 1])
        ) {
          return false;
        }

        found = pos;
        break;
      }
      pos++;
    }

    if (found === -1 || found === start + 1) return false;

    if (!silent) {
      const token = state.push('math_inline', 'math', 0);
      token.content = src.slice(start + 1, found);
      token.markup = src.slice(start, found + 1);
    }
    state.pos = found + 1;
    return true;
  });

  // Block math: $$...$$ or \[...\]
  md.block.ruler.after(
    'blockquote',
    'math_block',
    (state, startLine, endLine, silent) => {
      const startPos = state.bMarks[startLine] + state.tShift[startLine];
      const maxPos = state.eMarks[startLine];
      const firstLine = state.src.slice(startPos, maxPos).trim();

      let openDelim = '';
      let closeDelim = '';
      if (firstLine.startsWith('$$')) {
        openDelim = '$$';
        closeDelim = '$$';
      } else if (firstLine.startsWith('\\[')) {
        openDelim = '\\[';
        closeDelim = '\\]';
      } else {
        return false;
      }

      const afterOpen = firstLine.slice(openDelim.length);
      const firstCloseIdx = afterOpen.indexOf(closeDelim);

      if (firstCloseIdx !== -1) {
        // Only treat as a single-line display math block when the FIRST closing delimiter
        // terminates the line (rejects `$$a$$ trailing` and `$$a$$ and $$b$$`).
        if (firstCloseIdx + closeDelim.length !== afterOpen.length) {
          return false;
        }
        const content = afterOpen.slice(0, firstCloseIdx).trim();
        if (!content) {
          return false;
        }
        if (silent) return true;
        const token = state.push('math_block', 'math', 0);
        token.block = true;
        token.content = content;
        token.markup = state.getLines(startLine, startLine + 1, state.blkIndent, false);
        token.map = [startLine, startLine + 1];
        state.line = startLine + 1;
        return true;
      }

      let nextLine = startLine;
      let foundClose = false;
      const lines: string[] = [];
      const remainderFirst = afterOpen.trim();
      if (remainderFirst) lines.push(remainderFirst);

      while (++nextLine < endLine) {
        const lineStart = state.bMarks[nextLine] + state.tShift[nextLine];
        const lineMax = state.eMarks[nextLine];
        const lineText = state.src.slice(lineStart, lineMax);
        const trimmed = lineText.trim();
        if (trimmed.endsWith(closeDelim)) {
          const before = trimmed.slice(0, -closeDelim.length).trim();
          if (before) lines.push(before);
          foundClose = true;
          break;
        }
        lines.push(lineText);
      }

      if (!foundClose) return false;
      if (silent) return true;

      const token = state.push('math_block', 'math', 0);
      token.block = true;
      token.content = lines.join('\n').trim();
      token.markup = state.getLines(startLine, nextLine + 1, state.blkIndent, false);
      token.map = [startLine, nextLine + 1];
      state.line = nextLine + 1;
      return true;
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] }
  );

  md.renderer.rules.math_inline = (tokens, idx) => {
    const expr = tokens[idx].content;
    try {
      return katex.renderToString(expr, {
        displayMode: false,
        throwOnError: false,
        strict: 'ignore',
      });
    } catch {
      return `<span class="katex-error-pill">${escapeHtml(expr)}</span>`;
    }
  };

  md.renderer.rules.math_block = (tokens, idx, _options, env) => {
    const renderEnv = env as RenderEnv | undefined;
    const msg = getMessages(renderEnv?.language || 'zh-CN');
    const token = tokens[idx];
    const lineAttr = Array.isArray(token.map)
      ? ` data-source-line="${token.map[0]}"${typeof token.map[1] === 'number' ? ` data-source-line-end="${token.map[1]}"` : ''}`
      : '';
    const pinBtn = `<button type="button" class="excerpt-pin-btn" data-pin-kind="math" title="${escapeHtml(msg.preview.pinToDesktopTitle)}">${escapeHtml(msg.preview.pinToDesktop)}</button>`;
    const toolbar = `<div class="katex-toolbar">${pinBtn}</div>`;
    const expr = token.content;
    try {
      const rendered = katex.renderToString(expr, {
        displayMode: true,
        throwOnError: false,
        strict: 'ignore',
      });
      return `<div class="katex-block"${lineAttr}>${toolbar}${rendered}</div>\n`;
    } catch {
      return `<div class="katex-block"${lineAttr}>${toolbar}<span class="katex-error-pill">${escapeHtml(expr)}</span></div>\n`;
    }
  };
}

const ALERT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+|$)/i;

const YAML_TOP_LEVEL_KEY_RE =
  /^("[^"\r\n]+"|'[^'\r\n]+'|[\p{L}\p{N}_$][\p{L}\p{N}_$.\- ]*?)[ \t]*:([ \t]+.*|[ \t]*)$/u;

export interface FrontmatterEntry {
  key: string;
  value: string;
}

function stripMatchingYamlQuotes(raw: string): string {
  if (/^"(?:\\.|[^"\\])*"$/.test(raw)) {
    return raw.slice(1, -1);
  }
  if (/^'(?:''|[^'])*'$/.test(raw)) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return raw;
}

/**
 * Validates leading YAML frontmatter inner lines (matching `splitYamlFrontmatter` strictness:
 * rejects blank first lines, Markdown headings before any YAML key, and non-YAML prose between
 * `---` rules) and extracts top-level display entries.
 */
export function parseYamlFrontmatterEntries(
  innerLines: readonly string[]
): FrontmatterEntry[] | null {
  if (innerLines.length === 0 || innerLines[0].trim() === '') return null;

  let hasKey = false;
  let expectingListOrBlock = false;
  const entries: Array<{
    key: string;
    inlineValue: string;
    isBlockScalar: boolean;
    extra: string[];
  }> = [];

  for (const line of innerLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      if (!hasKey && /^#{1,6}[ \t]+\S/.test(line)) return null;
      continue;
    }
    if (/^[ \t]+/.test(line)) {
      if (!hasKey) return null;
      const current = entries[entries.length - 1];
      if (current) {
        const listItem = trimmed.match(/^-[ \t]+(.*)$/);
        current.extra.push(listItem ? listItem[1].trim() : trimmed);
      }
      continue;
    }
    if (expectingListOrBlock && /^-[ \t]+/.test(line)) {
      const current = entries[entries.length - 1];
      if (current) {
        current.extra.push(trimmed.replace(/^-[ \t]+/, '').trim());
      }
      continue;
    }
    const keyMatch = line.match(YAML_TOP_LEVEL_KEY_RE);
    if (!keyMatch) return null;

    hasKey = true;
    const rawKey = stripMatchingYamlQuotes(keyMatch[1].trim());
    const rest = (keyMatch[2] || '').trim();
    const isBlockScalar = /^[|>][+-]?\d*$/.test(rest);
    expectingListOrBlock = rest === '' || isBlockScalar;
    entries.push({
      key: rawKey,
      inlineValue: isBlockScalar ? '' : stripMatchingYamlQuotes(rest),
      isBlockScalar,
      extra: [],
    });
  }

  if (!hasKey) return null;

  return entries.map((entry) => ({
    key: entry.key,
    value:
      entry.inlineValue ||
      (entry.extra.length > 0 ? entry.extra.join(entry.isBlockScalar ? ' ' : ', ') : ''),
  }));
}

function extractInlinePlainText(
  inlineToken:
    | {
        content: string;
        children: Array<{
          type: string;
          content: string;
          attrGet?: (name: string) => string | number | null;
        }> | null;
      }
    | undefined
): string {
  if (!inlineToken) return '';
  if (!inlineToken.children || inlineToken.children.length === 0) {
    return inlineToken.content.trim();
  }
  let out = '';
  for (const child of inlineToken.children) {
    if (
      child.type === 'text' ||
      child.type === 'text_special' ||
      child.type === 'code_inline' ||
      child.type === 'math_inline'
    ) {
      out += child.content;
    } else if (child.type === 'image') {
      out += child.content || String(child.attrGet?.('alt') || '');
    } else if (child.type === 'softbreak' || child.type === 'hardbreak') {
      out += ' ';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function slugifyHeading(text: string): string {
  const clean = text
    .toLowerCase()
    .trim()
    .replace(/[\s]+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '');
  return clean || 'section';
}

export interface RenderedMarkdown {
  html: string;
  toc: TocItem[];
  wordCount: number;
  charCount: number;
  readingMinutes: number;
}

interface RenderEnv {
  [key: string]: unknown;
  [key: symbol]: unknown;
  toc: TocItem[];
  slugCounter: Map<string, number>;
  language: Language;
}

function createMarkdownEngine(): InstanceType<typeof MarkdownIt> {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    breaks: false,
  });

  md.use(mathPlugin);
  md.use(taskLists, { enabled: true, label: false });
  md.use(footnote);

  // Leading YAML frontmatter block rule at line 0: consumes valid YAML frontmatter into
  // a compact editorial card outside TOC while keeping exact 0-based line numbers for the body.
  md.block.ruler.before('hr', 'yaml_frontmatter', (state, startLine, endLine, silent) => {
    if (startLine !== 0 || state.blkIndent !== 0 || state.parentType !== 'root') return false;
    if (endLine < 3) return false;
    const firstLine = state.src.slice(state.bMarks[0], state.eMarks[0]);
    if (!/^---[ \t]*$/.test(firstLine)) return false;

    let closeLine = -1;
    const innerLines: string[] = [];
    for (let i = 1; i < endLine; i++) {
      const lineText = state.src.slice(state.bMarks[i], state.eMarks[i]);
      if (/^(?:---|\.\.\.)[ \t]*$/.test(lineText)) {
        closeLine = i;
        break;
      }
      innerLines.push(lineText);
    }
    if (closeLine <= 1) return false;

    const entries = parseYamlFrontmatterEntries(innerLines);
    if (!entries || entries.length === 0) return false;

    if (silent) return true;
    const token = state.push('yaml_frontmatter', 'div', 0);
    token.block = true;
    token.map = [0, closeLine + 1];
    token.meta = { entries };
    state.line = closeLine + 1;
    return true;
  });

  md.renderer.rules.yaml_frontmatter = (tokens, idx, _options, env) => {
    const renderEnv = env as RenderEnv | undefined;
    const msg = getMessages(renderEnv?.language || 'zh-CN');
    const token = tokens[idx];
    const entries = ((token.meta as { entries?: FrontmatterEntry[] } | undefined)?.entries || []);
    const lineAttr = Array.isArray(token.map)
      ? ` data-source-line="${token.map[0]}"${typeof token.map[1] === 'number' ? ` data-source-line-end="${token.map[1]}"` : ''}`
      : '';
    const rows = entries
      .map(
        (entry) =>
          `<div class="folio-frontmatter-row"><dt class="folio-frontmatter-key">${escapeHtml(entry.key)}</dt><dd class="folio-frontmatter-val">${escapeHtml(entry.value)}</dd></div>`
      )
      .join('');
    return `<div class="folio-frontmatter"${lineAttr}><div class="folio-frontmatter-header">${escapeHtml(msg.editor.frontmatterLabel)}</div><dl class="folio-frontmatter-list">${rows}</dl></div>\n`;
  };

  md.core.ruler.after('github-task-lists', 'task_source_line', (state) => {
    for (let i = 2; i < state.tokens.length; i++) {
      const inline = state.tokens[i];
      const item = state.tokens[i - 2];
      if (inline.type !== 'inline' || !inline.map || item.type !== 'list_item_open') continue;
      if (!String(item.attrGet('class') || '').split(' ').includes('task-list-item')) continue;
      const checkbox = inline.children![0];
      checkbox.content = checkbox.content.replace('<input ', `<input data-task-line="${inline.map[0]}" `);
    }
  });

  // Inject data-source-line / data-source-line-end on block & row elements for accurate jumps & mode sync
  const BLOCK_LINE_TYPES = new Set([
    'paragraph_open',
    'bullet_list_open',
    'ordered_list_open',
    'list_item_open',
    'blockquote_open',
    'heading_open',
    'code_block',
    'tr_open',
    'hr',
  ]);
  md.core.ruler.push('block_source_lines', (state) => {
    for (const token of state.tokens) {
      if (Array.isArray(token.map) && BLOCK_LINE_TYPES.has(token.type)) {
        token.attrSet('data-source-line', String(token.map[0]));
        if (typeof token.map[1] === 'number') {
          token.attrSet('data-source-line-end', String(token.map[1]));
        }
      }
    }
  });

  // Balanced token-level GitHub Callout Alerts (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION])
  // Preserves nested blockquotes cleanly without regex truncation.
  md.core.ruler.push('github_alerts', (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i];
      if (open.type !== 'blockquote_open') continue;
      const pOpen = tokens[i + 1];
      const inline = tokens[i + 2];
      const pClose = tokens[i + 3];
      if (!pOpen || pOpen.type !== 'paragraph_open' || !inline || inline.type !== 'inline') {
        continue;
      }
      const children = inline.children;
      if (!children || children.length === 0 || children[0].type !== 'text') continue;
      const match = children[0].content.match(ALERT_MARKER_RE);
      if (!match) continue;

      // Find the matching closing blockquote token by nesting depth
      let depth = 1;
      let closeIdx = -1;
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].type === 'blockquote_open') depth++;
        else if (tokens[j].type === 'blockquote_close') {
          depth--;
          if (depth === 0) {
            closeIdx = j;
            break;
          }
        }
      }
      if (closeIdx === -1) continue;

      const alertType = match[1].toLowerCase();
      const sourceLine = open.attrGet('data-source-line');
      const sourceLineEnd = open.attrGet('data-source-line-end');

      open.type = 'alert_open';
      open.tag = 'div';
      open.meta = { alertType, sourceLine, sourceLineEnd };

      tokens[closeIdx].type = 'alert_close';
      tokens[closeIdx].tag = 'div';

      // Strip the [!TYPE] prefix and any immediately following softbreak/hardbreak
      children[0].content = children[0].content.slice(match[0].length);
      if (!children[0].content) {
        children.shift();
        const nextToken = children[0] as { type: string } | undefined;
        if (nextToken && (nextToken.type === 'softbreak' || nextToken.type === 'hardbreak')) {
          children.shift();
        }
      }

      // If the marker stood alone on its own paragraph, drop the now-empty paragraph wrapper
      if (children.length === 0 && pClose && pClose.type === 'paragraph_close') {
        tokens.splice(i + 1, 3);
      }
    }
  });

  md.renderer.rules.alert_open = (tokens, idx, _options, env) => {
    const renderEnv = env as RenderEnv | undefined;
    const msg = getMessages(renderEnv?.language || 'zh-CN');
    const alerts = msg.preview.alerts;
    const meta = (tokens[idx].meta || {}) as {
      alertType?: string;
      sourceLine?: string | null;
      sourceLineEnd?: string | null;
    };
    const type = (meta.alertType || 'note') as keyof typeof alerts;
    const label = alerts[type] || alerts.note;
    const lineAttr = meta.sourceLine
      ? ` data-source-line="${escapeHtml(meta.sourceLine)}"${meta.sourceLineEnd ? ` data-source-line-end="${escapeHtml(meta.sourceLineEnd)}"` : ''}`
      : '';
    const pinBtn = `<button type="button" class="excerpt-pin-btn excerpt-pin-float" data-pin-kind="alert" title="${escapeHtml(msg.preview.pinToDesktopTitle)}">${escapeHtml(msg.preview.pinToDesktop)}</button>`;
    return `<div class="folio-alert folio-alert-${escapeHtml(type)}"${lineAttr}>${pinBtn}<div class="folio-alert-title"><span>${escapeHtml(label)}</span></div>`;
  };
  md.renderer.rules.alert_close = () => '</div>\n';

  // Heading IDs + TOC extraction
  const defaultHeadingOpen =
    md.renderer.rules.heading_open ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    const renderEnv = env as RenderEnv;
    const token = tokens[idx];
    const level = Number(token.tag.slice(1));
    const inlineToken = tokens[idx + 1];
    const rawText = extractInlinePlainText(inlineToken);

    if (rawText) {
      const baseSlug = slugifyHeading(rawText);
      const slugs = renderEnv.slugCounter;
      let suffix = slugs.get(baseSlug) || 0;
      let id = baseSlug;
      while (slugs.has(id)) {
        id = `${baseSlug}-${++suffix}`;
      }
      slugs.set(baseSlug, Math.max(1, suffix));
      slugs.set(id, 1);

      token.attrSet('id', id);
      const line =
        Array.isArray(token.map) && typeof token.map[0] === 'number' ? token.map[0] : undefined;
      if (level >= 1 && level <= 4) {
        renderEnv.toc.push({ id, text: rawText, level, line });
      }
    }
    return defaultHeadingOpen(tokens, idx, options, env, self);
  };

  // Code fence: Mermaid cards + Claude-style Highlighted Code Cards
  md.renderer.rules.fence = (tokens, idx, _options, env) => {
    const renderEnv = env as RenderEnv | undefined;
    const msg = getMessages(renderEnv?.language || 'zh-CN');
    const token = tokens[idx];
    const info = token.info ? token.info.trim() : '';
    const lang = info.split(/\s+/)[0].toLowerCase();
    const code = token.content;

    const lineAttr = Array.isArray(token.map)
      ? ` data-source-line="${token.map[0]}"${typeof token.map[1] === 'number' ? ` data-source-line-end="${token.map[1]}"` : ''}`
      : '';

    if (lang === 'mermaid') {
      const b64 = toBase64(code.trim());
      return `<div class="mermaid-card"${lineAttr}>
        <div class="mermaid-card-header">
          <span class="code-block-lang">mermaid</span>
          <div class="card-header-actions">
            <button type="button" class="code-copy-btn excerpt-pin-btn" data-pin-kind="mermaid" title="${escapeHtml(msg.preview.pinToDesktopTitle)}">${escapeHtml(msg.preview.pinToDesktop)}</button>
            <button type="button" class="code-copy-btn mermaid-zoom-btn" title="${escapeHtml(msg.preview.zoomDiagramTitle)}">${escapeHtml(msg.common.zoom)}</button>
            <button type="button" class="code-copy-btn" data-copy-b64="${b64}" title="${escapeHtml(msg.preview.copySourceTitle)}">${escapeHtml(msg.common.copy)}</button>
          </div>
        </div>
        <div class="mermaid-canvas" data-mermaid-b64="${b64}">
          <span style="color:var(--text-muted);font-size:12px;">${escapeHtml(msg.preview.mermaidRendering)}</span>
        </div>
      </div>\n`;
    }

    let highlighted = '';
    const displayLang = lang || 'text';
    if (lang && hljs.getLanguage(lang)) {
      try {
        highlighted = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
      } catch {
        highlighted = escapeHtml(code);
      }
    } else {
      highlighted = escapeHtml(code);
    }

    const b64 = toBase64(code);
    return `<div class="code-block-card"${lineAttr}>
      <div class="code-block-header">
        <span class="code-block-lang">${escapeHtml(displayLang)}</span>
        <div class="card-header-actions">
          <button type="button" class="code-copy-btn excerpt-pin-btn" data-pin-kind="code" title="${escapeHtml(msg.preview.pinToDesktopTitle)}">${escapeHtml(msg.preview.pinToDesktop)}</button>
          <button type="button" class="code-copy-btn" data-copy-b64="${b64}" title="${escapeHtml(msg.preview.copyCodeTitle)}">${escapeHtml(msg.common.copy)}</button>
        </div>
      </div>
      <pre><code class="hljs language-${escapeHtml(displayLang)}">${highlighted}</code></pre>
    </div>\n`;
  };

  // Wrap tables for clean horizontal scrolling with a unified sticky action toolbar
  md.renderer.rules.table_open = (tokens, idx, _options, env) => {
    const renderEnv = env as RenderEnv | undefined;
    const msg = getMessages(renderEnv?.language || 'zh-CN');
    const token = tokens[idx];
    const lineAttr = Array.isArray(token.map)
      ? ` data-source-line="${token.map[0]}"${typeof token.map[1] === 'number' ? ` data-source-line-end="${token.map[1]}"` : ''}`
      : '';
    const pinBtn = `<button type="button" class="excerpt-pin-btn" data-pin-kind="table" title="${escapeHtml(msg.preview.pinToDesktopTitle)}">${escapeHtml(msg.preview.pinToDesktop)}</button>`;
    return `<div class="table-scroll"${lineAttr}><div class="table-toolbar">${pinBtn}</div><table>`;
  };
  md.renderer.rules.table_close = () => '</table></div>';

  return md;
}

const mdEngine = createMarkdownEngine();

const RENDER_FORBID_TAGS = [
  'style',
  'form',
  'script',
  'iframe',
  'object',
  'embed',
  'base',
  'meta',
  'link',
  'textarea',
  'select',
];

const RENDER_SANITIZE_CONFIG = {
  ADD_TAGS: [
    'math',
    'semantics',
    'mrow',
    'mi',
    'mo',
    'mn',
    'msup',
    'msub',
    'msubsup',
    'mfrac',
    'msqrt',
    'mroot',
    'mtable',
    'mtr',
    'mtd',
    'mtext',
    'mspace',
    'annotation',
    'input',
  ],
  ADD_ATTR: [
    'target',
    'data-copy-b64',
    'data-mermaid-b64',
    'data-task-line',
    'data-source-line',
    'data-source-line-end',
    'data-pin-kind',
    'checked',
    'type',
    'disabled',
    'aria-hidden',
    'xmlns',
    'encoding',
    'style',
    'id',
  ],
  FORBID_TAGS: RENDER_FORBID_TAGS,
  ALLOWED_URI_REGEXP: SAFE_URI_REGEXP,
};

/**
 * Sanitizes rendered Markdown / pinned excerpt HTML while forbidding UI-hijacking tags
 * (<style>, <form>, <script>, etc.) and restricting <input> strictly to checkbox elements.
 */
export function sanitizeRenderedHtml(content: string | DocumentFragment): string {
  const sanitized = DOMPurify.sanitize(content, RENDER_SANITIZE_CONFIG);
  const needsDomPass = /<input\b/i.test(sanitized) || UNC_MEDIA_TAG_RE.test(sanitized);
  if (!needsDomPass) return sanitized;

  const tpl = document.createElement('template');
  tpl.innerHTML = sanitized;
  for (const input of Array.from(tpl.content.querySelectorAll('input'))) {
    if ((input.getAttribute('type') || '').toLowerCase() !== 'checkbox') {
      input.remove();
    }
  }
  neutralizeUncMedia(tpl.content);
  return tpl.innerHTML;
}

export function renderMarkdown(
  source: string,
  dirPath: string | null = null,
  language: Language = 'zh-CN'
): RenderedMarkdown {
  const env: RenderEnv = {
    toc: [],
    slugCounter: new Map<string, number>(),
    language,
  };

  const rawRendered = mdEngine.render(source, env);
  const toc = env.toc;
  let content: string | DocumentFragment = rawRendered;
  if (UNC_MEDIA_TAG_RE.test(rawRendered)) {
    const template = document.createElement('template');
    template.innerHTML = rawRendered;
    resolveDocumentImages(template.content, dirPath);
    content = template.content;
  }

  const sanitized = sanitizeRenderedHtml(content);

  // Compute word / char count (CJK + Latin words)
  const plainText = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]+`/g, ' ')
    .replace(/[#>*_~\-[\]()]/g, ' ');
  const cjkChars = (plainText.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latinWords = (
    plainText
      .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
      .match(/[a-zA-Z0-9]+/g) || []
  ).length;
  const wordCount = cjkChars + latinWords;
  const charCount = source.length;
  const readingMinutes = Math.max(1, Math.ceil(wordCount / 320));

  return {
    html: sanitized,
    toc,
    wordCount,
    charCount,
    readingMinutes,
  };
}
