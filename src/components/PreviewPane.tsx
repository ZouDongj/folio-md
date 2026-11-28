import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { getMessages } from '../lib/i18n';
import { fromBase64 } from '../lib/markdown';
import { clearManualTableOverrides, evaluateAllTables } from '../lib/tableLayout';
import type { ContentWidth, FontStyle, Language, ThemeId, TocItem } from '../types';

interface PreviewPaneProps {
  language: Language;
  html: string;
  toc: TocItem[];
  theme: ThemeId;
  fontSize: number;
  fontStyle: FontStyle;
  contentWidth: ContentWidth;
  findQuery: string;
  findIndex: number;
  onFindMatchCount: (count: number) => void;
  onActiveHeadingChange: (id: string | null) => void;
  onScrolledChange?: (isScrolled: boolean) => void;
  onToggleTask: (taskIndex: number) => void;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  articleRef: React.RefObject<HTMLElement | null>;
}

let mermaidRenderCounter = 0;
let mermaidModulePromise: Promise<typeof import('mermaid')> | null = null;

function loadMermaid() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid');
  }
  return mermaidModulePromise;
}

function getMermaidConfig(theme: ThemeId) {
  const isDark = theme === 'claude-dark' || theme === 'midnight';
  return {
    startOnLoad: false,
    securityLevel: 'strict' as const,
    theme: 'base' as const,
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Microsoft YaHei UI", sans-serif',
    themeVariables: isDark
      ? {
          darkMode: true,
          background: theme === 'midnight' ? '#171716' : '#262624',
          primaryColor: '#32312D',
          primaryTextColor: '#EAE7DF',
          primaryBorderColor: '#E08666',
          secondaryColor: '#2A2926',
          secondaryTextColor: '#EAE7DF',
          tertiaryColor: '#1F1E1C',
          lineColor: '#9E998E',
          textColor: '#EAE7DF',
          nodeBorder: '#E08666',
          clusterBkg: '#242320',
          clusterBorder: '#4A4842',
          edgeLabelBackground: '#262624',
        }
      : {
          darkMode: false,
          background: theme === 'sepia' ? '#F5EFE2' : '#FAF9F5',
          primaryColor: theme === 'sepia' ? '#EFE7D6' : '#F4F1EA',
          primaryTextColor: '#292622',
          primaryBorderColor: '#D97757',
          secondaryColor: '#EAE6DC',
          secondaryTextColor: '#292622',
          tertiaryColor: '#FFFFFF',
          lineColor: '#7D776C',
          textColor: '#292622',
          nodeBorder: '#D97757',
          clusterBkg: '#F7F5EE',
          clusterBorder: '#DCD6C8',
          edgeLabelBackground: '#FAF9F5',
        },
  };
}

function clearFindMarks(root: HTMLElement) {
  const marks = root.querySelectorAll('mark.folio-find-hit');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      parent.normalize();
    }
  });
}

