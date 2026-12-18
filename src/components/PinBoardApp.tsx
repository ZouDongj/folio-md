import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, Contrast, Pin, PinOff, X } from 'lucide-react';
import { applyThemeToDocument } from '../lib/customThemes';
import { getMessages, resolveInitialLanguage } from '../lib/i18n';
import { applyDocumentFontTokens } from '../lib/fonts';
import { fromBase64, sanitizeRenderedHtml } from '../lib/markdown';
import { renderMermaidSafe } from '../lib/mermaidRuntime';
import { ThemeBackground } from './ThemeBackground';
import type { PinAppearance, PinBoardState, ThemeId } from '../types';
import '../styles/pin.css';

const DEFAULT_APPEARANCE: PinAppearance = {
  theme: 'claude-light',
  fontStyle: 'editorial',
  customFontFamily: '',
  fontFallbackChain: [],
  codeFontFamily: '',
  codeFontFallbackChain: [],
  fontSize: 15,
  language: resolveInitialLanguage(),
};

const DEFAULT_STATE: PinBoardState = {
  items: [],
  activeId: null,
  bounds: {
    width: 390,
    height: 430,
    expandedHeight: 430,
    collapsed: false,
    alwaysOnTop: true,
  },
  visible: true,
};

let pinMermaidCounter = 0;

