export type LivePreviewBlockKind =
  | 'frontmatter'
  | 'callout'
  | 'mermaid'
  | 'codeblock'
  | 'mathblock'
  | 'table'
  | 'image'
  | 'hr';

export interface LivePreviewBlockMeta {
  lang?: string;
  code?: string;
  fenceIndent?: number;
  alertType?: string;
  alt?: string;
  src?: string;
  title?: string;
  frontmatterKeys?: string[];
}

export interface LivePreviewBlock {
  kind: LivePreviewBlockKind;
  /** Inclusive start character offset in the document. */
  from: number;
  /** Inclusive end character offset (end of endLine, before any trailing newline). */
  to: number;
  /** Zero-based start line index. */
  startLine: number;
  /** Zero-based end line index (inclusive). */
  endLine: number;
  /** Exact Markdown substring for [from, to]. */
  raw: string;
  meta?: LivePreviewBlockMeta;
}

export interface LinkReferenceDef {
  url: string;
  title?: string;
}

interface IndexedLine {
  index: number;
  from: number;
  to: number;
  text: string;
}

const ALERT_START_RE = /^ {0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+.*)?$/i;
const FENCE_OPEN_TOP_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_OPEN_ANY_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const INDENTED_CODE_RE = /^(?: {4}|\t)/;
const LIST_ITEM_START_RE = /^[ \t]*(?:[-*+]|[0-9]+[.)])[ \t]+/;
const TABLE_DELIM_MULTI_RE = /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/;
const TABLE_DELIM_SINGLE_RE =
  /^ {0,3}(?:\|[ \t]*:?-{1,}:?[ \t]*\|?|[ \t]*:?-{1,}:?[ \t]*\|)[ \t]*$/;
const SINGLE_LINE_MATH_RE = /^ {0,3}\$\$((?:(?!\$\$).)+)\$\$[ \t]*$/;
const HR_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FRONTMATTER_KEY_RE =
  /^(?:"[^"\r\n]+"|'[^'\r\n]+'|[\p{L}\p{N}_$][\p{L}\p{N}_$.\- ]*?)[ \t]*:(?:[ \t]+.*|[ \t]*)$/u;
const REF_DEF_RE =
  /^ {0,3}\[((?:\\.|[^\]\\])+)\]:[ \t]*(?:<([^>\r\n]+)>|(\S+))(?:[ \t]+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|\(((?:\\.|[^)\\])*)\)))?[ \t]*$/;
const MAX_FRONTMATTER_LINES = 80;

export interface LivePreviewScanResult {
  blocks: LivePreviewBlock[];
  /** Start offset of an unclosed fenced code block extending to EOF (CommonMark), or null. */
  unclosedFenceFrom: number | null;
  /** Zero-based line indices of CommonMark 4-space indented code lines (outside lists). */
  indentedCodeLines: Set<number>;
  /** Document-scoped `[ref]: url` reference link/image definitions (normalized label -> def). */
  linkDefs: Map<string, LinkReferenceDef>;
  /** Zero-based line indices of `[ref]: url` reference definition lines. */
  linkDefLines: Set<number>;
}

export function isWindowsBackslashPath(text: string): boolean {
  return /^(?:[a-zA-Z]:\\|\.{1,2}\\)/.test(text);
}

export function isAsciiPunctuation(ch: number): boolean {
  return (
    (ch >= 0x21 && ch <= 0x2f) ||
    (ch >= 0x3a && ch <= 0x40) ||
    (ch >= 0x5b && ch <= 0x60) ||
    (ch >= 0x7b && ch <= 0x7e)
  );
}

/**
 * Unescapes CommonMark backslash-escaped ASCII punctuation in a link/image destination
 * (e.g. `arch\(1\).png` -> `arch(1).png`) while leaving Windows backslash paths intact.
 */
