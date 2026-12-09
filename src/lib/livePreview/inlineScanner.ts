import { parseMarkdownImageAt } from './blockScanner';

export type InlineTokenKind =
  | 'code'
  | 'bolditalic'
  | 'bold'
  | 'italic'
  | 'strike'
  | 'math'
  | 'link'
  | 'image';

export interface LivePreviewInlineToken {
  kind: InlineTokenKind;
  /** Document offset of token start (inclusive). */
  from: number;
  /** Document offset of token end (exclusive). */
  to: number;
  /** Document offset where visible content starts (after opening delimiter). */
  contentFrom: number;
  /** Document offset where visible content ends (before closing delimiter). */
  contentTo: number;
  /** Extra payload for link/image/math tokens. */
  url?: string;
  alt?: string;
  title?: string;
  formula?: string;
}

export interface LivePreviewLineScan {
  lineKind: 'heading' | 'task' | 'bullet' | 'ordered' | 'blockquote' | 'paragraph';
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  headingMarkerFrom?: number;
  headingMarkerTo?: number;
  task?: {
    markerFrom: number;
    markerTo: number;
    bracketPos: number;
    checked: boolean;
  };
  bullet?: {
    markerFrom: number;
    markerTo: number;
  };
  ordered?: {
    markerFrom: number;
    markerTo: number;
  };
  blockquote?: {
    markerFrom: number;
    markerTo: number;
  };
  tokens: LivePreviewInlineToken[];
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

function isWordChar(c: number): boolean {
  return isAsciiAlnum(c) || c === 0x5f;
}

function findClosingBackticks(text: string, openPos: number): { closeStart: number; closeEnd: number } | null {
  let runEnd = openPos;
  while (runEnd < text.length && text.charCodeAt(runEnd) === 0x60) runEnd += 1;
  const runLen = runEnd - openPos;
  let pos = runEnd;
  while (pos < text.length) {
    if (text.charCodeAt(pos) === 0x60) {
      let end = pos;
      while (end < text.length && text.charCodeAt(end) === 0x60) end += 1;
      if (end - pos === runLen) {
        return { closeStart: pos, closeEnd: end };
      }
      pos = end;
      continue;
    }
    pos += 1;
  }
  return null;
}

/**
 * Mirrors Folio's `markdown.ts` inline `$...$` math guard so shell variables
 * (`$HOME/$USER`, `$PATH:$HOME`) and currency (`$100`) are never falsely rendered as math.
 */
function findInlineMath(text: string, start: number): { end: number; formula: string } | null {
  if (text.charCodeAt(start) !== 0x24) return null;
  if (start + 1 >= text.length || text.charCodeAt(start + 1) === 0x24) return null;
  if (start > 0) {
    const beforeOpen = text.charCodeAt(start - 1);
    if (isAsciiAlnum(beforeOpen) || beforeOpen === 0x24) return null;
  }
  const afterOpen = text.charCodeAt(start + 1);
  if (afterOpen === 0x20 || afterOpen === 0x09) return null;

  let pos = start + 1;
  while (pos < text.length) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      const codeClose = findClosingBackticks(text, pos);
      if (codeClose) {
        pos = codeClose.closeEnd;
        continue;
      }
      return null;
    }
    if (ch === 0x24) {
      const beforeClose = text.charCodeAt(pos - 1);
      const afterClose = pos + 1 < text.length ? text.charCodeAt(pos + 1) : 0;
      if (beforeClose === 0x20 || beforeClose === 0x09) return null;
      if (afterClose === 0x24 || isAsciiDigit(afterClose)) return null;
      const prevChar = pos - 1 > start ? text.charCodeAt(pos - 1) : 0;
      if (
        (prevChar === 0x2f || prevChar === 0x5c || prevChar === 0x3a) &&
        isAsciiLetterOrUnderscore(afterClose)
      ) {
        return null;
      }
      const formula = text.slice(start + 1, pos).trim();
      if (!formula) return null;
      return { end: pos + 1, formula };
    }
    pos += 1;
  }
  return null;
}