export default function PinBoardApp() {
  const [state, setState] = useState<PinBoardState>(DEFAULT_STATE);
  const [appearance, setAppearance] = useState<PinAppearance>(DEFAULT_APPEARANCE);
  const bodyRef = useRef<HTMLDivElement>(null);
  const contentScrollRef = useRef<HTMLElement>(null);
  const tabsListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const api = window.folioAPI;
    if (!api) return;

    api.pinGetState?.().then((initial) => {
      if (initial) setState(initial);
    });
    api.pinGetAppearance?.().then((initialAppearance) => {
      if (initialAppearance) setAppearance((prev) => ({ ...prev, ...initialAppearance }));
    });

    const unsubState = api.onPinStateChanged?.((next) => {
      setState(next);
    });
    const unsubAppearance = api.onPinAppearanceChanged?.((next) => {
      setAppearance((prev) => ({ ...prev, ...next }));
    });

    return () => {
      unsubState?.();
      unsubAppearance?.();
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    applyThemeToDocument(root, appearance.theme, appearance.customTheme || null);
    root.lang = appearance.language;
    applyDocumentFontTokens(root, appearance);
  }, [
    appearance.theme,
    appearance.customTheme,
    appearance.fontStyle,
    appearance.customFontFamily,
    appearance.fontFallbackChain,
    appearance.codeFontFamily,
    appearance.codeFontFallbackChain,
    appearance.language,
  ]);

  const msg = getMessages(appearance.language);
  const activeItem = useMemo(() => {
    if (!state.items.length) return null;
    return state.items.find((i) => i.id === state.activeId) || state.items[0];
  }, [state.items, state.activeId]);
  const activeItemId = activeItem?.id ?? null;
  const activeItemHtml = activeItem?.html ?? '';
  const effectiveTheme: ThemeId = appearance.customTheme
    ? appearance.customTheme.mode === 'dark'
      ? 'claude-dark'
      : 'claude-light'
    : appearance.theme;

  const collapsed = Boolean(state.bounds?.collapsed);
  const alwaysOnTop = state.bounds?.alwaysOnTop !== false;
  const opacity = typeof state.bounds?.opacity === 'number' ? state.bounds.opacity : 1;
  const opacityPercent = Math.round(opacity * 100);

  const cycleOpacity = () => {
    const next = opacity > 0.92 ? 0.85 : opacity > 0.72 ? 0.65 : 1;
    window.folioAPI?.pinSetOpacity?.(next);
  };

  // Reset content scrollTop and bring active tab into view when switching active PinBoard tabs
  useEffect(() => {
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTop = 0;
    }
    if (activeItemId && tabsListRef.current) {
      tabsListRef.current
        .querySelector<HTMLElement>('.pin-tab-pill.active')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeItemId]);

  // Translate vertical mouse wheel into horizontal scrolling on the PinBoard tab strip
  const hasTabs = !collapsed && state.items.length > 0;
  useEffect(() => {
    const list = tabsListRef.current;
    if (!hasTabs || !list) return;
    const onWheel = (e: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta !== 0) {
        e.preventDefault();
        list.scrollLeft += delta;
      }
    };
    list.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      list.removeEventListener('wheel', onWheel);
    };
  }, [hasTabs]);

  useEffect(() => {
    const host = bodyRef.current;
    if (!host || !activeItemId || collapsed) return;

    host.innerHTML = sanitizeRenderedHtml(activeItemHtml);

    // Strip preview-only floating buttons & toolbars so pinned cards stay clean
    host
      .querySelectorAll('.excerpt-pin-btn, .mermaid-zoom-btn, .table-toolbar, .table-width-btn, .katex-toolbar')
      .forEach((el) => el.remove());

    // Strip wide-table sticky/min-width overrides so pinned tables stay readable in narrow 280-390px windows
    host.querySelectorAll<HTMLElement>('.table-scroll').forEach((wrap) => {
      wrap.classList.remove('has-hscroll', 'is-wide-table', 'is-compact-override', 'is-many-cols');
      wrap.removeAttribute('data-user-table-width');
    });
    host.querySelectorAll<HTMLElement>('th, td').forEach((cell) => {
      cell.style.minWidth = '';
    });

    // Keep task checkboxes strictly read-only in pinned snapshots
    host.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox').forEach((cb) => {
      cb.disabled = true;
    });

    // Always re-render Mermaid blocks from source so persisted snapshots stay safe and match active theme
    const mermaidCanvases = Array.from(
      host.querySelectorAll<HTMLElement>('.mermaid-canvas[data-mermaid-b64]')
    );

    let cancelled = false;
    if (mermaidCanvases.length > 0) {
      const runId = ++pinMermaidCounter;
      (async () => {
        for (let i = 0; i < mermaidCanvases.length; i++) {
          if (cancelled) return;
          const canvas = mermaidCanvases[i];
          const b64 = canvas.getAttribute('data-mermaid-b64') || '';
          try {
            const svg = await renderMermaidSafe(`folio-pin-mmd-${runId}-${i}`, fromBase64(b64), effectiveTheme);
            if (!cancelled && canvas.isConnected) {
              canvas.innerHTML = svg;
            }
          } catch {
            // keep sanitized fallback
          }
        }
      })();
    }

    return () => {
      cancelled = true;
    };
  }, [activeItemId, activeItemHtml, collapsed, effectiveTheme]);

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const copyBtn = target.closest<HTMLButtonElement>('[data-copy-b64]');
    if (copyBtn) {
      e.preventDefault();
      e.stopPropagation();
      const b64 = copyBtn.getAttribute('data-copy-b64') || '';
      let text = '';
      try {
        text = fromBase64(b64);
      } catch {
        return;
      }
      navigator.clipboard?.writeText(text).then(() => {
        if (!copyBtn.dataset.origLabel) {
          copyBtn.dataset.origLabel = copyBtn.textContent || msg.common.copy;
        }
        if (copyBtn.dataset.copyTimer) {
          window.clearTimeout(Number(copyBtn.dataset.copyTimer));
        }
        copyBtn.textContent = msg.common.copied;
        copyBtn.classList.add('copied');
        const timerId = window.setTimeout(() => {
          if (copyBtn.isConnected) {
            copyBtn.textContent = copyBtn.dataset.origLabel || msg.common.copy;
            copyBtn.classList.remove('copied');
          }
          delete copyBtn.dataset.copyTimer;
        }, 1600);
        copyBtn.dataset.copyTimer = String(timerId);
      }).catch(() => {});
      return;
    }

    const link = target.closest<HTMLAnchorElement>('a[href]');
    if (link) {
      e.preventDefault();
      const href = link.getAttribute('href') || '';
      if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
        window.folioAPI?.openExternal(href);
      }
    }
  };

  const handleJumpToSource = () => {
    if (!activeItem?.sourceFilePath) return;
    window.folioAPI?.pinJumpToSource?.({
      filePath: activeItem.sourceFilePath,
      sourceLine: activeItem.sourceLine,
      heading: activeItem.sourceHeading,
    });
  };

  const contentStyle = useMemo(
    () =>
      ({
        fontSize: `${Math.max(12.5, Math.min(18, appearance.fontSize - 1.5))}px`,
      }) as React.CSSProperties,
    [appearance.fontSize]
  );

  return (
    <>
      <ThemeBackground theme={appearance.customTheme || null} />
      <div
        className={`pin-shell ${collapsed ? 'is-collapsed' : ''}`}
        onMouseEnter={() => window.folioAPI?.pinSetHovering?.(true)}
        onMouseLeave={() => window.folioAPI?.pinSetHovering?.(false)}
      >
      <header className="pin-titlebar">
        <div className="pin-title-left">
          <span className={`pin-dot ${alwaysOnTop ? 'is-pinned' : ''}`} aria-hidden="true" />
          <span className="pin-title-text">{msg.pin.title}</span>
          {state.items.length > 0 && (
            <span className="pin-count">{msg.pin.count(state.items.length)}</span>
          )}
          {collapsed && activeItem && (
            <span className="pin-collapsed-title" title={activeItem.title}>
              · {activeItem.title}
            </span>
          )}
        </div>
        <div className="pin-title-actions no-drag">
          <button
            type="button"
            className={`pin-icon-btn pin-opacity-btn ${opacity < 0.99 ? 'active' : ''}`}
            data-pin-action="cycle-opacity"
            onClick={cycleOpacity}
            title={msg.pin.opacityTitle(opacityPercent)}
            aria-label={msg.pin.opacityTitle(opacityPercent)}
          >
            <Contrast size={12.5} strokeWidth={1.75} />
            {opacity < 0.99 && <span className="pin-opacity-badge">{opacityPercent}%</span>}
          </button>
          <button
            type="button"
            className={`pin-icon-btn ${alwaysOnTop ? 'active' : ''}`}
            data-pin-action="toggle-top"
            onClick={() => window.folioAPI?.pinSetAlwaysOnTop?.(!alwaysOnTop)}
            title={alwaysOnTop ? msg.pin.unpinTop : msg.pin.alwaysOnTop}
            aria-label={alwaysOnTop ? msg.pin.unpinTop : msg.pin.alwaysOnTop}
          >
            {alwaysOnTop ? <Pin size={13} strokeWidth={1.75} /> : <PinOff size={13} strokeWidth={1.75} />}
          </button>
          <button
            type="button"
            className="pin-icon-btn"
            data-pin-action="toggle-collapse"
            onClick={() => window.folioAPI?.pinToggleCollapse?.()}
            title={collapsed ? msg.pin.expand : msg.pin.collapse}
            aria-label={collapsed ? msg.pin.expand : msg.pin.collapse}
          >
            {collapsed ? <ChevronDown size={14} strokeWidth={1.75} /> : <ChevronUp size={14} strokeWidth={1.75} />}
          </button>
          <button
            type="button"
            className="pin-icon-btn"
            data-pin-action="hide"
            onClick={() => window.folioAPI?.pinHide?.()}
            title={msg.pin.hide}
            aria-label={msg.pin.hide}
          >
            <X size={13.5} strokeWidth={1.75} />
          </button>
        </div>
      </header>

      {!collapsed && (
        <>
          {state.items.length > 0 && (
            <div className="pin-tabs-bar">
              <div ref={tabsListRef} className="pin-tabs-list" role="tablist" aria-label={msg.pin.title}>
                {state.items.map((item) => {
                  const isActive = activeItem?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`pin-tab-pill ${isActive ? 'active' : ''}`}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className="pin-tab-select"
                        onClick={() => window.folioAPI?.pinSelectExcerpt?.(item.id)}
                        title={item.title}
                      >
                        <span className="pin-tab-label">{item.title}</span>
                      </button>
                      <button
                        type="button"
                        className="pin-tab-remove"
                        onClick={(e) => {
                          e.stopPropagation();
                          window.folioAPI?.pinRemoveExcerpt?.(item.id);
                        }}
                        title={msg.pin.removeItem}
                        aria-label={msg.pin.removeItem}
                      >
                        <X size={11} strokeWidth={1.8} />
                      </button>
                    </div>
                  );
                })}
              </div>
              {state.items.length > 1 && (
                <button
                  type="button"
                  className="pin-clear-btn"
                  onClick={() => window.folioAPI?.pinClearExcerpts?.()}
                >
                  {msg.pin.clearAll}
                </button>
              )}
            </div>
          )}

          <main ref={contentScrollRef} className="pin-content-scroll">
            {activeItem ? (
              <article
                ref={bodyRef}
                className="md-body pin-md-body"
                style={contentStyle}
                onClick={handleBodyClick}
              />
            ) : (
              <div className="pin-empty">{msg.pin.empty}</div>
            )}
          </main>

          <footer className="pin-footer">
            <div
              className="pin-source-meta"
              title={activeItem?.sourceFilePath || activeItem?.sourceFileName || ''}
            >
              {activeItem ? (
                <>
                  <span className="pin-source-file">
                    {activeItem.sourceFileName.replace(/\.(md|markdown)$/i, '')}
                  </span>
                  {activeItem.sourceHeading && (
                    <span className="pin-source-heading"> · {activeItem.sourceHeading}</span>
                  )}
                </>
              ) : (
                <span className="pin-source-heading">{msg.pin.readOnlyHint}</span>
              )}
            </div>
            {activeItem?.sourceFilePath && (
              <button
                type="button"
                className="pin-source-btn"
                data-pin-action="jump-source"
                onClick={handleJumpToSource}
              >
                <span>{msg.pin.backToSource}</span>
                <ArrowUpRight size={12.5} strokeWidth={1.75} />
              </button>
            )}
          </footer>
        </>
      )}
      </div>
    </>
  );
}
