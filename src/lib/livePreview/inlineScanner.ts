import {
  isAsciiPunctuation,
  isWindowsBackslashPath,
  normalizeLinkRefLabel,
  parseMarkdownImageAt,
  parseMarkdownRefImageAt,
  unescapeMarkdownDest,
  type LinkReferenceDef,
} from './blockScanner';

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
  /** Enclosing link href when an image is rendered inside a linked badge (`[![Badge](img)](url)`). */
  linkHref?: string;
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
    depth: number;
  };
  tokens: LivePreviewInlineToken[];
}

export interface ScanInlineLineOptions {
  /** Explicitly tells the scanner whether this line is a CommonMark 4-space indented code line. */
  isIndentedCode?: boolean;
  /** Explicitly marks `[ref]: url` reference definition lines so they stay unformatted raw syntax. */
  isLinkDefLine?: boolean;
}

const UNICODE_WORD_RE = /[\p{L}\p{N}_]/u;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const INDENTED_CODE_RE = /^(?: {4}|\t)/;
const MAX_INLINE_DEPTH = 6;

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
 * Unicode-aware word character check (`\p{L}\p{N}_`) so CJK identifiers like `变量_foo_值`
 * respect CommonMark intraword underscore boundaries and are never italicized.
 */
function isWordCharAt(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  const ch = text.charCodeAt(index);
  if (ch < 0x80) {
    return isAsciiAlnum(ch) || ch === 0x5f;
  }
  const cp = text.codePointAt(index);
  if (cp === undefined) return false;
  if (cp >= 0xdc00 && cp <= 0xdfff && index > 0) {
    const fullCp = text.codePointAt(index - 1);
    if (fullCp !== undefined) return UNICODE_WORD_RE.test(String.fromCodePoint(fullCp));
  }
  return UNICODE_WORD_RE.test(String.fromCodePoint(cp));
}

