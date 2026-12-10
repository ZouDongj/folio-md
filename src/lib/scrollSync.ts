/**
 * Pure source-line <-> preview-scroll position mapping helpers used for:
 * - Live Preview cursor -> Read / Split preview position sync
 * - Read preview scroll -> Live Preview position sync
 * - PinBoard "Back to Source" block jumps
 */

export interface SourceLineAnchor {
  startLine: number;
  endLine: number | null;
  top: number;
  height: number;
}

export interface SourceAnchorMatch {
  index: number;
  /** Target Y coordinate in the same coordinate space as `anchor.top` */
  targetY: number;
}

export interface TargetScrollParams {
  targetY: number;
  containerTop: number;
  containerScrollTop: number;
  containerClientHeight: number;
  containerScrollHeight: number;
  viewportOffsetY?: number | null;
}

/**
 * Selects the most accurate DOM anchor for a 0-based Markdown source line and computes
 * an interpolated target Y position within multi-line blocks (e.g. long code blocks or paragraphs).
 *
 * When `preferOuterExact` is true (PinBoard block highlight), an exact `startLine === targetLine`
 * match prefers the outermost container (e.g. `.table-scroll` over its first `<tr>`).
 * Otherwise (cursor/scroll sync), the narrowest containing element (e.g. specific `<li>`, `<p>`, `<tr>`) wins.
 */
export function resolveSourceLineAnchor(
  anchors: readonly SourceLineAnchor[],
  targetLine: number,
  options: { preferOuterExact?: boolean } = {}
): SourceAnchorMatch | null {
  if (anchors.length === 0) return null;
  const line = Math.max(0, Math.floor(targetLine));
  const preferOuterExact = Boolean(options.preferOuterExact);

  // 1. Prefer an anchor whose [startLine, endLine) range contains `line`.
  let bestContainedIdx = -1;
  let bestContainedSpan = Number.POSITIVE_INFINITY;
  let bestContainedStart = -1;

  for (let i = 0; i < anchors.length; i += 1) {
    const a = anchors[i];
    if (!Number.isFinite(a.startLine)) continue;
    const hasEnd = a.endLine !== null && Number.isFinite(a.endLine) && a.endLine > a.startLine;
    const isExactStart = a.startLine === line;
    const contains = hasEnd ? a.startLine <= line && line < (a.endLine as number) : isExactStart;
    if (!contains) continue;

    if (preferOuterExact && isExactStart) {
      return { index: i, targetY: a.top };
    }

    const span = hasEnd ? (a.endLine as number) - a.startLine : 1;
    // Choose narrowest span; break ties toward later (deeper) DOM node
    if (
      bestContainedIdx === -1 ||
      span < bestContainedSpan ||
      (span === bestContainedSpan && a.startLine >= bestContainedStart)
    ) {
      bestContainedIdx = i;
      bestContainedSpan = span;
      bestContainedStart = a.startLine;
    }
  }

  if (bestContainedIdx !== -1) {
    const anchor = anchors[bestContainedIdx];
    const hasEnd =
      anchor.endLine !== null && Number.isFinite(anchor.endLine) && anchor.endLine > anchor.startLine;
    let ratio = 0;
    if (hasEnd && line > anchor.startLine) {
      ratio = Math.max(0, Math.min(1, (line - anchor.startLine) / ((anchor.endLine as number) - anchor.startLine)));
    }
    return {
      index: bestContainedIdx,
      targetY: anchor.top + ratio * Math.max(0, anchor.height),
    };
  }

  // 2. Fallback (e.g. cursor on a blank line between blocks): pick the closest preceding anchor.
  let prevIdx = -1;
  let prevStart = -1;
  let prevSpan = Number.POSITIVE_INFINITY;
  for (let i = 0; i < anchors.length; i += 1) {
    const a = anchors[i];
    if (!Number.isFinite(a.startLine) || a.startLine > line) continue;
    const span =
      a.endLine !== null && Number.isFinite(a.endLine) && a.endLine > a.startLine
        ? a.endLine - a.startLine
        : Number.POSITIVE_INFINITY;
    if (a.startLine > prevStart || (a.startLine === prevStart && span <= prevSpan)) {
      prevIdx = i;
      prevStart = a.startLine;
      prevSpan = span;
    }
  }

  if (prevIdx !== -1) {
    const anchor = anchors[prevIdx];
    const pastEnd =
      anchor.endLine !== null && Number.isFinite(anchor.endLine) && line >= anchor.endLine;
    return {
      index: prevIdx,
      targetY: pastEnd ? anchor.top + Math.max(0, anchor.height) : anchor.top,
    };
  }

  // 3. Before the very first rendered block (e.g. cursor in YAML frontmatter): scroll to top.
  return { index: 0, targetY: anchors[0].top };
}

/**
 * Computes the clamped scrollTop that places `targetY` at either the preserved visual
 * `viewportOffsetY` (when cursor was visible in Live Preview) or a comfortable upper-third reading position.
 */