function parseInlineLinkAt(
  text: string,
  start: number
): { labelFrom: number; labelTo: number; url: string; end: number } | null {
  if (text.charCodeAt(start) !== 0x5b) return null;
  let pos = start + 1;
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
  if (depth !== 0 || text.charCodeAt(pos) !== 0x28) return null;
  const labelFrom = start + 1;
  const labelTo = pos - 1;
  if (labelTo <= labelFrom) return null;

  pos += 1; // skip '('
  while (pos < text.length && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
    pos += 1;
  }
  const destStart = pos;
  let url = '';
  if (text.charCodeAt(pos) === 0x3c) {
    const closeAngle = text.indexOf('>', pos + 1);
    if (closeAngle === -1) return null;
    url = text.slice(pos + 1, closeAngle).trim();
    pos = closeAngle + 1;
  } else {
    let parenDepth = 0;
    while (pos < text.length) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x5c) {
        pos += 2;
        continue;
      }
      if (ch === 0x28) parenDepth += 1;
      else if (ch === 0x29) {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if ((ch === 0x20 || ch === 0x09) && parenDepth === 0) {
        break;
      }
      pos += 1;
    }
    url = text.slice(destStart, pos).trim();
  }
  if (!url) return null;

  // Skip optional title before ')'
  while (pos < text.length && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
    pos += 1;
  }
  const q = text.charCodeAt(pos);
  if (q === 0x22 || q === 0x27) {
    pos += 1;
    while (pos < text.length && text.charCodeAt(pos) !== q) {
      if (text.charCodeAt(pos) === 0x5c) pos += 2;
      else pos += 1;
    }
    if (pos >= text.length) return null;
    pos += 1;
    while (pos < text.length && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
      pos += 1;
    }
  }
  if (text.charCodeAt(pos) !== 0x29) return null;
  return { labelFrom, labelTo, url, end: pos + 1 };
}

function findDelimitedSpan(
  text: string,
  start: number,
  delim: string,
  wordBoundaryForUnderscore: boolean
): number {
  const len = delim.length;
  if (start + len >= text.length) return -1;
  // Opening delimiter cannot be followed immediately by whitespace or the same delimiter char
  const firstInner = text.charCodeAt(start + len);
  if (firstInner === 0x20 || firstInner === 0x09 || firstInner === delim.charCodeAt(0)) {
    return -1;
  }
  if (wordBoundaryForUnderscore && start > 0 && isWordChar(text.charCodeAt(start - 1))) {
    return -1;
  }

  let pos = start + len;
  while (pos <= text.length - len) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      const codeClose = findClosingBackticks(text, pos);
      if (codeClose) {
        pos = codeClose.closeEnd;
        continue;
      }
    }
    if (text.startsWith(delim, pos)) {
      // Avoid closing single `*`/`_` against a longer run like `**` or `__`
      const delimCode = delim.charCodeAt(0);
      const isLongerRun =
        len === 1 &&
        ((pos > start + len && text.charCodeAt(pos - 1) === delimCode) ||
          (pos + 1 < text.length && text.charCodeAt(pos + 1) === delimCode));
      if (!isLongerRun) {
        const beforeClose = text.charCodeAt(pos - 1);
        if (beforeClose !== 0x20 && beforeClose !== 0x09) {
          const afterClose = pos + len < text.length ? text.charCodeAt(pos + len) : 0;
          if (!wordBoundaryForUnderscore || !isWordChar(afterClose)) {
            return pos;
          }
        }
      }
    }
    pos += 1;
  }
  return -1;
}

/**
 * Pure single-line scanner for Live Preview line prefixes and inline tokens.
 * Emits non-overlapping tokens sorted in ascending document order.
 */