function findClosingBackticks(
  text: string,
  openPos: number,
  endLimit: number
): { closeStart: number; closeEnd: number } | null {
  let runEnd = openPos;
  while (runEnd < endLimit && text.charCodeAt(runEnd) === 0x60) runEnd += 1;
  const runLen = runEnd - openPos;
  let pos = runEnd;
  while (pos < endLimit) {
    if (text.charCodeAt(pos) === 0x60) {
      let end = pos;
      while (end < endLimit && text.charCodeAt(end) === 0x60) end += 1;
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
 * Mirrors and tightens Folio's inline `$...$` math guard so shell variables
 * (`$HOME/$USER`, `"$HOME" and "$USER"`, `$HOME/$USER,$x^2$`) and currency
 * (`$100`, `$50 ($USD)`, `售价$100，公式为$x^2$`) are never falsely rendered as math,
 * while preserving real math including `$i$th`, `$n$th`, `$a$,$b$`, and `$f'$th`.
 */
function findInlineMath(
  text: string,
  start: number,
  endLimit: number
): { end: number; formula: string } | null {
  if (text.charCodeAt(start) !== 0x24) return null;
  if (start + 1 >= endLimit || text.charCodeAt(start + 1) === 0x24) return null;
  if (start > 0) {
    const beforeOpen = text.charCodeAt(start - 1);
    if (isAsciiAlnum(beforeOpen) || beforeOpen === 0x24) return null;
  }
  const afterOpen = text.charCodeAt(start + 1);
  if (afterOpen === 0x20 || afterOpen === 0x09) return null;

  let pos = start + 1;
  while (pos < endLimit) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      const codeClose = findClosingBackticks(text, pos, endLimit);
      if (codeClose) {
        pos = codeClose.closeEnd;
        continue;
      }
      return null;
    }
    if (ch === 0x24) {
      const beforeClose = text.charCodeAt(pos - 1);
      const afterClose = pos + 1 < endLimit ? text.charCodeAt(pos + 1) : 0;
      if (beforeClose === 0x20 || beforeClose === 0x09) return null;
      if (afterClose === 0x24 || isAsciiDigit(afterClose)) return null;

      const startsNextToken =
        isAsciiLetterOrUnderscore(afterClose) || afterClose === 0x5c || isAsciiDigit(afterClose);

      // Reject closing `$` that is actually opening the next `$VAR`, `($USD)`, `"$USER"`, or `,$x^2$`
      if (
        startsNextToken &&
        (beforeClose === 0x2f || // /
          beforeClose === 0x5c || // \
          beforeClose === 0x3a || // :
          beforeClose === 0x2c || // ,
          beforeClose === 0x3b || // ;
          beforeClose === 0x28 || // (
          beforeClose === 0x5b || // [
          beforeClose === 0x7b || // {
          beforeClose === 0x22) // "
      ) {
        return null;
      }

      // Reject `'$HOME' and '$USER'` without breaking derivative primes like `$f'$th`
      if (
        startsNextToken &&
        beforeClose === 0x27 &&
        pos - 2 >= start &&
        (text.charCodeAt(pos - 2) === 0x20 || text.charCodeAt(pos - 2) === 0x09)
      ) {
        return null;
      }

      // Reject currency/prose ending with CJK directly before a real `$x^2$` formula (`售价$100，公式为$x^2$`)
      if (startsNextToken && beforeClose >= 0x80 && CJK_CHAR_RE.test(text[pos - 1])) {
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
  start: number,
  endLimit: number
): { labelFrom: number; labelTo: number; url: string; end: number } | null {
  if (text.charCodeAt(start) !== 0x5b) return null;
  let pos = start + 1;
  let depth = 1;
  while (pos < endLimit && depth > 0) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      const codeClose = findClosingBackticks(text, pos, endLimit);
      if (codeClose) {
        pos = codeClose.closeEnd;
        continue;
      }
    }
    if (ch === 0x5b) depth += 1;
    else if (ch === 0x5d) depth -= 1;
    pos += 1;
  }
  if (depth !== 0 || pos >= endLimit || text.charCodeAt(pos) !== 0x28) return null;
  const labelFrom = start + 1;
  const labelTo = pos - 1;
  if (labelTo <= labelFrom) return null;

  pos += 1; // skip '('
  while (pos < endLimit && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
    pos += 1;
  }
  const destStart = pos;
  let url = '';
  if (pos < endLimit && text.charCodeAt(pos) === 0x3c) {
    const closeAngle = text.indexOf('>', pos + 1);
    if (closeAngle === -1 || closeAngle >= endLimit) return null;
    url = unescapeMarkdownDest(text.slice(pos + 1, closeAngle).trim());
    pos = closeAngle + 1;
  } else {
    const winBackslash = isWindowsBackslashPath(text.slice(destStart, endLimit));
    let parenDepth = 0;
    while (pos < endLimit) {
      const ch = text.charCodeAt(pos);
      if (
        !winBackslash &&
        ch === 0x5c &&
        pos + 1 < endLimit &&
        isAsciiPunctuation(text.charCodeAt(pos + 1))
      ) {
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
    url = unescapeMarkdownDest(text.slice(destStart, pos).trim());
  }
  if (!url) return null;

  // Skip optional title before ')'
  while (pos < endLimit && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
    pos += 1;
  }
  const q = pos < endLimit ? text.charCodeAt(pos) : 0;
  if (q === 0x22 || q === 0x27) {
    pos += 1;
    while (pos < endLimit && text.charCodeAt(pos) !== q) {
      if (text.charCodeAt(pos) === 0x5c) pos += 2;
      else pos += 1;
    }
    if (pos >= endLimit) return null;
    pos += 1;
    while (pos < endLimit && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09)) {
      pos += 1;
    }
  }
  if (pos >= endLimit || text.charCodeAt(pos) !== 0x29) return null;
  return { labelFrom, labelTo, url, end: pos + 1 };
}

function parseReferenceLinkAt(
  text: string,
  start: number,
  endLimit: number,
  linkDefs: ReadonlyMap<string, LinkReferenceDef>
): { labelFrom: number; labelTo: number; url: string; end: number } | null {
  if (text.charCodeAt(start) !== 0x5b || linkDefs.size === 0) return null;
  let pos = start + 1;
  let depth = 1;
  while (pos < endLimit && depth > 0) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      const codeClose = findClosingBackticks(text, pos, endLimit);
      if (codeClose) {
        pos = codeClose.closeEnd;
        continue;
      }
    }
    if (ch === 0x5b) depth += 1;
    else if (ch === 0x5d) depth -= 1;
    pos += 1;
  }
  if (depth !== 0) return null;
  const labelFrom = start + 1;
  const labelTo = pos - 1;
  if (labelTo <= labelFrom) return null;

  const nextCh = pos < endLimit ? text.charCodeAt(pos) : 0;
  // Never mis-parse `[ref]: url` definition or inline `[label](url)` as a reference link
  if (nextCh === 0x28 || nextCh === 0x3a) return null;

  const labelText = text.slice(labelFrom, labelTo);
  if (nextCh === 0x5b) {
    let refPos = pos + 1;
    while (refPos < endLimit) {
      const ch = text.charCodeAt(refPos);
      if (ch === 0x5c) {
        refPos += 2;
        continue;
      }
      if (ch === 0x5b) return null;
      if (ch === 0x5d) {
        const rawRef = text.slice(pos + 1, refPos);
        const lookupKey = normalizeLinkRefLabel(rawRef.trim() ? rawRef : labelText);
        const def = linkDefs.get(lookupKey);
        if (!def) return null;
        return { labelFrom, labelTo, url: def.url, end: refPos + 1 };
      }
      refPos += 1;
    }
    return null;
  }

  // Shortcut reference link `[label]`
  const def = linkDefs.get(normalizeLinkRefLabel(labelText));
  if (!def) return null;
  return { labelFrom, labelTo, url: def.url, end: pos };
}

function hasUnmatchedInnerOpener(
  text: string,
  from: number,
  to: number,
  sym: '*' | '_',
  targetLen: 1 | 2
): boolean {
  const symCode = sym.charCodeAt(0);
  let openCount = 0;
  let pos = from;
  while (pos < to) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      const close = findClosingBackticks(text, pos, to);
      if (close) {
        pos = close.closeEnd;
        continue;
      }
    }
    if (ch === symCode) {
      let runEnd = pos;
      while (runEnd < to && text.charCodeAt(runEnd) === symCode) runEnd += 1;
      if (runEnd - pos === targetLen) {
        const prevCh = pos > from ? text.charCodeAt(pos - 1) : 0x20;
        const nextCh = runEnd < to ? text.charCodeAt(runEnd) : 0x20;
        const canOpen = nextCh !== 0x20 && nextCh !== 0x09;
        const canClose = prevCh !== 0x20 && prevCh !== 0x09;
        if (openCount > 0 && canClose) {
          openCount -= 1;
        } else if (canOpen) {
          openCount += 1;
        }
      }
      pos = runEnd;
      continue;
    }
    pos += 1;
  }
  return openCount > 0;
}

