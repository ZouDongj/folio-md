import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pin } from 'lucide-react';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../lib/escapeStack';
import { getMessages } from '../lib/i18n';
import { fromBase64, isUncUri, resolveLocalPath } from '../lib/markdown';
import { renderMermaidSafe } from '../lib/mermaidRuntime';
import { clearManualTableOverrides, evaluateAllTables } from '../lib/tableLayout';
import { scrollPreviewContainerToSourceLine } from '../lib/scrollSync';
import {
  prepareImageForLightbox,
  prepareSvgForLightbox,
  type MediaLightboxItem,
} from './MediaLightbox';
import type { ContentWidth, ExcerptKind, FontStyle, Language, ThemeId, TocItem } from '../types';

export interface PinExcerptPayload {
  title: string;
  kind: ExcerptKind;
  html: string;
  plainText: string;
  sourceHeading: string | null;
  sourceLine: number | null;
}

interface PreviewPaneProps {
  language: Language;
  html: string;
  dirPath: string | null;
  toc: TocItem[];
  theme: ThemeId;
  fontSize: number;
  fontStyle: FontStyle;
  customFontFamily: string;
  fontKey?: string;
  contentWidth: ContentWidth;
  findQuery: string;
  findIndex: number;
  scrollToHeadingRequest?: { tabId?: string; id: string; token: number; instant?: boolean } | null;
  sourceJumpRequest?: {
    tabId?: string;
    line: number;
    viewportOffsetY?: number | null;
    highlight?: boolean;
    token: number;
  } | null;
  restoreScrollRequest?: { tabId?: string; scrollTop: number; scrollRatio: number; token: number } | null;
  onConsumePreviewScroll?: (token: number) => void;
  onConsumeSourceJump?: (token: number, appliedScrollTop?: number) => void;
  onSourceJumpSettled?: (scrollTop: number) => void;
  onConsumeRestoreScroll?: (token: number) => void;
  onFindMatchCount: (count: number) => void;
  onActiveHeadingChange: (id: string | null) => void;
  onScrolledChange?: (isScrolled: boolean) => void;
  onScrollPositionChange?: (scrollTop: number, scrollRatio: number) => void;
  onPinExcerpt?: (excerpt: PinExcerptPayload) => void;
  onOpenLightbox?: (item: MediaLightboxItem) => void;
  onToggleTask: (sourceLine: number) => void;
  onOpenRelativeLink?: (resolvedPath: string, hash?: string) => void;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  articleRef: React.RefObject<HTMLElement | null>;
}

let mermaidRenderCounter = 0;

function clearFindMarks(root: HTMLElement) {
  const marks = root.querySelectorAll('mark.folio-find-hit');
  if (marks.length === 0) return;
  const dirtyParents = new Set<Node>();
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      dirtyParents.add(parent);
    }
  });
  dirtyParents.forEach((parent) => parent.normalize());
}

const FIND_BLOCK_SELECTOR =
  'p, h1, h2, h3, h4, h5, h6, li, td, th, pre, dt, dd, figcaption, .folio-alert-title, div, blockquote, section, summary';

function escapeFindRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Highlights all case-insensitive phrase matches including phrases spanning inline formatting
 * (e.g. `alpha **beta**` matching `"alpha beta"`). Runs in linear O(S + M) over text segments
 * and match intervals and returns one representative <mark> per logical hit.
 */
function applyFindMarks(root: HTMLElement, query: string): HTMLElement[] {
  clearFindMarks(root);
  const trimmed = query.trim();
  if (!trimmed) return [];

  const queryRe = new RegExp(escapeFindRegex(trimmed), 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (
        parent.closest(
          'svg, math, style, script, .katex, .code-block-header, .mermaid-card-header, .katex-mathml, .katex-toolbar, .table-toolbar, .table-width-btn, .excerpt-pin-btn'
        )
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!node.nodeValue) {
        return NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  // Group text nodes by nearest block container so phrases never bridge unrelated paragraphs/cells/callouts
  const groups = new Map<Element, Text[]>();
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const block = textNode.parentElement?.closest(FIND_BLOCK_SELECTOR) || root;
    const arr = groups.get(block);
    if (arr) arr.push(textNode);
    else groups.set(block, [textNode]);
    current = walker.nextNode();
  }

  const hits: HTMLElement[] = [];

  for (const nodes of groups.values()) {
    let combined = '';
    const segments: Array<{ node: Text; start: number; end: number }> = [];
    for (const node of nodes) {
      const val = node.nodeValue || '';
      const start = combined.length;
      combined += val;
      segments.push({ node, start, end: combined.length });
    }

    const matchRanges: Array<{ start: number; end: number; matchId: number }> = [];
    queryRe.lastIndex = 0;
    let localMatchId = 0;
    let match: RegExpExecArray | null;
    while ((match = queryRe.exec(combined)) !== null) {
      if (match[0].length === 0) {
        queryRe.lastIndex += 1;
        continue;
      }
      matchRanges.push({
        start: match.index,
        end: match.index + match[0].length,
        matchId: localMatchId++,
      });
    }
    if (matchRanges.length === 0) continue;

    const firstMarkByMatch = new Map<number, HTMLElement>();

    // Linear two-pointer traversal over sorted segments and sorted non-overlapping matches
    let matchPtr = 0;
    for (const seg of segments) {
      while (matchPtr < matchRanges.length && matchRanges[matchPtr].end <= seg.start) {
        matchPtr++;
      }
      if (matchPtr >= matchRanges.length || matchRanges[matchPtr].start >= seg.end) {
        continue;
      }

      const text = seg.node.nodeValue || '';
      const frag = document.createDocumentFragment();
      let cursor = 0;
      let scanIdx = matchPtr;

      while (scanIdx < matchRanges.length && matchRanges[scanIdx].start < seg.end) {
        const m = matchRanges[scanIdx];
        const localStart = Math.max(0, m.start - seg.start);
        const localEnd = Math.min(text.length, m.end - seg.start);
        if (localStart > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, localStart)));
        }
        const mark = document.createElement('mark');
        mark.className = 'folio-find-hit';
        mark.dataset.matchGroup = String(hits.length + m.matchId);
        mark.textContent = text.slice(localStart, localEnd);
        frag.appendChild(mark);
        if (!firstMarkByMatch.has(m.matchId)) {
          firstMarkByMatch.set(m.matchId, mark);
        }
        cursor = localEnd;
        if (m.end <= seg.end) {
          matchPtr = scanIdx + 1;
        }
        scanIdx++;
      }

      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      seg.node.parentNode?.replaceChild(frag, seg.node);
    }

    for (let i = 0; i < localMatchId; i++) {
      const mark = firstMarkByMatch.get(i);
      if (mark) hits.push(mark);
    }
  }

  return hits;
}

