import type { EditorShortcutActionId } from './shortcuts';

export interface EditorInsertLabels {
  codePlaceholder: string;
  calloutPlaceholder: string;
  tableCol1: string;
  tableCol2: string;
  tableCol3: string;
  tableCell: string;
}

export interface SourceInsertResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

function lineStartOf(text: string, offset: number): number {
  return offset <= 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1;
}

function selectLineRange(text: string, start: number, end: number) {
  const blockStart = lineStartOf(text, start);
  const effectiveEnd = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const blockEndRaw = text.indexOf('\n', effectiveEnd);
  const blockEnd = blockEndRaw === -1 ? text.length : blockEndRaw;
  const lines = text.slice(blockStart, blockEnd).split('\n');
  return { blockStart, blockEnd, lines };
}

function toggleLinePrefix(
  text: string,
  start: number,
  end: number,
  matchPattern: RegExp,
  prefixForLine: (index: number) => string
): SourceInsertResult {
  const { blockStart, blockEnd, lines } = selectLineRange(text, start, end);
  const allMatched = lines.length > 0 && lines.every((line) => matchPattern.test(line));

  let firstDelta = 0;
  let totalDelta = 0;
  const updated = lines.map((line, index) => {
    if (allMatched) {
      const m = line.match(matchPattern);
      const removed = m ? m[0].length : 0;
      if (index === 0) firstDelta = -removed;
      totalDelta -= removed;
      return line.slice(removed);
    }
    const prefix = prefixForLine(index);
    if (index === 0) firstDelta = prefix.length;
    totalDelta += prefix.length;
    return prefix + line;
  });

  const next = text.slice(0, blockStart) + updated.join('\n') + text.slice(blockEnd);
  const nextStart = Math.max(blockStart, start + firstDelta);
  if (end === start) {
    return { text: next, selectionStart: nextStart, selectionEnd: nextStart };
  }

  // Track the start offset of the last affected line in the transformed text so toggling off
  // a selection ending inside the last line's stripped prefix never retreats into the prior line.
  let newLastLineStart = blockStart;
  for (let i = 0; i < updated.length - 1; i++) {
    newLastLineStart += updated[i].length + 1;
  }

  const shiftedEnd = Math.min(next.length, end + totalDelta);
  const nextEnd =
    end > blockEnd
      ? Math.max(nextStart, shiftedEnd)
      : Math.max(nextStart, newLastLineStart, shiftedEnd);
  return { text: next, selectionStart: nextStart, selectionEnd: nextEnd };
}

function blockLeadingNewlines(text: string, start: number): string {
  if (start <= 0) return '';
  const before = text.slice(0, start);
  if (before.endsWith('\n\n')) return '';
  if (before.endsWith('\n')) return '\n';
  return '\n\n';
}

function blockTrailingNewlines(text: string, end: number): string {
  if (end >= text.length) return '\n';
  const after = text.slice(end);
  if (after.startsWith('\n\n')) return '';
  if (after.startsWith('\n')) return '\n';
  return '\n\n';
}

function safeBacktickFence(body: string): string {
  let maxTicks = 0;
  const matches = body.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxTicks) maxTicks = run.length;
    }
  }
  return '`'.repeat(Math.max(3, maxTicks + 1));
}

function normalizeLfWithOffsets(raw: string, rawStart: number, rawEnd: number) {
  if (!raw.includes('\r')) {
    const start = Math.max(0, Math.min(rawStart, raw.length));
    const end = Math.max(start, Math.min(rawEnd, raw.length));
    return { text: raw, start, end };
  }
  const clampedStart = Math.max(0, Math.min(rawStart, raw.length));
  const clampedEnd = Math.max(clampedStart, Math.min(rawEnd, raw.length));
  let text = '';
  let start = 0;
  let end = 0;
  for (let i = 0; i < raw.length; i++) {
    if (i === clampedStart) start = text.length;
    if (i === clampedEnd) end = text.length;
    const ch = raw[i];
    if (ch === '\r') {
      if (raw[i + 1] === '\n') continue;
      text += '\n';
    } else {
      text += ch;
    }
  }
  if (clampedStart >= raw.length) start = text.length;
  if (clampedEnd >= raw.length) end = text.length;
  return { text, start, end };
}