function findDelimitedSpan(
  text: string,
  start: number,
  endLimit: number,
  delim: string,
  wordBoundaryForUnderscore: boolean,
  options?: { allowOpeningSameChar?: boolean; minClosePos?: number; linkDefs?: ReadonlyMap<string, LinkReferenceDef> }
): number {
  const len = delim.length;
  if (start + len >= endLimit) return -1;
  const delimCode = delim.charCodeAt(0);
  // Opening delimiter cannot be followed immediately by whitespace (or same delimiter unless splitting `***`)
  const firstInner = text.charCodeAt(start + len);
  if (firstInner === 0x20 || firstInner === 0x09) return -1;
  if (!options?.allowOpeningSameChar && firstInner === delimCode) {
    return -1;
  }
  if (wordBoundaryForUnderscore && start > 0 && isWordCharAt(text, start - 1)) {
    return -1;
  }

  const isStarOrUnderscore = delimCode === 0x2a || delimCode === 0x5f;
  const minClose = options?.minClosePos ?? start + len + 1;
  let pos = start + len;

  while (pos <= endLimit - len) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }
    if (ch === 0x60) {
      const codeClose = findClosingBackticks(text, pos, endLimit);
      if (codeClose) {
        pos = codeClose.closeEnd;
        continue;
      }
    }
    if (ch === 0x24) {
      const math = findInlineMath(text, pos, endLimit);
      if (math) {
        pos = math.end;
        continue;
      }
    }
    // Skip inline image/link destinations so `*`/`_`/`~` inside URLs never close outer emphasis
    if (ch === 0x21 && pos + 1 < endLimit && text.charCodeAt(pos + 1) === 0x5b) {
      const img = parseMarkdownImageAt(text.slice(0, endLimit), pos);
      if (img) {
        pos = img.endIndex;
        continue;
      }
    }
    if (ch === 0x5b) {
      const link =
        parseInlineLinkAt(text, pos, endLimit) ||
        (options?.linkDefs ? parseReferenceLinkAt(text, pos, endLimit, options.linkDefs) : null);
      if (link) {
        pos = link.end;
        continue;
      }
    }

    if (ch === delimCode) {
      let runEnd = pos;
      while (runEnd < endLimit && text.charCodeAt(runEnd) === delimCode) runEnd += 1;
      const runLen = runEnd - pos;

      // Exact run-length match (symmetric guard for single `*`/`_`, double `**`/`__`/`~~`, triple `***`/`___`)
      if (runLen === len && pos >= minClose) {
        const beforeClose = text.charCodeAt(pos - 1);
        if (beforeClose !== 0x20 && beforeClose !== 0x09) {
          if (!wordBoundaryForUnderscore || !isWordCharAt(text, pos + len)) {
            return pos;
          }
        }
      } else if (
        isStarOrUnderscore &&
        runLen === 3 &&
        (len === 1 || len === 2) &&
        runEnd - len >= minClose
      ) {
        // Support closing `**bold and *italic***` or `*italic and **bold***` when a matching inner opener exists
        const sym = delimCode === 0x2a ? '*' : '_';
        const innerNeed = (3 - len) as 1 | 2;
        if (hasUnmatchedInnerOpener(text, start + len, pos, sym, innerNeed)) {
          const closeStart = runEnd - len;
          const beforeRun = pos > start + len ? text.charCodeAt(pos - 1) : 0x20;
          if (beforeRun !== 0x20 && beforeRun !== 0x09) {
            if (!wordBoundaryForUnderscore || !isWordCharAt(text, runEnd)) {
              return closeStart;
            }
          }
        }
      }

      pos = runEnd;
      continue;
    }

    pos += 1;
  }
  return -1;
}

