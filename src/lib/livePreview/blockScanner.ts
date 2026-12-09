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

interface IndexedLine {
  index: number;
  from: number;
  to: number;
  text: string;
}

const ALERT_START_RE = /^ {0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+.*)?$/i;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const INDENTED_CODE_RE = /^(?: {4}|\t)/;
const TABLE_DELIM_MULTI_RE = /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/;
const TABLE_DELIM_SINGLE_RE = /^ {0,3}\|[ \t]*:?-{1,}:?[ \t]*\|[ \t]*$/;
const SINGLE_LINE_MATH_RE = /^ {0,3}\$\$((?:(?!\$\$).)+)\$\$[ \t]*$/;
const HR_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FRONTMATTER_KEY_RE = /^[^\s:#][^:]*:\s*(?:.*)?$/;
const MAX_FRONTMATTER_LINES = 80;

export interface LivePreviewScanResult {
  blocks: LivePreviewBlock[];
  /** Start offset of an unclosed fenced code block extending to EOF (CommonMark), or null. */
  unclosedFenceFrom: number | null;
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
 * Supports `<path with spaces>`, balanced parentheses in URLs, and optional titles.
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
    src = text.slice(pos + 1, closeAngle).trim();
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
    // Balanced-paren scan tolerating unencoded spaces in local Windows filenames (e.g. `arch (1).png "Title"`)
    const destStart = pos;
    let parenDepth = 0;
    let inQuote = 0;
    while (pos < text.length) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x5c) {
        pos += 2;
        continue;
      }
      if (inQuote) {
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
      src = titleMatch[1].trim();
      title = titleMatch[2] ?? titleMatch[3];
    } else {
      src = rawInside;
    }
  }

  if (!src) return null;
  return { alt, src, title, endIndex: pos + 1 };
}

function tryScanFrontmatter(doc: string, lines: IndexedLine[]): LivePreviewBlock | null {
  if (lines.length < 3 || lines[0].text.trim() !== '---') return null;
  if (lines[1].text.trim() === '') return null;

  const limit = Math.min(lines.length, MAX_FRONTMATTER_LINES + 2);
  let closeIdx = -1;
  const keys: string[] = [];
  let hasKey = false;

  for (let i = 1; i < limit; i++) {
    const trimmed = lines[i].text.trim();
    if (trimmed === '---' || trimmed === '...') {
      closeIdx = i;
      break;
    }
    if (/^#{1,6}\s/.test(trimmed)) return null;
    if (!trimmed || trimmed.startsWith('#')) continue;
    const isIndented = /^[ \t]+/.test(lines[i].text);
    const isListItem = /^-\s+/.test(trimmed);
    if (!isIndented && !isListItem) {
      if (!FRONTMATTER_KEY_RE.test(lines[i].text)) return null;
      hasKey = true;
      const colonIdx = lines[i].text.indexOf(':');
      if (colonIdx > 0) {
        keys.push(lines[i].text.slice(0, colonIdx).trim());
      }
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
  if (!trimmed || !trimmed.includes('|')) return false;
  if (/^ {0,3}(?:>|`{3,}|~{3,}|#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t])/.test(text)) return false;
  return true;
}

function isSetextHeadingUnderline(lines: IndexedLine[], index: number): boolean {
  if (index <= 0) return false;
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
 * plus any unclosed fence start offset extending to EOF per CommonMark.
 */
export function scanLivePreviewDocument(doc: string): LivePreviewScanResult {
  if (!doc) return { blocks: [], unclosedFenceFrom: null };
  const lines = indexLines(doc);
  const blocks: LivePreviewBlock[] = [];
  let unclosedFenceFrom: number | null = null;
  let i = 0;

  const frontmatter = tryScanFrontmatter(doc, lines);
  if (frontmatter) {
    blocks.push(frontmatter);
    i = frontmatter.endLine + 1;
  }

  while (i < lines.length) {
    const line = lines[i];
    const text = line.text;

    // 1. Fenced code block or Mermaid diagram
    const fenceMatch = text.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const info = fenceMatch[2] || '';
      const fenceChar = fence[0];
      // CommonMark: backtick info strings cannot contain backticks
      if (fenceChar !== '`' || !info.includes('`')) {
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fence.length},}[ \\t]*$`);
        let endIdx = lines.length - 1;
        let closed = false;
        for (let j = i + 1; j < lines.length; j++) {
          if (closeRe.test(lines[j].text)) {
            endIdx = j;
            closed = true;
            break;
          }
        }
        if (closed) {
          const lang = info.trim().split(/\s+/)[0]?.toLowerCase() || '';
          const code = lines
            .slice(i + 1, endIdx)
            .map((l) => l.text)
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
            meta: { lang, code },
          });
          i = endIdx + 1;
          continue;
        }
        // CommonMark: an unclosed fence runs to EOF — leave it and everything inside raw
        unclosedFenceFrom = line.from;
        break;
      }
    }

    // 2. Display math block ($$ ... $$)
    if (/^ {0,3}\$\$[ \t]*$/.test(text)) {
      let closeIdx = -1;
      let hasBody = false;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^ {0,3}\$\$[ \t]*$/.test(lines[j].text)) {
          closeIdx = j;
          break;
        }
        // Never scan past a fenced code block opening when seeking closing $$
        if (FENCE_OPEN_RE.test(lines[j].text)) {
          break;
        }
        if (lines[j].text.trim().length > 0) {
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
        continue;
      }
    } else {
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
        continue;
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
      continue;
    }

    // 4. GFM Pipe Table (header and delimiter column counts must match markdown-it rules)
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
      continue;
    }

    // 5. Standalone Markdown Image line (exclude 4-space/tab indented code lines)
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
          continue;
        }
      }
    }

    // 6. Horizontal rule (excluding Setext H2 underline)
    if (HR_RE.test(text) && !isSetextHeadingUnderline(lines, i)) {
      blocks.push({
        kind: 'hr',
        from: line.from,
        to: line.to,
        startLine: i,
        endLine: i,
        raw: text,
      });
      i += 1;
      continue;
    }

    i += 1;
  }

  return { blocks, unclosedFenceFrom };
}

export function scanLivePreviewBlocks(doc: string): LivePreviewBlock[] {
  return scanLivePreviewDocument(doc).blocks;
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
