import { getMessages } from './i18n';
import type { ContentWidth, Language } from '../types';

export const MAX_COMPACT_TABLE_LINES = 3;
const LINE_HEIGHT_TOLERANCE = 0.35;
const WIDE_TABLE_MAX_WIDTH = 1340;
const EXPAND_MIN_GAIN_PX = 24;

interface CellMetrics {
  lineHeight: number;
  padY: number;
  borderY: number;
}

interface TableCandidate {
  wrap: HTMLElement;
  table: HTMLTableElement;
  headerCells: HTMLTableCellElement[];
  colCount: number;
  btn: HTMLButtonElement;
  prevScrollLeft: number;
}

interface TableMeasurement extends TableCandidate {
  canExpand: boolean;
  maxCellLines: number;
  shouldAutoExpand: boolean;
  userPref: 'wide' | 'compact' | undefined;
}

function visualLength(txt: string): number {
  const t = txt.trim();
  let len = 0;
  for (let i = 0; i < t.length; i++) {
    len += t.charCodeAt(i) > 255 ? 1.85 : 1;
  }
  return len;
}

function getCellMetrics(cell: HTMLTableCellElement): CellMetrics {
  const cs = window.getComputedStyle(cell);
  const fontSize = parseFloat(cs.fontSize) || 14;
  const parsedLineHeight = parseFloat(cs.lineHeight);
  const lineHeight =
    Number.isFinite(parsedLineHeight) && parsedLineHeight > 0 ? parsedLineHeight : fontSize * 1.62;
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const borderY =
    (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  return { lineHeight, padY, borderY };
}

/**
 * Measures the maximum rendered line count across all cells in a table.
 * Because cells with rowSpan === 1 in the same <tr> share the row's stretched height,
 * sampling one representative TD (or TH for header-only rows) per row accurately gives
 * the tallest cell's content height in that row without O(rows * cols) style reads.
 */
function measureMaxCellLines(table: HTMLTableElement, earlyStopThreshold: number): number {
  let maxLines = 0;
  let thMetrics: CellMetrics | null = null;
  let tdMetrics: CellMetrics | null = null;

  const rows = table.rows;
  for (let r = 0; r < rows.length; r++) {
    const cells = rows[r].cells;
    if (cells.length === 0) continue;

    let sampleTd: HTMLTableCellElement | null = null;
    let sampleTh: HTMLTableCellElement | null = null;
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      if (cell.rowSpan > 1) continue;
      if (cell.tagName === 'TD') {
        sampleTd = cell;
        break;
      }
      if (!sampleTh && cell.tagName === 'TH') {
        sampleTh = cell;
      }
    }

    const sampleCell = sampleTd || sampleTh;
    if (!sampleCell) continue;

    const metrics =
      sampleCell.tagName === 'TH'
        ? (thMetrics ??= getCellMetrics(sampleCell))
        : (tdMetrics ??= getCellMetrics(sampleCell));

    const rectHeight = sampleCell.getBoundingClientRect().height;
    if (rectHeight <= 0 || metrics.lineHeight <= 0) continue;

    const contentHeight = Math.max(0, rectHeight - metrics.padY - metrics.borderY);
    const lines = contentHeight / metrics.lineHeight;
    if (lines > maxLines) {
      maxLines = lines;
      if (maxLines > earlyStopThreshold) {
        return maxLines;
      }
    }
  }

  return maxLines;
}

function computeColumnMinWidths(
  table: HTMLTableElement,
  headerCells: HTMLTableCellElement[],
  colCount: number
): string[] {
  const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
  const colScores: number[] = new Array(colCount).fill(0);

  for (let c = 0; c < colCount; c++) {
    const hLen = headerCells[c] ? visualLength(headerCells[c].textContent || '') : 0;
    const lengths = bodyRows
      .map((row) => {
        const cell = row.children[c];
        return cell ? visualLength(cell.textContent || '') : 0;
      })
      .sort((a, b) => a - b);
    const p80 = lengths.length > 0 ? lengths[Math.floor(lengths.length * 0.8)] : 0;
    colScores[c] = Math.max(hLen * 0.9, p80);
  }

  return colScores.map((score) => {
    if (score <= 10) return '64px';
    if (score <= 20) return '104px';
    if (score <= 38) return '142px';
    if (score <= 70) return '185px';
    return '235px';
  });
}