export function unescapeMarkdownDest(dest: string): string {
  if (!dest || !dest.includes('\\') || isWindowsBackslashPath(dest)) {
    return dest;
  }
  return dest.replace(/\\([!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
}

export function normalizeLinkRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function leadingIndentColumns(ws: string): number {
  let cols = 0;
  for (let i = 0; i < ws.length; i++) {
    if (ws.charCodeAt(i) === 0x09) {
      cols += 4 - (cols % 4);
    } else {
      cols += 1;
    }
  }
  return cols;
}

function stripLeadingIndentColumns(text: string, maxCols: number): string {
  if (maxCols <= 0) return text;
  let cols = 0;
  let idx = 0;
  while (idx < text.length && cols < maxCols) {
    const ch = text.charCodeAt(idx);
    if (ch === 0x20) {
      cols += 1;
      idx += 1;
    } else if (ch === 0x09) {
      const step = 4 - (cols % 4);
      if (cols + step > maxCols) {
        const remaining = cols + step - maxCols;
        return ' '.repeat(remaining) + text.slice(idx + 1);
      }
      cols += step;
      idx += 1;
    } else {
      break;
    }
  }
  return text.slice(idx);
}

function indexLines(doc: string): IndexedLine[] {
  const lines: IndexedLine[] = [];
  let lineStart = 0;
  let index = 0;
  for (let i = 0; i <= doc.length; i++) {
    if (i === doc.length || doc.charCodeAt(i) === 0x0a) {
      const rawEnd = i > lineStart && doc.charCodeAt(i - 1) === 0x0d ? i - 1 : i;
      lines.push({
        index,
        from: lineStart,
        to: rawEnd,
        text: doc.slice(lineStart, rawEnd),
      });
      index += 1;
      lineStart = i + 1;
    }
  }
  return lines;
}

export interface ParsedMarkdownImage {
  alt: string;
  src: string;
  title?: string;
  endIndex: number;
}

/**
 * Parses a Markdown image starting at `startIndex` (`![alt](dest "title")`).
 * Supports `<path with spaces>`, Windows backslash paths with parentheses (`C:\dir\(test)\pic.png`),
 * CommonMark escaped parentheses (`arch\(1\).png`), balanced parentheses in URLs, and optional titles.
 */
export function parseMarkdownImageAt(text: string, startIndex: number): ParsedMarkdownImage | null {
  if (text.charCodeAt(startIndex) !== 0x21 || text.charCodeAt(startIndex + 1) !== 0x5b) {
    return null;
  }

  let pos = startIndex + 2;
  let bracketDepth = 1;
  while (pos < text.length && bracketDepth > 0) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x5b) bracketDepth += 1;
    else if (ch === 0x5d) bracketDepth -= 1;
    pos += 1;
  }
  if (bracketDepth !== 0 || text.charCodeAt(pos) !== 0x28) {
    return null;
  }

  const alt = text.slice(startIndex + 2, pos - 1);
  pos += 1; // skip '('
  while (pos < text.length && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
    pos += 1;
  }
  if (pos >= text.length) return null;

  let src = '';
  let title: string | undefined;

  if (text.charCodeAt(pos) === 0x3c) {
    // Angle-bracket destination: <./dir/my image.png>
    const closeAngle = text.indexOf('>', pos + 1);
    if (closeAngle === -1) return null;
    src = unescapeMarkdownDest(text.slice(pos + 1, closeAngle).trim());
    pos = closeAngle + 1;
    while (pos < text.length && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
      pos += 1;
    }
    const q = text.charCodeAt(pos);
    if (q === 0x22 || q === 0x27) {
      const titleStart = pos + 1;
      pos += 1;
      while (pos < text.length && text.charCodeAt(pos) !== q) {
        if (text.charCodeAt(pos) === 0x5c) pos += 2;
        else pos += 1;
      }
      if (pos >= text.length) return null;
      title = text.slice(titleStart, pos);
      pos += 1;
      while (pos < text.length && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
        pos += 1;
      }
    }
    if (text.charCodeAt(pos) !== 0x29) return null;
  } else {
    // Balanced-paren scan tolerating unencoded spaces and Windows backslash paths (e.g. `C:\dir\(test)\pic.png`)
    const destStart = pos;
    const winBackslash = isWindowsBackslashPath(text.slice(destStart));
    let parenDepth = 0;
    let inQuote = 0;
    while (pos < text.length) {
      const ch = text.charCodeAt(pos);
      if (
        !winBackslash &&
        ch === 0x5c &&
        pos + 1 < text.length &&
        isAsciiPunctuation(text.charCodeAt(pos + 1))
      ) {
        pos += 2;
        continue;
      }
      if (inQuote) {
        if (ch === 0x5c && pos + 1 < text.length) {
          pos += 2;
          continue;
        }
        if (ch === inQuote) inQuote = 0;
      } else if (
        (ch === 0x22 || ch === 0x27) &&
        pos > destStart &&
        (text.charCodeAt(pos - 1) === 0x20 || text.charCodeAt(pos - 1) === 0x09)
      ) {
        // Markdown image titles only begin after whitespace; apostrophes inside filenames stay literal
        inQuote = ch;
      } else if (ch === 0x28) {
        parenDepth += 1;
      } else if (ch === 0x29) {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      }
      pos += 1;
    }
    if (text.charCodeAt(pos) !== 0x29 || inQuote !== 0) return null;
    const rawInside = text.slice(destStart, pos).trim();
    const titleMatch = rawInside.match(/^(.*?)[ \t]+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')$/);
    if (titleMatch) {
      src = unescapeMarkdownDest(titleMatch[1].trim());
      title = titleMatch[2] ?? titleMatch[3];
    } else {
      src = unescapeMarkdownDest(rawInside);
    }
  }

  if (!src) return null;
  return { alt, src, title, endIndex: pos + 1 };
}

export interface ParsedMarkdownRefImage {
  alt: string;
  refLabel: string;
  endIndex: number;
}

/**
 * Parses a reference-style Markdown image starting at `startIndex`:
 * `![alt][ref]`, `![alt][]`, or shortcut `![alt]` (not followed by `(` or `[`).
 */
export function parseMarkdownRefImageAt(
  text: string,
  startIndex: number
): ParsedMarkdownRefImage | null {
  if (text.charCodeAt(startIndex) !== 0x21 || text.charCodeAt(startIndex + 1) !== 0x5b) {
    return null;
  }
  let pos = startIndex + 2;
  let depth = 1;
  while (pos < text.length && depth > 0) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x5b) depth += 1;
    else if (ch === 0x5d) depth -= 1;
    pos += 1;
  }
  if (depth !== 0) return null;
  const alt = text.slice(startIndex + 2, pos - 1);
  if (text.charCodeAt(pos) === 0x28) {
    // Inline image syntax, not reference image
    return null;
  }
  if (text.charCodeAt(pos) === 0x5b) {
    // Full `![alt][ref]` or collapsed `![alt][]`
    let refPos = pos + 1;
    while (refPos < text.length) {
      const ch = text.charCodeAt(refPos);
      if (ch === 0x5c) {
        refPos += 2;
        continue;
      }
      if (ch === 0x5b) return null;
      if (ch === 0x5d) {
        const rawRef = text.slice(pos + 1, refPos);
        const refLabel = rawRef.trim() ? rawRef : alt;
        if (!refLabel.trim()) return null;
        return { alt, refLabel, endIndex: refPos + 1 };
      }
      refPos += 1;
    }
    return null;
  }
  // Shortcut reference image `![alt]`
  if (!alt.trim()) return null;
  return { alt, refLabel: alt, endIndex: pos };
}