export function computeSyncedScrollTop(params: TargetScrollParams): number {
  const maxScroll = Math.max(0, params.containerScrollHeight - params.containerClientHeight);
  if (maxScroll <= 0) return 0;

  const hasViewportOffset =
    typeof params.viewportOffsetY === 'number' && Number.isFinite(params.viewportOffsetY);
  const desiredOffset = hasViewportOffset
    ? Math.max(
        24,
        Math.min(params.viewportOffsetY as number, Math.max(24, params.containerClientHeight - 72))
      )
    : Math.min(120, params.containerClientHeight * 0.22);

  const rawTop = params.containerScrollTop + (params.targetY - params.containerTop) - desiredOffset;
  return Math.max(0, Math.min(maxScroll, Math.round(rawTop)));
}

/**
 * Collects live DOM source-line anchors inside `article` and scrolls `container` to `targetLine`.
 * Returns the matched HTMLElement and applied scrollTop, or null if no anchors exist.
 */
export function scrollPreviewContainerToSourceLine(
  container: HTMLElement,
  article: HTMLElement,
  targetLine: number,
  options: { viewportOffsetY?: number | null; preferOuterExact?: boolean } = {}
): { element: HTMLElement; scrollTop: number } | null {
  const elements = Array.from(article.querySelectorAll<HTMLElement>('[data-source-line]'));
  if (elements.length === 0) return null;

  const anchors: SourceLineAnchor[] = elements.map((el) => {
    const rect = el.getBoundingClientRect();
    const startLine = Number(el.getAttribute('data-source-line'));
    const rawEnd = el.getAttribute('data-source-line-end');
    const parsedEnd = rawEnd !== null && rawEnd !== '' ? Number(rawEnd) : null;
    return {
      startLine,
      endLine: parsedEnd !== null && Number.isFinite(parsedEnd) ? parsedEnd : null,
      top: rect.top,
      height: rect.height,
    };
  });

  const match = resolveSourceLineAnchor(anchors, targetLine, {
    preferOuterExact: options.preferOuterExact,
  });
  if (!match) return null;

  const containerRect = container.getBoundingClientRect();
  const nextScrollTop = computeSyncedScrollTop({
    targetY: match.targetY,
    containerTop: containerRect.top,
    containerScrollTop: container.scrollTop,
    containerClientHeight: container.clientHeight,
    containerScrollHeight: container.scrollHeight,
    viewportOffsetY: options.viewportOffsetY,
  });

  container.scrollTo({ top: nextScrollTop, behavior: 'instant' as ScrollBehavior });
  return { element: elements[match.index], scrollTop: container.scrollTop };
}

/**
 * Pure helper that selects the 0-based source line of the topmost visible anchor crossing or
 * below `thresholdTop` (with proportional interpolation inside tall blocks and a bottom-padding
 * fallback to the final rendered block when all anchors sit above `thresholdTop`).
 */
export function resolveTopVisibleSourceLine(
  anchors: readonly SourceLineAnchor[],
  thresholdTop: number
): number | null {
  if (anchors.length === 0) return null;

  let bestLine: number | null = null;
  let bestTop = Number.POSITIVE_INFINITY;
  let bestSpan = Number.POSITIVE_INFINITY;
  let lastValidLine: number | null = null;

  for (const a of anchors) {
    if (!Number.isFinite(a.startLine) || a.height <= 0) continue;
    lastValidLine = a.startLine;
    if (a.top + a.height < thresholdTop) continue;

    const hasEnd = a.endLine !== null && Number.isFinite(a.endLine) && a.endLine > a.startLine;
    const span = hasEnd ? (a.endLine as number) - a.startLine : Number.POSITIVE_INFINITY;

    // Element starts at or above thresholdTop and extends below it -> interpolate line within it
    if (a.top <= thresholdTop) {
      if (span <= bestSpan) {
        bestSpan = span;
        bestTop = a.top;
        if (hasEnd && a.height > 0) {
          const frac = Math.max(0, Math.min(0.99, (thresholdTop - a.top) / a.height));
          bestLine = Math.floor(a.startLine + frac * ((a.endLine as number) - a.startLine));
        } else {
          bestLine = a.startLine;
        }
      }
    } else if (bestLine === null || a.top < bestTop) {
      bestTop = a.top;
      bestLine = a.startLine;
    }
  }

  return bestLine !== null ? bestLine : lastValidLine;
}

/**
 * Finds the 0-based source line of the topmost visible block inside the Read preview viewport.
 */
export function findTopVisibleSourceLine(
  container: HTMLElement,
  article: HTMLElement
): number | null {
  const elements = Array.from(article.querySelectorAll<HTMLElement>('[data-source-line]'));
  if (elements.length === 0) return null;

  const containerRect = container.getBoundingClientRect();
  const thresholdTop = containerRect.top + 24;
  const anchors: SourceLineAnchor[] = elements.map((el) => {
    const rect = el.getBoundingClientRect();
    const startLine = Number(el.getAttribute('data-source-line'));
    const rawEnd = el.getAttribute('data-source-line-end');
    const parsedEnd = rawEnd !== null && rawEnd !== '' ? Number(rawEnd) : null;
    return {
      startLine,
      endLine: parsedEnd !== null && Number.isFinite(parsedEnd) ? parsedEnd : null,
      top: rect.top,
      height: rect.height,
    };
  });

  return resolveTopVisibleSourceLine(anchors, thresholdTop);
}