interface ScanRangeContext {
  lineText: string;
  lineFrom: number;
  linkDefs?: ReadonlyMap<string, LinkReferenceDef>;
  inLinkHref?: string;
  depth: number;
  out: LivePreviewInlineToken[];
}

function scanInlineRange(ctx: ScanRangeContext, rangeStart: number, rangeEnd: number): void {
  if (ctx.depth > MAX_INLINE_DEPTH || rangeStart >= rangeEnd) return;
  const { lineText, lineFrom, linkDefs, inLinkHref, out } = ctx;
  let pos = rangeStart;

  while (pos < rangeEnd) {
    const ch = lineText.charCodeAt(pos);

    // Backslash escape
    if (ch === 0x5c) {
      pos += 2;
      continue;
    }

    // Inline code span (`...`) — leaf token
    if (ch === 0x60) {
      const close = findClosingBackticks(lineText, pos, rangeEnd);
      if (close) {
        let openEnd = pos;
        while (openEnd < close.closeStart && lineText.charCodeAt(openEnd) === 0x60) openEnd += 1;
        out.push({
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

    // Inline image (`![alt](src)` or reference image `![alt][ref]`) — leaf token
    if (ch === 0x21 && pos + 1 < rangeEnd && lineText.charCodeAt(pos + 1) === 0x5b) {
      const sliceForImg = rangeEnd === lineText.length ? lineText : lineText.slice(0, rangeEnd);
      const img = parseMarkdownImageAt(sliceForImg, pos);
      if (img) {
        out.push({
          kind: 'image',
          from: lineFrom + pos,
          to: lineFrom + img.endIndex,
          contentFrom: lineFrom + pos,
          contentTo: lineFrom + img.endIndex,
          alt: img.alt,
          url: img.src,
          title: img.title,
          linkHref: inLinkHref,
        });
        pos = img.endIndex;
        continue;
      }
      if (linkDefs && linkDefs.size > 0) {
        const refImg = parseMarkdownRefImageAt(sliceForImg, pos);
        if (refImg) {
          const def = linkDefs.get(normalizeLinkRefLabel(refImg.refLabel));
          if (def) {
            out.push({
              kind: 'image',
              from: lineFrom + pos,
              to: lineFrom + refImg.endIndex,
              contentFrom: lineFrom + pos,
              contentTo: lineFrom + refImg.endIndex,
              alt: refImg.alt,
              url: def.url,
              title: def.title,
              linkHref: inLinkHref,
            });
            pos = refImg.endIndex;
            continue;
          }
        }
      }
    }

    // Inline or reference link (`[label](url)` / `[label][ref]`) — recursively scans label (no nested links)
    if (ch === 0x5b && !inLinkHref) {
      const link =
        parseInlineLinkAt(lineText, pos, rangeEnd) ||
        (linkDefs ? parseReferenceLinkAt(lineText, pos, rangeEnd, linkDefs) : null);
      if (link) {
        out.push({
          kind: 'link',
          from: lineFrom + pos,
          to: lineFrom + link.end,
          contentFrom: lineFrom + link.labelFrom,
          contentTo: lineFrom + link.labelTo,
          url: link.url,
        });
        scanInlineRange(
          { ...ctx, inLinkHref: link.url, depth: ctx.depth + 1 },
          link.labelFrom,
          link.labelTo
        );
        pos = link.end;
        continue;
      }
    }

    // Inline math (`$...$`) — leaf token
    if (ch === 0x24) {
      const math = findInlineMath(lineText, pos, rangeEnd);
      if (math) {
        out.push({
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

    // Strikethrough (`~~...~~`) — recursively scans inner content
    if (ch === 0x7e && pos + 1 < rangeEnd && lineText.charCodeAt(pos + 1) === 0x7e) {
      const closePos = findDelimitedSpan(lineText, pos, rangeEnd, '~~', false, { linkDefs });
      if (closePos !== -1) {
        out.push({
          kind: 'strike',
          from: lineFrom + pos,
          to: lineFrom + closePos + 2,
          contentFrom: lineFrom + pos + 2,
          contentTo: lineFrom + closePos,
        });
        scanInlineRange({ ...ctx, depth: ctx.depth + 1 }, pos + 2, closePos);
        pos = closePos + 2;
        continue;
      }
    }

    // Emphasis: `***`, `**`, `*`, `___`, `__`, `_` (including split `***bold** and italic*`)
    if (ch === 0x2a || ch === 0x5f) {
      const sym = ch === 0x2a ? '*' : '_';
      const isUnderscore = ch === 0x5f;
      let runEnd = pos;
      while (runEnd < rangeEnd && lineText.charCodeAt(runEnd) === ch) runEnd += 1;
      const runLen = runEnd - pos;

      if (runLen === 3) {
        // 1) Matching triple delimiter (`***both***`)
        const tripleClose = findDelimitedSpan(
          lineText,
          pos,
          rangeEnd,
          sym + sym + sym,
          isUnderscore,
          { linkDefs }
        );
        if (tripleClose !== -1) {
          out.push({
            kind: 'bolditalic',
            from: lineFrom + pos,
            to: lineFrom + tripleClose + 3,
            contentFrom: lineFrom + pos + 3,
            contentTo: lineFrom + tripleClose,
          });
          scanInlineRange({ ...ctx, depth: ctx.depth + 1 }, pos + 3, tripleClose);
          pos = tripleClose + 3;
          continue;
        }

        // 2) Split `***bold** and italic*` (outer `*` wrapping inner `**...**`)
        const innerBoldClose = findDelimitedSpan(
          lineText,
          pos + 1,
          rangeEnd,
          sym + sym,
          isUnderscore,
          { linkDefs }
        );
        if (innerBoldClose !== -1) {
          const outerItalicClose = findDelimitedSpan(lineText, pos, rangeEnd, sym, isUnderscore, {
            allowOpeningSameChar: true,
            minClosePos: innerBoldClose + 2,
            linkDefs,
          });
          if (outerItalicClose !== -1) {
            out.push({
              kind: 'italic',
              from: lineFrom + pos,
              to: lineFrom + outerItalicClose + 1,
              contentFrom: lineFrom + pos + 1,
              contentTo: lineFrom + outerItalicClose,
            });
            scanInlineRange({ ...ctx, depth: ctx.depth + 1 }, pos + 1, outerItalicClose);
            pos = outerItalicClose + 1;
            continue;
          }
        }

        // 3) Split `***italic* and bold**` (outer `**` wrapping inner `*...*`)
        const innerItalicClose = findDelimitedSpan(
          lineText,
          pos + 2,
          rangeEnd,
          sym,
          isUnderscore,
          { linkDefs }
        );
        if (innerItalicClose !== -1) {
          const outerBoldClose = findDelimitedSpan(
            lineText,
            pos,
            rangeEnd,
            sym + sym,
            isUnderscore,
            {
              allowOpeningSameChar: true,
              minClosePos: innerItalicClose + 1,
              linkDefs,
            }
          );
          if (outerBoldClose !== -1) {
            out.push({
              kind: 'bold',
              from: lineFrom + pos,
              to: lineFrom + outerBoldClose + 2,
              contentFrom: lineFrom + pos + 2,
              contentTo: lineFrom + outerBoldClose,
            });
            scanInlineRange({ ...ctx, depth: ctx.depth + 1 }, pos + 2, outerBoldClose);
            pos = outerBoldClose + 2;
            continue;
          }
        }
      } else if (runLen === 2) {
        const closePos = findDelimitedSpan(lineText, pos, rangeEnd, sym + sym, isUnderscore, {
          linkDefs,
        });
        if (closePos !== -1) {
          out.push({
            kind: 'bold',
            from: lineFrom + pos,
            to: lineFrom + closePos + 2,
            contentFrom: lineFrom + pos + 2,
            contentTo: lineFrom + closePos,
          });
          scanInlineRange({ ...ctx, depth: ctx.depth + 1 }, pos + 2, closePos);
          pos = closePos + 2;
          continue;
        }
      } else if (runLen === 1) {
        const closePos = findDelimitedSpan(lineText, pos, rangeEnd, sym, isUnderscore, {
          linkDefs,
        });
        if (closePos !== -1) {
          out.push({
            kind: 'italic',
            from: lineFrom + pos,
            to: lineFrom + closePos + 1,
            contentFrom: lineFrom + pos + 1,
            contentTo: lineFrom + closePos,
          });
          scanInlineRange({ ...ctx, depth: ctx.depth + 1 }, pos + 1, closePos);
          pos = closePos + 1;
          continue;
        }
      }

      // Skip past unmatched delimiter run so `****` isn't re-evaluated from the middle
      pos = runEnd;
      continue;
    }

    pos += 1;
  }
}

/**
 * Pure single-line scanner for Live Preview line prefixes and inline tokens.
 * Supports nested blockquotes (`> >`), inner headings/lists/tasks (`> ## H2`, `> - [ ] Task`),
 * recursive nested inline spans, reference links/images, and indented code guards.
 */
export function scanInlineLine(
  lineText: string,
  lineFrom: number,
  linkDefs?: ReadonlyMap<string, LinkReferenceDef>,
  options?: ScanInlineLineOptions
): LivePreviewLineScan {
  const result: LivePreviewLineScan = {
    lineKind: 'paragraph',
    tokens: [],
  };

  if (options?.isIndentedCode || options?.isLinkDefLine) {
    return result;
  }

  let scanStart = 0;

  // 1a. Peel all leading blockquote prefixes (`>`, `> >`, etc.)
  let quoteDepth = 0;
  let quoteMarkerFrom = -1;
  let quoteMarkerTo = -1;
  while (scanStart < lineText.length) {
    const qm = lineText.slice(scanStart).match(/^ {0,3}>[ \t]?/);
    if (!qm) break;
    if (quoteMarkerFrom === -1) quoteMarkerFrom = lineFrom + scanStart;
    scanStart += qm[0].length;
    quoteMarkerTo = lineFrom + scanStart;
    quoteDepth += 1;
  }
  if (quoteDepth > 0) {
    result.lineKind = 'blockquote';
    result.blockquote = {
      markerFrom: quoteMarkerFrom,
      markerTo: quoteMarkerTo,
      depth: quoteDepth,
    };
  }

  // 1b. Line-level structure (top-level OR nested inside blockquote)
  const rest = lineText.slice(scanStart);
  const restBase = lineFrom + scanStart;
  const headingMatch = rest.match(/^( {0,3})(#{1,6})([ \t]+)/);
  if (headingMatch) {
    if (quoteDepth === 0) result.lineKind = 'heading';
    result.headingLevel = headingMatch[2].length as 1 | 2 | 3 | 4 | 5 | 6;
    result.headingMarkerFrom = restBase + headingMatch[1].length;
    result.headingMarkerTo = restBase + headingMatch[0].length;
    scanStart += headingMatch[0].length;
  } else {
    const taskMatch = rest.match(/^([ \t]*)([-*+][ \t]+)\[([ xX])\]([ \t]+)/);
    if (taskMatch) {
      if (quoteDepth === 0) result.lineKind = 'task';
      const markerStart = taskMatch[1].length;
      const bracketPos = markerStart + taskMatch[2].length + 1;
      result.task = {
        markerFrom: restBase + markerStart,
        markerTo: restBase + taskMatch[0].length,
        bracketPos: restBase + bracketPos,
        checked: taskMatch[3].toLowerCase() === 'x',
      };
      scanStart += taskMatch[0].length;
    } else {
      const bulletMatch = rest.match(/^([ \t]*)([-*+])([ \t]+)/);
      if (bulletMatch) {
        if (quoteDepth === 0) result.lineKind = 'bullet';
        result.bullet = {
          markerFrom: restBase + bulletMatch[1].length,
          markerTo: restBase + bulletMatch[1].length + bulletMatch[2].length,
        };
        scanStart += bulletMatch[0].length;
      } else {
        const orderedMatch = rest.match(/^([ \t]*)(\d+[.)])([ \t]+)/);
        if (orderedMatch) {
          if (quoteDepth === 0) result.lineKind = 'ordered';
          result.ordered = {
            markerFrom: restBase + orderedMatch[1].length,
            markerTo: restBase + orderedMatch[1].length + orderedMatch[2].length,
          };
          scanStart += orderedMatch[0].length;
        } else if (
          quoteDepth === 0 &&
          options?.isIndentedCode === undefined &&
          INDENTED_CODE_RE.test(lineText)
        ) {
          // Standalone 4-space/tab indented code line (not a list item) suppresses inline formatting
          return result;
        }
      }
    }
  }

  // 2. Recursive inline tokens from `scanStart` to end of line
  scanInlineRange(
    {
      lineText,
      lineFrom,
      linkDefs,
      depth: 0,
      out: result.tokens,
    },
    scanStart,
    lineText.length
  );

  return result;
}

export interface WrapSelectionEdit {
  from: number;
  to: number;
  insert: string;
  selectionAnchor: number;
  selectionHead: number;
}

function countAdjacentChars(doc: string, index: number, ch: string, dir: -1 | 1): number {
  let count = 0;
  let pos = index;
  while (pos >= 0 && pos < doc.length && doc[pos] === ch) {
    count += 1;
    pos += dir;
  }
  return count;
}

/**
 * Pure toggle-aware inline wrapper for `Ctrl+B` (`**`), `Ctrl+I` (`*`), inline code (`` ` ``),
 * and links (`[` / `](https://)`). Unwraps cleanly when already wrapped with identical markers
 * (e.g. pressing `Ctrl+B` twice returns `word` instead of `****word****`), while preserving
 * bold+italic composition (`**word**` + `Ctrl+I` -> `***word***`).
 */
export function computeWrapSelectionEdit(
  doc: string,
  from: number,
  to: number,
  before: string,
  after: string,
  placeholder: string
): WrapSelectionEdit {
  const isSymmetric = before.length > 0 && before === after;
  const selected = doc.slice(from, to);

  if (isSymmetric) {
    const markerChar = before[0];
    const isStarOrUnderscore = markerChar === '*' || markerChar === '_';
    const markerLen = before.length;

    // Case 1: Identical markers immediately surround the selection (`**word**` with `word` selected)
    if (
      from >= markerLen &&
      to + markerLen <= doc.length &&
      doc.slice(from - markerLen, from) === before &&
      doc.slice(to, to + markerLen) === after
    ) {
      let shouldUnwrap = true;
      if (isStarOrUnderscore && markerLen === 1) {
        // Only treat `*` as italic when adjacent run lengths are odd (1 or 3), not `**bold**` (2)
        const leftRun = countAdjacentChars(doc, from - 1, markerChar, -1);
        const rightRun = countAdjacentChars(doc, to, markerChar, 1);
        shouldUnwrap = leftRun % 2 === 1 && rightRun % 2 === 1;
      }
      if (shouldUnwrap) {
        return {
          from: from - markerLen,
          to: to + markerLen,
          insert: selected,
          selectionAnchor: from - markerLen,
          selectionHead: to - markerLen,
        };
      }
    }

    // Case 2: Selection itself includes the surrounding markers (`**word**` selected from 0 to 8)
    if (
      selected.length >= markerLen * 2 &&
      selected.startsWith(before) &&
      selected.endsWith(after)
    ) {
      const inner = selected.slice(markerLen, selected.length - markerLen);
      let shouldUnwrap = false;
      if (isStarOrUnderscore && markerLen === 1) {
        const leftRun = countAdjacentChars(selected, 0, markerChar, 1);
        const rightRun = countAdjacentChars(selected, selected.length - 1, markerChar, -1);
        if (leftRun === 1 && rightRun === 1) {
          // Single-char `*word*` unwraps only when not spanning multiple `*a* and *b*` segments
          shouldUnwrap = !inner.includes(markerChar);
        } else if (leftRun === 3 && rightRun === 3 && selected.length >= 6) {
          // Triple-char `***word***` unwraps one `*` cleanly back to `**word**`
          const core = selected.slice(3, selected.length - 3);
          shouldUnwrap = !core.includes(markerChar);
        }
      } else {
        // Avoid unwrapping multi-span selections like `**a** and **b**` or `` `a` and `b` ``
        shouldUnwrap = !inner.includes(before);
      }
      if (shouldUnwrap) {
        return {
          from,
          to,
          insert: inner,
          selectionAnchor: from,
          selectionHead: from + inner.length,
        };
      }
    }
  }

  const content = selected || placeholder;
  const insert = `${before}${content}${after}`;
  const selStart = from + before.length;
  return {
    from,
    to,
    insert,
    selectionAnchor: selStart,
    selectionHead: selStart + content.length,
  };
}