export function scanInlineLine(lineText: string, lineFrom: number): LivePreviewLineScan {
  let scanStart = 0;

  const result: LivePreviewLineScan = {
    lineKind: 'paragraph',
    tokens: [],
  };

  // 1. Line-level prefix structure
  const headingMatch = lineText.match(/^( {0,3})(#{1,6})([ \t]+)/);
  if (headingMatch) {
    result.lineKind = 'heading';
    result.headingLevel = headingMatch[2].length as 1 | 2 | 3 | 4 | 5 | 6;
    result.headingMarkerFrom = lineFrom + headingMatch[1].length;
    result.headingMarkerTo = lineFrom + headingMatch[0].length;
    scanStart = headingMatch[0].length;
  } else {
    const taskMatch = lineText.match(/^([ \t]*)([-*+][ \t]+)\[([ xX])\]([ \t]+)/);
    if (taskMatch) {
      result.lineKind = 'task';
      const markerStart = taskMatch[1].length;
      const bracketPos = markerStart + taskMatch[2].length + 1;
      result.task = {
        markerFrom: lineFrom + markerStart,
        markerTo: lineFrom + taskMatch[0].length,
        bracketPos: lineFrom + bracketPos,
        checked: taskMatch[3].toLowerCase() === 'x',
      };
      scanStart = taskMatch[0].length;
    } else {
      const bulletMatch = lineText.match(/^([ \t]*)([-*+])([ \t]+)/);
      if (bulletMatch) {
        result.lineKind = 'bullet';
        result.bullet = {
          markerFrom: lineFrom + bulletMatch[1].length,
          markerTo: lineFrom + bulletMatch[1].length + bulletMatch[2].length,
        };
        scanStart = bulletMatch[0].length;
      } else {
        const orderedMatch = lineText.match(/^([ \t]*)(\d+[.)])([ \t]+)/);
        if (orderedMatch) {
          result.lineKind = 'ordered';
          result.ordered = {
            markerFrom: lineFrom + orderedMatch[1].length,
            markerTo: lineFrom + orderedMatch[1].length + orderedMatch[2].length,
          };
          scanStart = orderedMatch[0].length;
        } else {
          const quoteMatch = lineText.match(/^( {0,3}>[ \t]?)/);
          if (quoteMatch) {
            result.lineKind = 'blockquote';
            result.blockquote = {
              markerFrom: lineFrom,
              markerTo: lineFrom + quoteMatch[0].length,
            };
            scanStart = quoteMatch[0].length;
          }
        }
      }
    }
  }

  // 2. Inline tokens from `scanStart` to end of line
  let pos = scanStart;
  while (pos < lineText.length) {
    const ch = lineText.charCodeAt(pos);

    // Backslash escape
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }

    // Inline code span (`...`)
    if (ch === 0x60) {
      const close = findClosingBackticks(lineText, pos);
      if (close) {
        let openEnd = pos;
        while (openEnd < close.closeStart && lineText.charCodeAt(openEnd) === 0x60) openEnd += 1;
        result.tokens.push({
          kind: 'code',
          from: lineFrom + pos,
          to: lineFrom + close.closeEnd,
          contentFrom: lineFrom + openEnd,
          contentTo: lineFrom + close.closeStart,
        });
        pos = close.closeEnd;
        continue;
      }
    }

    // Inline image (![alt](src))
    if (ch === 0x21 && lineText.charCodeAt(pos + 1) === 0x5b) {
      const img = parseMarkdownImageAt(lineText, pos);
      if (img) {
        result.tokens.push({
          kind: 'image',
          from: lineFrom + pos,
          to: lineFrom + img.endIndex,
          contentFrom: lineFrom + pos,
          contentTo: lineFrom + img.endIndex,
          alt: img.alt,
          url: img.src,
          title: img.title,
        });
        pos = img.endIndex;
        continue;
      }
    }

    // Inline link ([label](url))
    if (ch === 0x5b) {
      const link = parseInlineLinkAt(lineText, pos);
      if (link) {
        result.tokens.push({
          kind: 'link',
          from: lineFrom + pos,
          to: lineFrom + link.end,
          contentFrom: lineFrom + link.labelFrom,
          contentTo: lineFrom + link.labelTo,
          url: link.url,
        });
        pos = link.end;
        continue;
      }
    }

    // Inline math ($...$)
    if (ch === 0x24) {
      const math = findInlineMath(lineText, pos);
      if (math) {
        result.tokens.push({
          kind: 'math',
          from: lineFrom + pos,
          to: lineFrom + math.end,
          contentFrom: lineFrom + pos + 1,
          contentTo: lineFrom + math.end - 1,
          formula: math.formula,
        });
        pos = math.end;
        continue;
      }
    }

    // Strikethrough (~~...~~)
    if (ch === 0x7e && lineText.charCodeAt(pos + 1) === 0x7e) {
      const closePos = findDelimitedSpan(lineText, pos, '~~', false);
      if (closePos !== -1) {
        result.tokens.push({
          kind: 'strike',
          from: lineFrom + pos,
          to: lineFrom + closePos + 2,
          contentFrom: lineFrom + pos + 2,
          contentTo: lineFrom + closePos,
        });
        pos = closePos + 2;
        continue;
      }
    }

    // Emphasis: ***, **, *, ___, __, _
    if (ch === 0x2a || ch === 0x5f) {
      const sym = ch === 0x2a ? '*' : '_';
      const isUnderscore = ch === 0x5f;
      if (lineText.startsWith(sym + sym + sym, pos)) {
        const closePos = findDelimitedSpan(lineText, pos, sym + sym + sym, isUnderscore);
        if (closePos !== -1) {
          result.tokens.push({
            kind: 'bolditalic',
            from: lineFrom + pos,
            to: lineFrom + closePos + 3,
            contentFrom: lineFrom + pos + 3,
            contentTo: lineFrom + closePos,
          });
          pos = closePos + 3;
          continue;
        }
      }
      if (lineText.startsWith(sym + sym, pos)) {
        const closePos = findDelimitedSpan(lineText, pos, sym + sym, isUnderscore);
        if (closePos !== -1) {
          result.tokens.push({
            kind: 'bold',
            from: lineFrom + pos,
            to: lineFrom + closePos + 2,
            contentFrom: lineFrom + pos + 2,
            contentTo: lineFrom + closePos,
          });
          pos = closePos + 2;
          continue;
        }
      }
      const closePos = findDelimitedSpan(lineText, pos, sym, isUnderscore);
      if (closePos !== -1) {
        result.tokens.push({
          kind: 'italic',
          from: lineFrom + pos,
          to: lineFrom + closePos + 1,
          contentFrom: lineFrom + pos + 1,
          contentTo: lineFrom + closePos,
        });
        pos = closePos + 1;
        continue;
      }
    }

    pos += 1;
  }

  return result;
}