function findAnchorTargetById(article: HTMLElement, rawId: string): HTMLElement | null {
  if (!rawId) return null;
  const exact = article.querySelector<HTMLElement>(`[id="${CSS.escape(rawId)}"]`);
  if (exact) return exact;
  const lower = rawId.toLowerCase();
  const lowerExact = article.querySelector<HTMLElement>(`[id="${CSS.escape(lower)}"]`);
  if (lowerExact) return lowerExact;
  const allWithId = article.querySelectorAll<HTMLElement>('[id]');
  for (const el of allWithId) {
    if (el.id.toLowerCase() === lower) return el;
  }
  return null;
}

function sanitizeTableForPin(rootEl: HTMLElement): void {
  const wraps: HTMLElement[] = [];
  if (rootEl.classList.contains('table-scroll')) wraps.push(rootEl);
  wraps.push(...Array.from(rootEl.querySelectorAll<HTMLElement>('.table-scroll')));
  for (const wrap of wraps) {
    wrap.classList.remove('has-hscroll', 'is-wide-table', 'is-compact-override', 'is-many-cols');
    wrap.removeAttribute('data-user-table-width');
  }
  rootEl.querySelectorAll<HTMLElement>('th, td').forEach((cell) => {
    cell.style.minWidth = '';
    if (cell.getAttribute('style') === '') {
      cell.removeAttribute('style');
    }
  });
}

function truncateLabel(text: string, maxLen = 22): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function findNearestHeadingBefore(article: HTMLElement, target: Element): string | null {
  const headings = Array.from(article.querySelectorAll<HTMLElement>('h1, h2, h3, h4'));
  let nearest: string | null = null;
  for (const h of headings) {
    const rel = h.compareDocumentPosition(target);
    if (rel & Node.DOCUMENT_POSITION_FOLLOWING) {
      nearest = h.textContent?.trim() || nearest;
    } else {
      break;
    }
  }
  return nearest;
}

function extractBlockExcerpt(
  blockEl: HTMLElement,
  kind: ExcerptKind,
  article: HTMLElement,
  language: Language
): PinExcerptPayload {
  const msg = getMessages(language);
  const clone = blockEl.cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll('.excerpt-pin-btn, .mermaid-zoom-btn, .table-toolbar, .table-width-btn, .katex-toolbar')
    .forEach((el) => el.remove());
  sanitizeTableForPin(clone);
  clearFindMarks(clone);

  const lineAttr = blockEl.getAttribute('data-source-line');
  const parsedLine = lineAttr !== null ? Number(lineAttr) : NaN;
  const sourceLine = Number.isFinite(parsedLine) ? parsedLine : null;
  const sourceHeading = findNearestHeadingBefore(article, blockEl);
  const plainText = (clone.textContent || '').replace(/\s+\n/g, '\n').trim();

  let title = '';
  if (kind === 'code') {
    const lang = blockEl.querySelector('.code-block-lang')?.textContent?.trim() || '';
    title = sourceHeading
      ? truncateLabel(sourceHeading)
      : lang
        ? truncateLabel(`${lang.toUpperCase()} ${msg.pin.kindLabels.code}`)
        : msg.pin.kindLabels.code;
  } else if (kind === 'table') {
    const ths = Array.from(clone.querySelectorAll('thead th'))
      .map((th) => th.textContent?.trim() || '')
      .filter(Boolean)
      .slice(0, 2);
    title = sourceHeading
      ? truncateLabel(sourceHeading)
      : ths.length > 0
        ? truncateLabel(ths.join(' / '))
        : msg.pin.kindLabels.table;
  } else if (kind === 'alert') {
    const alertTitle = clone.querySelector('.folio-alert-title')?.textContent?.trim() || '';
    title = sourceHeading
      ? truncateLabel(sourceHeading)
      : truncateLabel(alertTitle || msg.pin.kindLabels.alert);
  } else {
    title = sourceHeading ? truncateLabel(sourceHeading) : msg.pin.kindLabels[kind];
  }

  return {
    title: title || msg.pin.kindLabels[kind],
    kind,
    html: clone.outerHTML,
    plainText,
    sourceHeading,
    sourceLine,
  };
}