function hasHorizontalOverflow(wrap: HTMLElement, table: HTMLTableElement): boolean {
  const wrapWidth = wrap.getBoundingClientRect().width;
  const tableWidth = table.getBoundingClientRect().width;
  return wrap.scrollWidth > wrap.clientWidth + 2 || tableWidth > wrapWidth + 1.5;
}

function applyColumnMinWidths(candidate: TableCandidate): void {
  if (candidate.headerCells.length === 0) return;
  const minWidths = computeColumnMinWidths(
    candidate.table,
    candidate.headerCells,
    candidate.colCount
  );
  candidate.headerCells.forEach((th, c) => {
    th.style.minWidth = minWidths[c] || '';
  });
}

function resetAndCollectCandidates(article: HTMLElement): TableCandidate[] {
  const wraps = Array.from(article.querySelectorAll<HTMLElement>('.table-scroll'));
  const candidates: TableCandidate[] = [];

  for (const wrap of wraps) {
    const table = wrap.querySelector<HTMLTableElement>('table');
    if (!table) continue;

    const headerCells = Array.from(table.querySelectorAll<HTMLTableCellElement>('thead th'));
    const colCount = headerCells.length || (table.rows[0]?.cells.length ?? 0);
    if (colCount === 0) continue;

    let btn = wrap.querySelector<HTMLButtonElement>(':scope > .table-width-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'table-width-btn';
      wrap.insertBefore(btn, table);
    }

    const prevScrollLeft = wrap.scrollLeft;

    wrap.classList.remove('is-wide-table', 'is-compact-override', 'has-hscroll');
    headerCells.forEach((th) => {
      th.style.minWidth = '';
    });
    btn.hidden = true;

    candidates.push({ wrap, table, headerCells, colCount, btn, prevScrollLeft });
  }

  return candidates;
}

/**
 * Legacy / non-comfortable layout behavior (used for `narrow`, `wide`, `full`):
 * - `full`: tables stay at 100% reading width (never shrunk to 1340px), only tracking horizontal scroll.
 * - `narrow` / `wide`: preserves the original column-count behavior (5+ cols auto-expand, 4+ cols get
 *   proportional min-widths & hover toggle button, <4 cols stay at `--reading-width`).
 */
function evaluateTablesStandardMode(
  candidates: TableCandidate[],
  contentWidth: ContentWidth,
  language: Language
): void {
  const msg = getMessages(language);
  for (const item of candidates) {
    const { wrap, colCount, btn } = item;
    if (contentWidth === 'full' || colCount < 4) {
      btn.hidden = true;
      continue;
    }

    applyColumnMinWidths(item);

    const userPref = wrap.dataset.userTableWidth as 'wide' | 'compact' | undefined;
    const defaultWide = colCount >= 5;
    const isWide = userPref === 'wide' ? true : userPref === 'compact' ? false : defaultWide;

    if (isWide) {
      wrap.classList.add('is-wide-table');
    } else if (userPref === 'compact') {
      wrap.classList.add('is-compact-override');
    }

    btn.hidden = false;
    btn.textContent = isWide ? msg.preview.tableCompact : msg.preview.tableExpand;
  }

  for (const item of candidates) {
    item.wrap.scrollLeft = item.prevScrollLeft;
    item.wrap.classList.toggle('has-hscroll', hasHorizontalOverflow(item.wrap, item.table));
  }
}

/**
 * Smart comfortable-mode layout (`contentWidth === 'comfortable'`):
 * 1. Individual table rule (measured at natural standard reading width):
 *    - Needs auto-expansion if ANY cell exceeds 3 lines OR the table overflows horizontally.
 *    - Otherwise stays compact.
 * 2. Document consistency rule:
 *    - If ANY table in the document does NOT expand (stays compact or cannot expand),
 *      none of the tables auto-expand so the document keeps a clean, uniform reading width.
 *    - Explicit manual clicks (`wide` / `compact`) on a table's toggle button still override
 *      that individual table.
 */