function tryScanFrontmatter(doc: string, lines: IndexedLine[]): LivePreviewBlock | null {
  if (lines.length < 3 || lines[0].text.trim() !== '---') return null;
  if (lines[1].text.trim() === '') return null;

  const limit = Math.min(lines.length, MAX_FRONTMATTER_LINES + 2);
  let closeIdx = -1;
  const keys: string[] = [];
  let hasKey = false;

  for (let i = 1; i < limit; i++) {
    const lineText = lines[i].text;
    const trimmed = lineText.trim();
    if (trimmed === '---' || trimmed === '...') {
      closeIdx = i;
      break;
    }
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      // Allow YAML `# comments`, while rejecting ATX H2-H6 Markdown headings before any YAML key
      if (!hasKey && /^#{2,6}[ \t]+\S/.test(lineText)) return null;
      continue;
    }
    const isIndented = /^[ \t]+/.test(lineText);
    const isListItem = /^-[ \t]+/.test(trimmed);
    if (isIndented || isListItem) {
      if (!hasKey) return null;
      continue;
    }
    if (!FRONTMATTER_KEY_RE.test(lineText)) return null;
    hasKey = true;
    const colonIdx = lineText.indexOf(':');
    if (colonIdx > 0) {
      keys.push(lineText.slice(0, colonIdx).trim().replace(/^["']|["']$/g, ''));
    }
  }

  if (closeIdx <= 1 || !hasKey) return null;
  const from = lines[0].from;
  const to = lines[closeIdx].to;
  return {
    kind: 'frontmatter',
    from,
    to,
    startLine: 0,
    endLine: closeIdx,
    raw: doc.slice(from, to),
    meta: { frontmatterKeys: keys },
  };
}

function isTableDelimiterLine(text: string): boolean {
  if (INDENTED_CODE_RE.test(text)) return false;
  return TABLE_DELIM_MULTI_RE.test(text) || TABLE_DELIM_SINGLE_RE.test(text);
}

function countTableCells(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let start = 0;
  let end = trimmed.length;
  if (trimmed.charCodeAt(start) === 0x7c) start += 1;
  if (end > start && trimmed.charCodeAt(end - 1) === 0x7c) {
    // Only strip trailing pipe when it is not escaped by an odd number of backslashes
    let slashes = 0;
    for (let k = end - 2; k >= start && trimmed.charCodeAt(k) === 0x5c; k--) {
      slashes += 1;
    }
    if (slashes % 2 === 0) end -= 1;
  }
  // Reject bare `|` or `||` with no cell content between/beside pipes
  if (start >= end) return 0;
  let cells = 1;
  for (let i = start; i < end; i++) {
    const ch = trimmed.charCodeAt(i);
    if (ch === 0x5c) {
      i += 1;
      continue;
    }
    if (ch === 0x7c) cells += 1;
  }
  return cells;
}

function isPotentialTableRow(text: string): boolean {
  if (INDENTED_CODE_RE.test(text)) return false;
  const trimmed = text.trim();
  if (!trimmed || !trimmed.includes('|') || trimmed === '|') return false;
  if (HR_RE.test(text)) return false;
  if (/^ {0,3}(?:>|`{3,}|~{3,}|#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|\$\$|\\\[)/.test(text)) {
    return false;
  }
  return true;
}

function isSetextHeadingUnderline(
  lines: IndexedLine[],
  index: number,
  prevEndsBlock: boolean
): boolean {
  if (index <= 0 || prevEndsBlock) return false;
  if (!/^ {0,3}-+[ \t]*$/.test(lines[index].text)) return false;
  const prev = lines[index - 1].text.trim();
  if (!prev) return false;
  if (/^(?:>|#{1,6}\s|[-*+]\s|\d+[.)]\s|`{3,}|~{3,}|\$\$)/.test(prev)) return false;
  if (HR_RE.test(prev)) return false;
  return true;
}

/**
 * Pure block-level Markdown scanner for Live Preview.
 * Emits non-overlapping block regions (frontmatter, callout, mermaid, codeblock,
 * mathblock, table, standalone image, and horizontal rule) with exact doc offsets,
 * plus unclosed fence start offset, CommonMark indented code line indices, and
 * document-scoped `[ref]: url` link/image reference definitions.
 */
export function scanLivePreviewDocument(doc: string): LivePreviewScanResult {
  const emptyResult: LivePreviewScanResult = {
    blocks: [],
    unclosedFenceFrom: null,
    indentedCodeLines: new Set<number>(),
    linkDefs: new Map<string, LinkReferenceDef>(),
    linkDefLines: new Set<number>(),
  };
  if (!doc) return emptyResult;

  const lines = indexLines(doc);
  const blocks: LivePreviewBlock[] = [];
  const indentedCodeLines = new Set<number>();
  const linkDefs = new Map<string, LinkReferenceDef>();
  const linkDefLines = new Set<number>();
  const standaloneRefImageCandidates: Array<{
    lineIndex: number;
    from: number;
    to: number;
    raw: string;
    alt: string;
    refLabel: string;
  }> = [];

  let unclosedFenceFrom: number | null = null;
  let inListContext = false;
  let prevWasBlankOrBlock = true;
  let prevWasIndentedCode = false;
  let i = 0;

  const frontmatter = tryScanFrontmatter(doc, lines);
  if (frontmatter) {
    blocks.push(frontmatter);
    i = frontmatter.endLine + 1;
    prevWasBlankOrBlock = true;
  }

  while (i < lines.length) {
    const line = lines[i];
    const text = line.text;
    const trimmed = text.trim();

    if (!trimmed) {
      prevWasBlankOrBlock = true;
      prevWasIndentedCode = false;
      i += 1;
      continue;
    }

    const wsMatch = text.match(/^([ \t]*)/);
    const indentCols = leadingIndentColumns(wsMatch ? wsMatch[1] : '');
    const isListLine = LIST_ITEM_START_RE.test(text);

    // Track CommonMark 4-space indented code lines (outside active list contexts)
    if (!inListContext && indentCols >= 4 && (prevWasBlankOrBlock || prevWasIndentedCode)) {
      indentedCodeLines.add(i);
      prevWasIndentedCode = true;
      prevWasBlankOrBlock = false;
      i += 1;
      continue;
    }
    prevWasIndentedCode = false;

    if (isListLine && (indentCols <= 3 || inListContext)) {
      inListContext = true;
    } else if (indentCols === 0 && !FENCE_OPEN_TOP_RE.test(text)) {
      inListContext = false;
    }

    // 1. Fenced code block or Mermaid diagram (top-level 0-3 spaces OR indented inside a nested list)
    const fenceMatch = text.match(FENCE_OPEN_ANY_RE);
    if (fenceMatch && (indentCols <= 3 || inListContext)) {
      const fence = fenceMatch[2];
      const info = fenceMatch[3] || '';
      const fenceChar = fence[0];
      // CommonMark: backtick info strings cannot contain backticks
      if (fenceChar !== '`' || !info.includes('`')) {
        const closeRe = new RegExp(`^([ \\t]*)${fenceChar}{${fence.length},}[ \\t]*$`);
        let endIdx = lines.length - 1;
        let closed = false;
        for (let j = i + 1; j < lines.length; j++) {
          const closeMatch = lines[j].text.match(closeRe);
          if (closeMatch && leadingIndentColumns(closeMatch[1]) <= indentCols + 3) {
            endIdx = j;
            closed = true;
            break;
          }
        }
        if (closed) {
          const lang = info.trim().split(/\s+/)[0]?.toLowerCase() || '';
          const code = lines
            .slice(i + 1, endIdx)
            .map((l) => (indentCols > 0 ? stripLeadingIndentColumns(l.text, indentCols) : l.text))
            .join('\n');
          const from = line.from;
          const to = lines[endIdx].to;
          blocks.push({
            kind: lang === 'mermaid' ? 'mermaid' : 'codeblock',
            from,
            to,
            startLine: i,
            endLine: endIdx,
            raw: doc.slice(from, to),
            meta: { lang, code, fenceIndent: indentCols > 0 ? indentCols : undefined },
          });
          i = endIdx + 1;
          prevWasBlankOrBlock = true;
          continue;
        }
        // CommonMark: an unclosed fence runs to EOF — leave it and everything inside raw
        unclosedFenceFrom = line.from;
        break;
      }
    }

    // 2. Display math block ($$ ... $$), allowing closing $$ at the end of a non-empty formula line
    if (/^ {0,3}\$\$/.test(text)) {
      const singleMath = text.match(SINGLE_LINE_MATH_RE);
      if (singleMath && singleMath[1].trim().length > 0) {
        blocks.push({
          kind: 'mathblock',
          from: line.from,
          to: line.to,
          startLine: i,
          endLine: i,
          raw: text,
        });
        i += 1;
        prevWasBlankOrBlock = true;
        continue;
      }

      const afterOpen = trimmed.slice(2);
      // Reject single-line `$$a$$ b` or `$$a$$ and $$b$$` instead of entering multiline mode
      if (!afterOpen.includes('$$')) {
        let closeIdx = -1;
        let hasBody = afterOpen.trim().length > 0;
        for (let j = i + 1; j < lines.length; j++) {
          if (FENCE_OPEN_TOP_RE.test(lines[j].text)) {
            break;
          }
          const lt = lines[j].text.trim();
          if (lt.endsWith('$$')) {
            const beforeClose = lt.slice(0, -2).trim();
            if (!beforeClose.includes('$$')) {
              if (beforeClose.length > 0) {
                hasBody = true;
              }
              closeIdx = j;
              break;
            }
          }
          if (lt.length > 0) {
            hasBody = true;
          }
        }
        if (closeIdx > i && hasBody) {
          const from = line.from;
          const to = lines[closeIdx].to;
          blocks.push({
            kind: 'mathblock',
            from,
            to,
            startLine: i,
            endLine: closeIdx,
            raw: doc.slice(from, to),
          });
          i = closeIdx + 1;
          prevWasBlankOrBlock = true;
          continue;
        }
      }
    }

    // 3. GitHub Callout Alert (> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION])
    const alertMatch = text.match(ALERT_START_RE);
    if (alertMatch) {
      let endIdx = i;
      while (endIdx + 1 < lines.length && /^ {0,3}>/.test(lines[endIdx + 1].text)) {
        endIdx += 1;
      }
      const from = line.from;
      const to = lines[endIdx].to;
      blocks.push({
        kind: 'callout',
        from,
        to,
        startLine: i,
        endLine: endIdx,
        raw: doc.slice(from, to),
        meta: { alertType: alertMatch[1].toLowerCase() },
      });
      i = endIdx + 1;
      prevWasBlankOrBlock = true;
      continue;
    }

    // 4. GFM Pipe Table (1+ columns, matching header & delimiter cell counts, clean termination)
    if (
      i + 1 < lines.length &&
      isPotentialTableRow(text) &&
      isTableDelimiterLine(lines[i + 1].text) &&
      countTableCells(text) > 0 &&
      countTableCells(text) === countTableCells(lines[i + 1].text)
    ) {
      let endIdx = i + 1;
      while (endIdx + 1 < lines.length && isPotentialTableRow(lines[endIdx + 1].text)) {
        if (HR_RE.test(lines[endIdx + 1].text)) break;
        endIdx += 1;
      }
      const from = line.from;
      const to = lines[endIdx].to;
      blocks.push({
        kind: 'table',
        from,
        to,
        startLine: i,
        endLine: endIdx,
        raw: doc.slice(from, to),
      });
      i = endIdx + 1;
      prevWasBlankOrBlock = true;
      continue;
    }

    // 5. Standalone Markdown Image line (inline or reference-style; exclude 4-space indented code)
    if (!INDENTED_CODE_RE.test(text)) {
      const trimmedStart = text.search(/\S/);
      if (trimmedStart !== -1 && text.charCodeAt(trimmedStart) === 0x21) {
        const parsedImg = parseMarkdownImageAt(text, trimmedStart);
        if (parsedImg && text.slice(parsedImg.endIndex).trim() === '') {
          blocks.push({
            kind: 'image',
            from: line.from,
            to: line.to,
            startLine: i,
            endLine: i,
            raw: text,
            meta: {
              alt: parsedImg.alt,
              src: parsedImg.src,
              title: parsedImg.title,
            },
          });
          i += 1;
          prevWasBlankOrBlock = true;
          continue;
        }
        const parsedRefImg = parseMarkdownRefImageAt(text, trimmedStart);
        if (parsedRefImg && text.slice(parsedRefImg.endIndex).trim() === '') {
          standaloneRefImageCandidates.push({
            lineIndex: i,
            from: line.from,
            to: line.to,
            raw: text,
            alt: parsedRefImg.alt,
            refLabel: parsedRefImg.refLabel,
          });
        }
      }
    }

    // 6. Horizontal rule (excluding Setext H2 underline, but allowing HR directly after another block)
    const prevEndsBlock = blocks.length > 0 && blocks[blocks.length - 1].endLine === i - 1;
    if (HR_RE.test(text) && !isSetextHeadingUnderline(lines, i, prevEndsBlock)) {
      blocks.push({
        kind: 'hr',
        from: line.from,
        to: line.to,
        startLine: i,
        endLine: i,
        raw: text,
      });
      i += 1;
      prevWasBlankOrBlock = true;
      continue;
    }

    // 7. Reference link/image definition (`[ref]: url "title"`), excluding footnote defs (`[^1]: ...`)
    const refDefMatch = text.match(REF_DEF_RE);
    if (refDefMatch) {
      const norm = normalizeLinkRefLabel(refDefMatch[1]);
      const rawDest = (refDefMatch[2] ?? refDefMatch[3] ?? '').trim();
      const url = unescapeMarkdownDest(rawDest);
      const title = refDefMatch[4] ?? refDefMatch[5] ?? refDefMatch[6];
      if (norm && url && !norm.startsWith('^')) {
        if (!linkDefs.has(norm)) {
          linkDefs.set(norm, { url, title });
        }
        linkDefLines.add(i);
        i += 1;
        prevWasBlankOrBlock = true;
        continue;
      }
    }

    prevWasBlankOrBlock = false;
    i += 1;
  }

  // Promote standalone reference images (`![alt][ref]`) to image blocks once all `[ref]: url` defs are known
  if (linkDefs.size > 0 && standaloneRefImageCandidates.length > 0) {
    let added = false;
    for (const cand of standaloneRefImageCandidates) {
      const def = linkDefs.get(normalizeLinkRefLabel(cand.refLabel));
      if (!def) continue;
      blocks.push({
        kind: 'image',
        from: cand.from,
        to: cand.to,
        startLine: cand.lineIndex,
        endLine: cand.lineIndex,
        raw: cand.raw,
        meta: {
          alt: cand.alt,
          src: def.url,
          title: def.title,
        },
      });
      added = true;
    }
    if (added) {
      blocks.sort((a, b) => a.from - b.from);
    }
  }

  return { blocks, unclosedFenceFrom, indentedCodeLines, linkDefs, linkDefLines };
}

export function scanLivePreviewBlocks(doc: string): LivePreviewBlock[] {
  return scanLivePreviewDocument(doc).blocks;
}

function slugifyHeadingText(text: string): string {
  const clean = text
    .toLowerCase()
    .trim()
    .replace(/[\s]+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '');
  return clean || 'section';
}

function stripInlineMarkdownForHeading(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/(\*{1,3}|_{1,3}|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/\\([!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolves an intra-document `#heading` hash to a zero-based line number in `doc`,
 * matching Folio's `markdown.ts` heading slugification and duplicate suffixing rules
 * while skipping headings inside frontmatter, code fences, math blocks, and indented code.
 */
export function findHeadingLineForHash(doc: string, rawHash: string): number | null {
  const cleanedRaw = rawHash.replace(/^#/, '').trim();
  if (!cleanedRaw || !doc) return null;

  let decoded = cleanedRaw;
  try {
    decoded = decodeURIComponent(cleanedRaw);
  } catch {
    // Keep raw hash if percent-encoding is malformed
  }
  const targetExact = decoded.toLowerCase();
  const targetSlug = slugifyHeadingText(decoded);

  const scan = scanLivePreviewDocument(doc);
  const lines = indexLines(doc);
  const slugCounter = new Map<string, number>();

  for (const line of lines) {
    if (scan.unclosedFenceFrom !== null && line.from >= scan.unclosedFenceFrom) break;
    if (scan.indentedCodeLines.has(line.index)) continue;

    // Skip lines inside frontmatter, code/mermaid fences, math blocks, or tables
    let inSkipBlock = false;
    for (const b of scan.blocks) {
      if (line.index >= b.startLine && line.index <= b.endLine) {
        if (b.kind !== 'callout') {
          inSkipBlock = true;
        }
        break;
      }
      if (b.startLine > line.index) break;
    }
    if (inSkipBlock) continue;

    const m = line.text.match(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/);
    if (!m) continue;
    const plain = stripInlineMarkdownForHeading(m[1]);
    if (!plain) continue;

    const baseSlug = slugifyHeadingText(plain);
    let suffix = slugCounter.get(baseSlug) || 0;
    let id = baseSlug;
    while (slugCounter.has(id)) {
      id = `${baseSlug}-${++suffix}`;
    }
    slugCounter.set(baseSlug, Math.max(1, suffix));
    slugCounter.set(id, 1);

    if (id.toLowerCase() === targetExact || id.toLowerCase() === targetSlug) {
      return line.index;
    }
  }
  return null;
}

export interface SelectionRangeLike {
  from: number;
  to: number;
}

/**
 * Returns true if any selection range touches or overlaps [from, to] (inclusive on both ends).
 */
export function selectionOverlapsRange(
  ranges: readonly SelectionRangeLike[],
  from: number,
  to: number
): boolean {
  for (const r of ranges) {
    if (r.from <= to && r.to >= from) {
      return true;
    }
  }
  return false;
}

export interface LiveFindMatch {
  from: number;
  to: number;
}

/**
 * Case-insensitive substring matcher returning exact UTF-16 offsets in `docText`.
 * Runs an escaped RegExp directly on `docText` so Unicode case-folding expansions
 * (e.g. Turkish U+0130) never shift match offsets out of document bounds.
 */
export function collectTextMatches(docText: string, rawQuery: string): LiveFindMatch[] {
  const q = rawQuery.trim();
  if (!q) return [];
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped, 'gi');
  const matches: LiveFindMatch[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(docText)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    const from = match.index;
    const to = Math.min(docText.length, from + match[0].length);
    if (to > from) {
      matches.push({ from, to });
    }
  }
  return matches;
}