export const PreviewPane: React.FC<PreviewPaneProps> = ({
  language,
  html,
  dirPath,
  toc,
  theme,
  fontSize,
  fontStyle,
  customFontFamily,
  fontKey,
  contentWidth,
  findQuery,
  findIndex,
  scrollToHeadingRequest = null,
  sourceJumpRequest = null,
  restoreScrollRequest = null,
  onConsumePreviewScroll,
  onConsumeSourceJump,
  onSourceJumpSettled,
  onConsumeRestoreScroll,
  onFindMatchCount,
  onActiveHeadingChange,
  onScrolledChange,
  onScrollPositionChange,
  onPinExcerpt,
  onOpenLightbox,
  onToggleTask,
  onOpenRelativeLink,
  scrollContainerRef,
  articleRef,
}) => {
  const msg = getMessages(language);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number } | null>(null);
  const hitsRef = useRef<HTMLElement[]>([]);
  const lastHandledHeadingTokenRef = useRef<number>(0);
  const lastHandledSourceTokenRef = useRef<number>(0);
  const lastHandledRestoreTokenRef = useRef<number>(0);
  const jumpHighlightTimerRef = useRef<number | null>(null);
  const pendingSyncTargetRef = useRef<{
    html: string;
    line: number;
    viewportOffsetY: number | null;
    preferOuterExact: boolean;
    trackModeSync: boolean;
    expiresAt: number;
  } | null>(null);
  const syncRafRef = useRef<number | null>(null);
  const syncExpireTimerRef = useRef<number | null>(null);
  const syncCancelCleanupRef = useRef<(() => void) | null>(null);
  const clearPendingSync = useCallback(() => {
    pendingSyncTargetRef.current = null;
    if (syncRafRef.current !== null) {
      cancelAnimationFrame(syncRafRef.current);
      syncRafRef.current = null;
    }
    if (syncExpireTimerRef.current !== null) {
      window.clearTimeout(syncExpireTimerRef.current);
      syncExpireTimerRef.current = null;
    }
    if (syncCancelCleanupRef.current) {
      syncCancelCleanupRef.current();
      syncCancelCleanupRef.current = null;
    }
  }, []);
  useEffect(() => clearPendingSync, [clearPendingSync]);
  const onConsumePreviewScrollRef = useRef(onConsumePreviewScroll);
  onConsumePreviewScrollRef.current = onConsumePreviewScroll;
  const onConsumeSourceJumpRef = useRef(onConsumeSourceJump);
  onConsumeSourceJumpRef.current = onConsumeSourceJump;
  const onSourceJumpSettledRef = useRef(onSourceJumpSettled);
  onSourceJumpSettledRef.current = onSourceJumpSettled;
  const onConsumeRestoreScrollRef = useRef(onConsumeRestoreScroll);
  onConsumeRestoreScrollRef.current = onConsumeRestoreScroll;
  const contentWidthRef = useRef<ContentWidth>(contentWidth);
  contentWidthRef.current = contentWidth;
  const languageRef = useRef<Language>(language);
  languageRef.current = language;
  const findQueryRef = useRef(findQuery);
  findQueryRef.current = findQuery;
  const findIndexRef = useRef(findIndex);
  findIndexRef.current = findIndex;

  const applyActiveFindHighlight = useCallback(
    (article: HTMLElement | null, hits: HTMLElement[], activeIdx: number, shouldScroll: boolean) => {
      if (article) {
        article.querySelectorAll('mark.folio-find-hit.current').forEach((m) => m.classList.remove('current'));
      } else {
        hits.forEach((h) => h.classList.remove('current'));
      }
      if (hits.length > 0 && activeIdx >= 0 && activeIdx < hits.length) {
        const target = hits[activeIdx];
        const group = target.dataset.matchGroup;
        if (article && group !== undefined) {
          article
            .querySelectorAll(`mark.folio-find-hit[data-match-group="${CSS.escape(group)}"]`)
            .forEach((m) => m.classList.add('current'));
        } else {
          target.classList.add('current');
        }
        if (shouldScroll) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    },
    []
  );
  const onScrollPositionChangeRef = useRef(onScrollPositionChange);
  onScrollPositionChangeRef.current = onScrollPositionChange;
  const didMountTypographyRef = useRef(false);

  // Inject HTML, sync checkboxes, evaluate table layout, and restore search marks whenever html changes
  useEffect(() => {
    clearPendingSync();
    const article = articleRef.current;
    if (!article) return;

    article.innerHTML = html;

    // Ensure task-list checkbox type and checked state are faithfully synced
    article.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox').forEach((cb) => {
      cb.type = 'checkbox';
      const shouldCheck = cb.getAttribute('data-checked') === 'true' || cb.hasAttribute('checked');
      cb.checked = shouldCheck;
      cb.classList.toggle('is-checked', shouldCheck);
      if (shouldCheck) cb.setAttribute('checked', 'checked');
      else cb.removeAttribute('checked');
    });

    // Smart wide-table layout (comfortable mode uses 3-line + overflow + doc consistency; other widths follow their own rules)
    evaluateAllTables(article, contentWidthRef.current, languageRef.current);

    // Re-evaluate tables if an inline image inside a table finishes loading asynchronously
    article.querySelectorAll<HTMLImageElement>('.table-scroll table img').forEach((img) => {
      if (img.complete) return;
      img.addEventListener(
        'load',
        () => {
          if (article.isConnected) {
            evaluateAllTables(article, contentWidthRef.current, languageRef.current);
          }
        },
        { once: true }
      );
    });

    // Re-apply find highlights if search is open
    const activeQuery = findQueryRef.current;
    if (activeQuery.trim()) {
      hitsRef.current = applyFindMarks(article, activeQuery);
      onFindMatchCount(hitsRef.current.length);
      const clampedIdx = Math.max(0, Math.min(findIndexRef.current, hitsRef.current.length - 1));
      applyActiveFindHighlight(article, hitsRef.current, clampedIdx, false);
    } else {
      hitsRef.current = [];
      onFindMatchCount(0);
    }
  }, [html]);

  // Deterministic heading jump that runs right after PreviewPane mounts and injects `html`
  useEffect(() => {
    if (!scrollToHeadingRequest) return;
    if (scrollToHeadingRequest.token === lastHandledHeadingTokenRef.current) return;
    const article = articleRef.current;
    const container = scrollContainerRef.current;
    if (!article || !container) return;

    const target = findAnchorTargetById(article, scrollToHeadingRequest.id);
    if (!target) {
      lastHandledHeadingTokenRef.current = scrollToHeadingRequest.token;
      onConsumePreviewScrollRef.current?.(scrollToHeadingRequest.token);
      return;
    }

    lastHandledHeadingTokenRef.current = scrollToHeadingRequest.token;
    clearPendingSync();
    const targetTop =
      target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 20;
    if (scrollToHeadingRequest.instant) {
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'instant' });
    } else {
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    }
    onConsumePreviewScrollRef.current?.(scrollToHeadingRequest.token);
  }, [scrollToHeadingRequest, html, articleRef, scrollContainerRef]);

  // Lazy-load & render Mermaid diagrams only when the document actually contains Mermaid blocks
  // Separating this from DOM injection also makes theme switches instant on non-Mermaid documents.
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;

    const mermaidNodes = Array.from(
      article.querySelectorAll<HTMLElement>('.mermaid-canvas[data-mermaid-b64]')
    );
    if (mermaidNodes.length === 0) return;

    let cancelled = false;
    const runId = ++mermaidRenderCounter;

    (async () => {
      for (let i = 0; i < mermaidNodes.length; i++) {
        if (cancelled) return;
        const el = mermaidNodes[i];
        const b64 = el.getAttribute('data-mermaid-b64') || '';
        try {
          const code = fromBase64(b64);
          const svg = await renderMermaidSafe(`folio-mmd-${runId}-${i}`, code, theme);
          if (!cancelled) {
            el.innerHTML = svg;
          }
        } catch (err) {
          if (!cancelled) {
            const errMsg = err instanceof Error ? err.message : String(err);
            const prefix = getMessages(languageRef.current).preview.mermaidErrorPrefix;
            el.innerHTML = `<div class="mermaid-error">${prefix}\n${errMsg.replace(
              /</g,
              '&lt;'
            )}</div>`;
          }
        }
      }
      if (
        !cancelled &&
        pendingSyncTargetRef.current &&
        pendingSyncTargetRef.current.html === html &&
        Date.now() <= pendingSyncTargetRef.current.expiresAt
      ) {
        const container = scrollContainerRef.current;
        const currArticle = articleRef.current;
        const target = pendingSyncTargetRef.current;
        const hasPendingImages = Boolean(
          currArticle &&
            Array.from(currArticle.querySelectorAll<HTMLImageElement>('img')).some((img) => !img.complete)
        );
        if (!hasPendingImages) {
          clearPendingSync();
        }
        if (container && currArticle) {
          const settled = scrollPreviewContainerToSourceLine(container, currArticle, target.line, {
            viewportOffsetY: target.viewportOffsetY,
            preferOuterExact: target.preferOuterExact,
          });
          if (settled && target.trackModeSync) {
            onSourceJumpSettledRef.current?.(settled.scrollTop);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [html, theme]);

  // Reset manual per-table width overrides when the user switches the global reading width mode
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    clearManualTableOverrides(article);
  }, [contentWidth]);

  // Re-evaluate table expansion only when typography or reading width settings actually change
  useEffect(() => {
    if (!didMountTypographyRef.current) {
      didMountTypographyRef.current = true;
      return;
    }
    const article = articleRef.current;
    if (!article) return;

    const rafId = requestAnimationFrame(() => {
      evaluateAllTables(article, contentWidthRef.current, languageRef.current);
    });

    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [fontSize, fontStyle, customFontFamily, fontKey, contentWidth, language]);

  // Re-evaluate once after initial web fonts finish loading, and whenever container width changes
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;

    let fontCancelled = false;
    if (document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(() => {
        if (!fontCancelled && article.isConnected) {
          evaluateAllTables(article, contentWidthRef.current, languageRef.current);
        }
      });
    }

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        fontCancelled = true;
      };
    }

    const container = scrollContainerRef.current || article.parentElement || article;
    let lastWidth = container.clientWidth;
    let rafId = 0;

    const triggerReevaluate = () => {
      const nextWidth = container.clientWidth;
      if (Math.abs(nextWidth - lastWidth) < 2) return;
      lastWidth = nextWidth;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        evaluateAllTables(article, contentWidthRef.current, languageRef.current);
      });
    };

    const observer = new ResizeObserver(triggerReevaluate);
    observer.observe(container);
    if (article !== container) {
      observer.observe(article);
    }
    window.addEventListener('resize', triggerReevaluate);
    return () => {
      fontCancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', triggerReevaluate);
    };
  }, [scrollContainerRef]);

  // Apply find highlights when query changes
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    hitsRef.current = applyFindMarks(article, findQuery);
    onFindMatchCount(hitsRef.current.length);
  }, [findQuery]);

  // Scroll to current match hit (highlighting all <mark> spans sharing the same matchGroup)
  useEffect(() => {
    applyActiveFindHighlight(articleRef.current, hitsRef.current, findIndex, true);
  }, [findIndex, findQuery, applyActiveFindHighlight, articleRef]);

  // Scroll-spy for TOC headings & topbar border (zero React re-renders unless active heading or scrolled state changes)
  useEffect(() => {
    const container = scrollContainerRef.current;
    const article = articleRef.current;
    if (!container || !article) {
      onActiveHeadingChange(null);
      return;
    }

    const headings =
      toc.length > 0
        ? toc
            .map((item) => article.querySelector<HTMLElement>(`[id="${CSS.escape(item.id)}"]`))
            .filter((el): el is HTMLElement => el !== null)
        : [];
    if (headings.length === 0) {
      onActiveHeadingChange(null);
    }

    let rafId = 0;
    let lastScrolled: boolean | null = null;
    let lastHeadingId: string | null = null;

    const updateActive = () => {
      const nextScrolled = container.scrollTop > 12;
      if (nextScrolled !== lastScrolled) {
        lastScrolled = nextScrolled;
        onScrolledChange?.(nextScrolled);
      }

      if (headings.length === 0) return;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const isAtBottom = container.scrollTop > 0 && maxScroll > 0 && container.scrollTop >= maxScroll - 4;
      let currentId = headings[0].id;
      if (isAtBottom) {
        currentId = headings[headings.length - 1].id;
      } else {
        const containerTop = container.getBoundingClientRect().top;
        for (let i = 0; i < headings.length; i++) {
          if (headings[i].getBoundingClientRect().top - containerTop <= 88) {
            currentId = headings[i].id;
          } else {
            break;
          }
        }
      }
      if (currentId !== lastHeadingId) {
        lastHeadingId = currentId;
        onActiveHeadingChange(currentId);
      }
    };

    const handleScroll = () => {
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const ratio = maxScroll > 0 ? container.scrollTop / maxScroll : 0;
      onScrollPositionChangeRef.current?.(container.scrollTop, ratio);
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        updateActive();
      });
    };

    updateActive();
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      container.removeEventListener('scroll', handleScroll);
    };
  }, [html, toc]);

  // Restore saved reading scroll position when reopening a session tab
  useEffect(() => {
    if (!restoreScrollRequest) return;
    if (restoreScrollRequest.token === lastHandledRestoreTokenRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    lastHandledRestoreTokenRef.current = restoreScrollRequest.token;
    clearPendingSync();
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    if (maxScroll > 0) {
      const targetTop =
        restoreScrollRequest.scrollRatio > 0
          ? Math.round(restoreScrollRequest.scrollRatio * maxScroll)
          : restoreScrollRequest.scrollTop;
      const clamped = Math.max(0, Math.min(maxScroll, targetTop));
      container.scrollTo({ top: clamped, behavior: 'instant' as ScrollBehavior });
    }
    onConsumeRestoreScrollRef.current?.(restoreScrollRequest.token);
  }, [restoreScrollRequest, html, scrollContainerRef]);

  // Precise source-line jump (Live Preview -> Read sync + PinBoard "Back to Source" highlight)
  useEffect(() => {
    if (!sourceJumpRequest) return;
    if (sourceJumpRequest.token === lastHandledSourceTokenRef.current) return;
    const container = scrollContainerRef.current;
    const article = articleRef.current;
    if (!container || !article) return;

    lastHandledSourceTokenRef.current = sourceJumpRequest.token;
    clearPendingSync();
    const shouldHighlight = sourceJumpRequest.highlight !== false;
    const trackModeSync = !shouldHighlight;
    const targetLine = sourceJumpRequest.line;
    const viewportOffsetY = sourceJumpRequest.viewportOffsetY ?? null;

    const applied = scrollPreviewContainerToSourceLine(container, article, targetLine, {
      viewportOffsetY,
      preferOuterExact: shouldHighlight,
    });
    onConsumeSourceJumpRef.current?.(
      sourceJumpRequest.token,
      trackModeSync ? applied?.scrollTop : undefined
    );
    if (!applied) return;

    if (shouldHighlight) {
      article
        .querySelectorAll('.excerpt-jump-highlight')
        .forEach((el) => el.classList.remove('excerpt-jump-highlight'));
      applied.element.classList.add('excerpt-jump-highlight');
      if (jumpHighlightTimerRef.current) window.clearTimeout(jumpHighlightTimerRef.current);
      const highlighted = applied.element;
      jumpHighlightTimerRef.current = window.setTimeout(() => {
        highlighted.classList.remove('excerpt-jump-highlight');
      }, 1800);
    }

    // Re-stabilize after layout/Mermaid/async images settle, canceling immediately on user interaction or expiry.
    // Managed via refs (not effect cleanup) so consuming `sourceJumpRequest -> null` does not abort the RAF or listeners.
    pendingSyncTargetRef.current = {
      html,
      line: targetLine,
      viewportOffsetY,
      preferOuterExact: shouldHighlight,
      trackModeSync,
      expiresAt: Date.now() + 800,
    };
    const pendingImages = new Set(
      Array.from(article.querySelectorAll<HTMLImageElement>('img')).filter((img) => !img.complete)
    );
    const hasPendingMermaid = () =>
      Array.from(article.querySelectorAll<HTMLElement>('.mermaid-canvas[data-mermaid-b64]')).some(
        (el) => !el.querySelector('svg, .mermaid-error')
      );
    const realignPendingSync = () => {
      const pending = pendingSyncTargetRef.current;
      if (!pending || pending.html !== html || Date.now() > pending.expiresAt) {
        clearPendingSync();
        return;
      }
      const settled = scrollPreviewContainerToSourceLine(container, article, pending.line, {
        viewportOffsetY: pending.viewportOffsetY,
        preferOuterExact: pending.preferOuterExact,
      });
      if (settled && pending.trackModeSync) {
        onSourceJumpSettledRef.current?.(settled.scrollTop);
      }
    };

    const imgCleanupList: Array<{ img: HTMLImageElement; onLoad: () => void; onError: () => void }> = [];
    for (const img of pendingImages) {
      const handleImgDone = (didLoad: boolean) => {
        pendingImages.delete(img);
        const pending = pendingSyncTargetRef.current;
        if (!pending || pending.html !== html || Date.now() > pending.expiresAt) {
          clearPendingSync();
          return;
        }
        if (didLoad) {
          realignPendingSync();
        }
        if (pendingImages.size === 0 && !hasPendingMermaid()) {
          clearPendingSync();
        }
      };
      const onLoad = () => handleImgDone(true);
      const onError = () => handleImgDone(false);
      img.addEventListener('load', onLoad, { once: true });
      img.addEventListener('error', onError, { once: true });
      imgCleanupList.push({ img, onLoad, onError });
    }

    const cancelSync = () => {
      clearPendingSync();
    };
    container.addEventListener('wheel', cancelSync, { passive: true, once: true });
    container.addEventListener('touchstart', cancelSync, { passive: true, once: true });
    container.addEventListener('pointerdown', cancelSync, { passive: true, once: true });
    window.addEventListener('keydown', cancelSync, { passive: true, once: true });
    syncCancelCleanupRef.current = () => {
      container.removeEventListener('wheel', cancelSync);
      container.removeEventListener('touchstart', cancelSync);
      container.removeEventListener('pointerdown', cancelSync);
      window.removeEventListener('keydown', cancelSync);
      for (const entry of imgCleanupList) {
        entry.img.removeEventListener('load', entry.onLoad);
        entry.img.removeEventListener('error', entry.onError);
      }
    };
    syncExpireTimerRef.current = window.setTimeout(() => {
      clearPendingSync();
    }, 820);

    syncRafRef.current = requestAnimationFrame(() => {
      syncRafRef.current = null;
      const pending = pendingSyncTargetRef.current;
      if (!pending || pending.html !== html || Date.now() > pending.expiresAt) {
        clearPendingSync();
        return;
      }
      realignPendingSync();
      // If neither Mermaid diagrams nor incomplete images remain to shift layout height, tear down immediately
      if (pendingImages.size === 0 && !hasPendingMermaid()) {
        clearPendingSync();
      }
    });
  }, [sourceJumpRequest, html, scrollContainerRef, articleRef, clearPendingSync]);

  useEscapeLayer(Boolean(selectionMenu), () => setSelectionMenu(null), ESCAPE_PRIORITY.POPOVER);

  useEffect(() => {
    if (!selectionMenu) return;
    const dismiss = () => setSelectionMenu(null);
    window.addEventListener('mousedown', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('mousedown', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [selectionMenu]);

  // Delegated interactions: pin excerpt, table width, copy code, zoom mermaid/image, toggle task list, open links
  const handleArticleClick = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;

    // 0. Pin to Desktop Excerpt button
    const pinBtn = target.closest<HTMLButtonElement>('.excerpt-pin-btn[data-pin-kind]');
    if (pinBtn) {
      e.preventDefault();
      e.stopPropagation();
      const article = articleRef.current;
      const kind = pinBtn.getAttribute('data-pin-kind') as ExcerptKind | null;
      const blockEl = pinBtn.closest<HTMLElement>(
        '.code-block-card, .mermaid-card, .table-scroll, .katex-block, .folio-alert'
      );
      if (article && kind && blockEl && onPinExcerpt) {
        onPinExcerpt(extractBlockExcerpt(blockEl, kind, article, languageRef.current));
      }
      return;
    }

    // 1. Table width breakout toggle
    const tableWidthBtn = target.closest<HTMLButtonElement>('.table-width-btn');
    if (tableWidthBtn) {
      const wrap = tableWidthBtn.closest<HTMLElement>('.table-scroll');
      const article = articleRef.current;
      if (wrap && article) {
        const currentlyWide = wrap.classList.contains('is-wide-table');
        wrap.dataset.userTableWidth = currentlyWide ? 'compact' : 'wide';
        evaluateAllTables(article, contentWidthRef.current, languageRef.current);
      }
      return;
    }

    // 2. Copy button
    const copyBtn = target.closest<HTMLButtonElement>('.code-copy-btn[data-copy-b64]');
    if (copyBtn) {
      const b64 = copyBtn.getAttribute('data-copy-b64') || '';
      let raw = '';
      try {
        raw = fromBase64(b64);
      } catch {
        return;
      }
      const currentMsg = getMessages(languageRef.current);
      navigator.clipboard?.writeText(raw).then(() => {
        if (!copyBtn.dataset.origLabel) {
          copyBtn.dataset.origLabel = copyBtn.textContent || currentMsg.common.copy;
        }
        if (copyBtn.dataset.copyTimer) {
          window.clearTimeout(Number(copyBtn.dataset.copyTimer));
        }
        copyBtn.textContent = currentMsg.common.copied;
        copyBtn.classList.add('copied');
        const timerId = window.setTimeout(() => {
          if (copyBtn.isConnected) {
            copyBtn.textContent = copyBtn.dataset.origLabel || currentMsg.common.copy;
            copyBtn.classList.remove('copied');
          }
          delete copyBtn.dataset.copyTimer;
        }, 1500);
        copyBtn.dataset.copyTimer = String(timerId);
      }).catch(() => {});
      return;
    }

    // 2. Mermaid zoom button
    const zoomBtn = target.closest<HTMLButtonElement>('.mermaid-zoom-btn');
    if (zoomBtn) {
      const card = zoomBtn.closest('.mermaid-card');
      const svgEl = card?.querySelector<SVGElement>('.mermaid-canvas svg');
      if (svgEl && onOpenLightbox) {
        onOpenLightbox(
          prepareSvgForLightbox(svgEl, getMessages(languageRef.current).preview.mermaidLightboxTitle)
        );
      }
      return;
    }

    // 2b. Standalone image click -> open unified media lightbox (preserve linked images inside <a>)
    const imgEl = target.closest<HTMLImageElement>('img');
    if (imgEl && !imgEl.closest('a[href]') && !imgEl.closest('.mermaid-canvas') && onOpenLightbox) {
      const prepared = prepareImageForLightbox(
        imgEl,
        getMessages(languageRef.current).preview.imageLightboxTitle
      );
      if (prepared) {
        e.preventDefault();
        onOpenLightbox(prepared);
        return;
      }
    }

    // 3. Task list checkbox toggle
    const checkbox = target.closest<HTMLInputElement>('input.task-list-item-checkbox[data-task-line]');
    if (checkbox) {
      e.preventDefault();
      onToggleTask(Number(checkbox.dataset.taskLine));
      return;
    }

    // 4. Links — always prevent default browser navigation inside the Electron window
    const anchor = target.closest<HTMLAnchorElement>('a[href]');
    if (anchor) {
      e.preventDefault();
      const href = anchor.getAttribute('href') || '';
      if (href.startsWith('#')) {
        try {
          const targetId = decodeURIComponent(href.slice(1));
          const dest = articleRef.current ? findAnchorTargetById(articleRef.current, targetId) : null;
          dest?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch {
          // Ignore malformed percent-encoding in hash anchors
        }
      } else if (/^(https?:|mailto:)/i.test(href)) {
        if (window.folioAPI) {
          window.folioAPI.openExternal(href);
        } else {
          window.open(href, '_blank', 'noopener');
        }
      } else if (!isUncUri(href)) {
        const isWinDrive = /^[a-zA-Z]:(?:[/\\]|%5c)/i.test(href);
        const isPosixAbs = href.startsWith('/') && !href.startsWith('//');
        const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href);
        if (onOpenRelativeLink && (isWinDrive || isPosixAbs || (dirPath && !hasScheme))) {
          const hashIdx = href.indexOf('#');
          const pathPart = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
          const hashPart = hashIdx >= 0 ? href.slice(hashIdx + 1) : undefined;
          if (pathPart) {
            const resolved =
              isWinDrive || isPosixAbs
                ? resolveLocalPath('', pathPart)
                : resolveLocalPath(dirPath!, pathPart);
            onOpenRelativeLink(resolved, hashPart);
          }
        }
      }
    }
  };

  const handleArticleContextMenu = (e: React.MouseEvent<HTMLElement>) => {
    if (!onPinExcerpt) return;
    const article = articleRef.current;
    const sel = window.getSelection();
    if (!article || !sel || sel.isCollapsed || !sel.toString().trim()) return;
    if (!article.contains(sel.anchorNode) || !article.contains(sel.focusNode)) return;
    e.preventDefault();
    const menuW = 196;
    const menuH = 40;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 10);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 10);
    setSelectionMenu({ x: Math.max(8, x), y: Math.max(8, y) });
  };

  const handlePinSelection = () => {
    setSelectionMenu(null);
    const article = articleRef.current;
    const sel = window.getSelection();
    if (!article || !sel || sel.isCollapsed || !onPinExcerpt) return;
    const plainText = sel.toString().trim();
    if (!plainText) return;

    const range = sel.getRangeAt(0);
    const toElement = (node: Node | null): HTMLElement | null => {
      if (!node) return null;
      return node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    };
    const containerEl = toElement(range.commonAncestorContainer);
    const startEl = toElement(range.startContainer);
    let lineHost =
      containerEl?.closest<HTMLElement>('[data-source-line]') ||
      startEl?.closest<HTMLElement>('[data-source-line]') ||
      null;
    if (!lineHost && containerEl && article.contains(containerEl)) {
      const candidates = Array.from(containerEl.querySelectorAll<HTMLElement>('[data-source-line]'));
      lineHost =
        candidates.find((el) => {
          try {
            return range.intersectsNode(el);
          } catch {
            return false;
          }
        }) || null;
    }
    const parsedLine = lineHost ? Number(lineHost.getAttribute('data-source-line')) : NaN;
    const sourceLine = Number.isFinite(parsedLine) ? parsedLine : null;
    const headingAnchor = lineHost || startEl;
    const sourceHeading = headingAnchor ? findNearestHeadingBefore(article, headingAnchor) : null;

    const wrapper = document.createElement('div');
    wrapper.appendChild(range.cloneContents());
    wrapper
      .querySelectorAll('.excerpt-pin-btn, .mermaid-zoom-btn, .table-toolbar, .table-width-btn, .katex-toolbar')
      .forEach((el) => el.remove());
    sanitizeTableForPin(wrapper);
    clearFindMarks(wrapper);

    // Preserve semantic wrappers when the selection lies strictly inside <pre><code> or <table>
    const ancestorPre = containerEl?.closest('pre') || null;
    const ancestorTable = containerEl?.closest('table') || null;
    if (ancestorPre && article.contains(ancestorPre) && !wrapper.querySelector('pre')) {
      const pre = document.createElement('pre');
      const ancestorCode = containerEl?.closest('code') || ancestorPre.querySelector('code');
      if (!wrapper.querySelector('code') && ancestorCode) {
        const code = document.createElement('code');
        if (ancestorCode.className) code.className = ancestorCode.className;
        while (wrapper.firstChild) code.appendChild(wrapper.firstChild);
        pre.appendChild(code);
      } else {
        while (wrapper.firstChild) pre.appendChild(wrapper.firstChild);
      }
      wrapper.appendChild(pre);
    } else if (ancestorTable && article.contains(ancestorTable) && !wrapper.querySelector('table')) {
      const scrollWrap = document.createElement('div');
      scrollWrap.className = 'table-scroll';
      const table = document.createElement('table');
      if (wrapper.querySelector('thead, tbody, tfoot')) {
        while (wrapper.firstChild) table.appendChild(wrapper.firstChild);
      } else if (wrapper.querySelector('tr')) {
        const tbody = document.createElement('tbody');
        while (wrapper.firstChild) tbody.appendChild(wrapper.firstChild);
        table.appendChild(tbody);
      } else if (wrapper.querySelector('td, th')) {
        const tbody = document.createElement('tbody');
        const tr = document.createElement('tr');
        while (wrapper.firstChild) tr.appendChild(wrapper.firstChild);
        tbody.appendChild(tr);
        table.appendChild(tbody);
      } else {
        const tbody = document.createElement('tbody');
        const tr = document.createElement('tr');
        const cell = document.createElement(containerEl?.closest('th') ? 'th' : 'td');
        while (wrapper.firstChild) cell.appendChild(wrapper.firstChild);
        tr.appendChild(cell);
        tbody.appendChild(tr);
        table.appendChild(tbody);
      }
      scrollWrap.appendChild(table);
      wrapper.appendChild(scrollWrap);
    }

    const htmlOut = wrapper.innerHTML.trim() || `<p>${plainText}</p>`;
    const firstLine = plainText.split(/\r?\n/)[0] || plainText;
    onPinExcerpt({
      title: truncateLabel(firstLine, 20) || msg.pin.kindLabels.selection,
      kind: 'selection',
      html: htmlOut,
      plainText,
      sourceHeading,
      sourceLine,
    });
    sel.removeAllRanges();
  };

  return (
    <>
      <section
        className="preview-pane"
        ref={scrollContainerRef}
        aria-label={msg.preview.ariaLabel}
      >
        <div className="preview-container">
          <article
            ref={articleRef}
            className="md-body"
            style={{ fontSize: `${fontSize}px` }}
            onClick={handleArticleClick}
            onContextMenu={handleArticleContextMenu}
          />
        </div>
      </section>

      {selectionMenu && (
        <div
          className="selection-pin-menu"
          style={{ left: `${selectionMenu.x}px`, top: `${selectionMenu.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="selection-pin-btn"
            data-action="pin-selection"
            onClick={handlePinSelection}
          >
            <Pin size={13} strokeWidth={1.75} />
            <span>{msg.preview.pinSelection}</span>
          </button>
        </div>
      )}
    </>
  );
};