function evaluateTablesComfortableMode(
  candidates: TableCandidate[],
  article: HTMLElement,
  language: Language
): void {
  const msg = getMessages(language);
  // Pass 1: Measure every table in natural compact state in a single reflow
  const measurements: TableMeasurement[] = [];
  for (const item of candidates) {
    const { wrap, table } = item;
    const compactWidth = wrap.getBoundingClientRect().width;
    if (compactWidth <= 0) continue;

    const parentWidth = wrap.parentElement?.clientWidth || article.clientWidth;
    const potentialWideWidth = Math.min(parentWidth, WIDE_TABLE_MAX_WIDTH);
    const canExpand = potentialWideWidth > compactWidth + EXPAND_MIN_GAIN_PX;

    const lineThreshold = MAX_COMPACT_TABLE_LINES + LINE_HEIGHT_TOLERANCE;
    const overflowsCompactWidth = hasHorizontalOverflow(wrap, table);
    const maxCellLines = overflowsCompactWidth
      ? 0
      : measureMaxCellLines(table, lineThreshold);
    const exceedsMaxLines = maxCellLines > lineThreshold;
    const shouldAutoExpand = overflowsCompactWidth || exceedsMaxLines;
    const userPref = wrap.dataset.userTableWidth as 'wide' | 'compact' | undefined;

    measurements.push({
      ...item,
      canExpand,
      maxCellLines,
      shouldAutoExpand,
      userPref,
    });
  }

  if (measurements.length === 0) return;

  // Pass 2: Document-wide consistency check — only auto-expand if EVERY table in the document expands
  const allowDocAutoExpand = measurements.every((m) => m.canExpand && m.shouldAutoExpand);

  // Pass 3: Apply final width classes, column min-widths, toggle buttons
  for (const m of measurements) {
    const { wrap, colCount, btn, canExpand, maxCellLines, shouldAutoExpand, userPref } = m;

    let isWide: boolean;
    if (!canExpand) {
      isWide = false;
    } else if (userPref === 'wide') {
      isWide = true;
    } else if (userPref === 'compact') {
      isWide = false;
    } else {
      isWide = allowDocAutoExpand && shouldAutoExpand;
    }

    if (isWide) {
      wrap.classList.add('is-wide-table');
      if (colCount >= 4) {
        applyColumnMinWidths(m);
      }
    } else if (userPref === 'compact') {
      wrap.classList.add('is-compact-override');
    }

    const showToggle =
      canExpand &&
      (shouldAutoExpand || userPref !== undefined || colCount >= 3 || maxCellLines >= 1.6);
    btn.hidden = !showToggle;
    if (showToggle) {
      btn.textContent = isWide ? msg.preview.tableCompact : msg.preview.tableExpand;
    }
  }

  // Pass 4: Restore horizontal scroll and compute final `has-hscroll` after all width writes
  for (const m of measurements) {
    m.wrap.scrollLeft = m.prevScrollLeft;
    m.wrap.classList.toggle('has-hscroll', hasHorizontalOverflow(m.wrap, m.table));
  }
}

export function clearManualTableOverrides(article: HTMLElement): void {
  article.querySelectorAll<HTMLElement>('.table-scroll[data-user-table-width]').forEach((wrap) => {
    delete wrap.dataset.userTableWidth;
  });
}

export function evaluateAllTables(
  article: HTMLElement,
  contentWidth: ContentWidth,
  language: Language = 'zh-CN'
): void {
  const candidates = resetAndCollectCandidates(article);
  if (candidates.length === 0) return;

  if (contentWidth === 'comfortable') {
    evaluateTablesComfortableMode(candidates, article, language);
  } else {
    evaluateTablesStandardMode(candidates, contentWidth, language);
  }
}