function applyFindMarks(root: HTMLElement, query: string): HTMLElement[] {
  clearFindMarks(root);
  const trimmed = query.trim();
  if (!trimmed) return [];

  const lowerQ = trimmed.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (
        parent.closest(
          'svg, math, style, script, .code-block-header, .mermaid-card-header, .katex-mathml'
        )
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!node.nodeValue || !node.nodeValue.toLowerCase().includes(lowerQ)) {
        return NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    textNodes.push(current as Text);
    current = walker.nextNode();
  }

  const hits: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const text = textNode.nodeValue || '';
    const lowerText = text.toLowerCase();
    let idx = lowerText.indexOf(lowerQ);
    if (idx === -1) continue;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    while (idx !== -1) {
      if (idx > cursor) {
        frag.appendChild(document.createTextNode(text.slice(cursor, idx)));
      }
      const mark = document.createElement('mark');
      mark.className = 'folio-find-hit';
      mark.textContent = text.slice(idx, idx + trimmed.length);
      frag.appendChild(mark);
      hits.push(mark);
      cursor = idx + trimmed.length;
      idx = lowerText.indexOf(lowerQ, cursor);
    }
    if (cursor < text.length) {
      frag.appendChild(document.createTextNode(text.slice(cursor)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
  }

  return hits;
}

export const PreviewPane: React.FC<PreviewPaneProps> = ({
  language,
  html,
  toc,
  theme,
  fontSize,
  fontStyle,
  contentWidth,
  findQuery,
  findIndex,
  onFindMatchCount,
  onActiveHeadingChange,
  onScrolledChange,
  onToggleTask,
  scrollContainerRef,
  articleRef,
}) => {
  const msg = getMessages(language);
  const [zoomedSvg, setZoomedSvg] = useState<string | null>(null);
  const hitsRef = useRef<HTMLElement[]>([]);
  const contentWidthRef = useRef<ContentWidth>(contentWidth);
  contentWidthRef.current = contentWidth;
  const languageRef = useRef<Language>(language);
  languageRef.current = language;
  const findQueryRef = useRef(findQuery);
  findQueryRef.current = findQuery;
  const didMountTypographyRef = useRef(false);

  // Inject HTML, sync checkboxes, evaluate table layout, and restore search marks whenever html changes
  useEffect(() => {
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
    } else {
      hitsRef.current = [];
      onFindMatchCount(0);
    }
  }, [html]);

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
      const { default: mermaid } = await loadMermaid();
      if (cancelled) return;
      mermaid.initialize(getMermaidConfig(theme));

      for (let i = 0; i < mermaidNodes.length; i++) {
        if (cancelled) return;
        const el = mermaidNodes[i];
        const b64 = el.getAttribute('data-mermaid-b64') || '';
        const code = fromBase64(b64);
        try {
          const { svg } = await mermaid.render(`folio-mmd-${runId}-${i}`, code);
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
  }, [fontSize, fontStyle, contentWidth, language]);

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

    let lastWidth = article.clientWidth;
    let rafId = 0;

    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width ?? article.clientWidth;
      if (Math.abs(nextWidth - lastWidth) < 2) return;
      lastWidth = nextWidth;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        evaluateAllTables(article, contentWidthRef.current, languageRef.current);
      });
    });

    observer.observe(article);
    return () => {
      fontCancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  // Apply find highlights when query changes
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    hitsRef.current = applyFindMarks(article, findQuery);
    onFindMatchCount(hitsRef.current.length);
  }, [findQuery]);

  // Scroll to current match hit
  useEffect(() => {
    const hits = hitsRef.current;
    hits.forEach((h) => h.classList.remove('current'));
    if (hits.length > 0 && findIndex >= 0 && findIndex < hits.length) {
      const target = hits[findIndex];
      target.classList.add('current');
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [findIndex, findQuery]);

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
        ? Array.from(article.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id]'))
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
      const containerTop = container.getBoundingClientRect().top;
      let currentId = headings[0].id;
      for (let i = 0; i < headings.length; i++) {
        if (headings[i].getBoundingClientRect().top - containerTop <= 88) {
          currentId = headings[i].id;
        } else {
          break;
        }
      }
      if (currentId !== lastHeadingId) {
        lastHeadingId = currentId;
        onActiveHeadingChange(currentId);
      }
    };

    const handleScroll = () => {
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

  // Delegated interactions: copy code, zoom mermaid, toggle task list, open links
  const handleArticleClick = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;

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
      const raw = fromBase64(b64);
      const currentMsg = getMessages(languageRef.current);
      navigator.clipboard?.writeText(raw).then(() => {
        const orig = copyBtn.textContent;
        copyBtn.textContent = currentMsg.common.copied;
        copyBtn.classList.add('copied');
        setTimeout(() => {
          copyBtn.textContent = orig || currentMsg.common.copy;
          copyBtn.classList.remove('copied');
        }, 1500);
      });
      return;
    }

    // 2. Mermaid zoom button
    const zoomBtn = target.closest<HTMLButtonElement>('.mermaid-zoom-btn');
    if (zoomBtn) {
      const card = zoomBtn.closest('.mermaid-card');
      const svgEl = card?.querySelector('.mermaid-canvas svg');
      if (svgEl) {
        setZoomedSvg(svgEl.outerHTML);
      }
      return;
    }

    // 3. Task list checkbox toggle
    const checkbox = target.closest<HTMLInputElement>('input.task-list-item-checkbox');
    if (checkbox) {
      e.preventDefault();
      const idx = Number(checkbox.getAttribute('data-task-index'));
      if (!Number.isNaN(idx)) {
        onToggleTask(idx);
      }
      return;
    }

    // 4. Links
    const anchor = target.closest<HTMLAnchorElement>('a[href]');
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      if (href.startsWith('#')) {
        e.preventDefault();
        const targetId = decodeURIComponent(href.slice(1));
        const dest = articleRef.current?.querySelector(`[id="${CSS.escape(targetId)}"]`);
        dest?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (/^(https?:|mailto:)/i.test(href)) {
        e.preventDefault();
        if (window.folioAPI) {
          window.folioAPI.openExternal(href);
        } else {
          window.open(href, '_blank', 'noopener');
        }
      }
    }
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
          />
        </div>
      </section>

      {zoomedSvg && (
        <div
          className="lightbox-backdrop"
          onClick={() => setZoomedSvg(null)}
          role="dialog"
          aria-modal="true"
        >
          <div className="lightbox-modal" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-header">
              <span>{msg.preview.mermaidLightboxTitle}</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setZoomedSvg(null)}
                title={msg.common.close}
              >
                <X size={15} />
              </button>
            </div>
            <div
              className="lightbox-body"
              dangerouslySetInnerHTML={{ __html: zoomedSvg }}
            />
          </div>
        </div>
      )}
    </>
  );
};