/**
 * Pure LF-normalized Markdown source transformation for customizable quick-insert shortcuts.
 * Preserves selection semantics and produces clean block spacing across empty docs,
 * mid-line cursors, single-line selections, and multi-line selections.
 */
export function applySourceInsertCommand(
  rawText: string,
  rawStart: number,
  rawEnd: number,
  commandId: EditorShortcutActionId,
  labels: EditorInsertLabels
): SourceInsertResult {
  const { text, start, end } = normalizeLfWithOffsets(rawText, rawStart, rawEnd);

  switch (commandId) {
    case 'editor.insertTaskList':
      return toggleLinePrefix(text, start, end, /^- \[[ xX]\] /, () => '- [ ] ');

    case 'editor.insertBulletList':
      return toggleLinePrefix(text, start, end, /^- (?!\[[ xX]\] )/, () => '- ');

    case 'editor.insertOrderedList':
      return toggleLinePrefix(text, start, end, /^\d+\. /, (i) => `${i + 1}. `);

    case 'editor.insertBlockquote':
      return toggleLinePrefix(text, start, end, /^> ?/, () => '> ');

    case 'editor.insertCodeBlock': {
      // Keep a single trailing newline outside the fenced block so line selections stay clean.
      const effectiveEnd = end > start && text[end - 1] === '\n' ? end - 1 : end;
      const selected = text.slice(start, effectiveEnd);
      const body = selected || labels.codePlaceholder;
      const fence = safeBacktickFence(body);
      const lead = blockLeadingNewlines(text, start);
      const trail = blockTrailingNewlines(text, effectiveEnd);
      const open = `${lead}${fence}\n`;
      const close = `\n${fence}${trail}`;
      const next = text.slice(0, start) + open + body + close + text.slice(effectiveEnd);
      const selStart = start + open.length;
      return {
        text: next,
        selectionStart: selStart,
        selectionEnd: selStart + body.length,
      };
    }

    case 'editor.insertCallout': {
      const effectiveEnd = end > start && text[end - 1] === '\n' ? end - 1 : end;
      const selected = text.slice(start, effectiveEnd);
      const body = selected || labels.calloutPlaceholder;
      const lead = blockLeadingNewlines(text, start);
      const trail = blockTrailingNewlines(text, effectiveEnd);
      const header = `${lead}> [!NOTE]\n`;
      const quotedLines = body
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n');
      const next = text.slice(0, start) + header + quotedLines + trail + text.slice(effectiveEnd);
      const bodyStart = start + header.length + (quotedLines.startsWith('> ') ? 2 : 1);
      const bodyEnd = start + header.length + quotedLines.length;
      return {
        text: next,
        selectionStart: bodyStart,
        selectionEnd: bodyEnd,
      };
    }

    case 'editor.insertTable': {
      const lead = blockLeadingNewlines(text, start);
      const trail = blockTrailingNewlines(text, end);
      const headerRow = `| ${labels.tableCol1} | ${labels.tableCol2} | ${labels.tableCol3} |\n`;
      const sepRow = '| :--- | :--- | :--- |\n';
      const row1Prefix = '| ';
      const row1Rest = ` | ${labels.tableCell} | ${labels.tableCell} |\n`;
      const row2 = `| ${labels.tableCell} | ${labels.tableCell} | ${labels.tableCell} |`;
      const beforeCell = `${lead}${headerRow}${sepRow}${row1Prefix}`;
      const afterCell = `${row1Rest}${row2}${trail}`;
      const next = text.slice(0, start) + beforeCell + labels.tableCell + afterCell + text.slice(end);
      const selStart = start + beforeCell.length;
      return {
        text: next,
        selectionStart: selStart,
        selectionEnd: selStart + labels.tableCell.length,
      };
    }

    case 'editor.insertDivider': {
      const lead = blockLeadingNewlines(text, start);
      const trail = blockTrailingNewlines(text, end);
      const snippet = `${lead}---${trail}`;
      const next = text.slice(0, start) + snippet + text.slice(end);
      const cursor = start + snippet.length;
      return {
        text: next,
        selectionStart: cursor,
        selectionEnd: cursor,
      };
    }
  }
}
