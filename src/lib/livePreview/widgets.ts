import { WidgetType, type EditorView } from '@codemirror/view';
import katex from 'katex';
import { getMessages } from '../i18n';
import {
  SAFE_URI_REGEXP,
  fromBase64,
  renderMarkdown,
  resolveLocalPath,
  sanitizeRenderedHtml,
} from '../markdown';
import { renderMermaidSafe } from '../mermaidRuntime';
import {
  prepareImageForLightbox,
  prepareSvgForLightbox,
  type MediaLightboxItem,
} from '../../components/MediaLightbox';
import type { Language, ThemeId } from '../../types';
import type { LivePreviewBlock, LivePreviewBlockKind } from './blockScanner';

export interface LivePreviewWidgetCallbacks {
  onOpenLightbox?: (item: MediaLightboxItem) => void;
  onOpenExternal?: (url: string) => void;
  onOpenRelativeLink?: (resolvedPath: string, hash?: string) => void;
  onJumpToHeading?: (rawHash: string) => boolean;
}

interface CachedMermaidEntry {
  idPrefix: string;
  svg: string;
}

const MAX_MERMAID_CACHE = 64;
const mermaidSvgCache = new Map<string, CachedMermaidEntry>();
let mermaidRenderSeq = 0;
let mermaidMountSeq = 0;

function getCachedMermaidSvg(cacheKey: string): CachedMermaidEntry | undefined {
  const hit = mermaidSvgCache.get(cacheKey);
  if (hit !== undefined) {
    mermaidSvgCache.delete(cacheKey);
    mermaidSvgCache.set(cacheKey, hit);
  }
  return hit;
}

function setCachedMermaidSvg(cacheKey: string, entry: CachedMermaidEntry): void {
  if (mermaidSvgCache.has(cacheKey)) {
    mermaidSvgCache.delete(cacheKey);
  } else if (mermaidSvgCache.size >= MAX_MERMAID_CACHE) {
    const oldestKey = mermaidSvgCache.keys().next().value;
    if (oldestKey !== undefined) {
      mermaidSvgCache.delete(oldestKey);
    }
  }
  mermaidSvgCache.set(cacheKey, entry);
}

/**
 * Rewrites the cached Mermaid ID prefix to a fresh per-mount ID so duplicate diagrams
 * in the same document or Lightbox clones never collide on SVG url(#...) markers.
 */
function instantiateUniqueMermaidSvg(entry: CachedMermaidEntry): string {
  const mountId = `folio-lp-mmd-m${++mermaidMountSeq}`;
  return entry.svg.split(entry.idPrefix).join(mountId);
}

function isUncPathLike(raw: string): boolean {
  if (/^[\\/]{2}/.test(raw)) return true;
  try {
    const decoded = decodeURIComponent(raw);
    if (/^[\\/]{2}/.test(decoded)) return true;
  } catch {
    // Keep raw check when percent-encoding is malformed
  }
  return false;
}

/**
 * Resolves a Markdown image destination into a safe renderable URL (`folio-file://` for local paths).
 * Returns null if the URI scheme is unsafe (e.g. `javascript:`) or a UNC path.
 */
export function resolveLivePreviewImageSrc(rawSrc: string, dirPath: string | null): string | null {
  const trimmed = rawSrc.trim();
  if (!trimmed || isUncPathLike(trimmed) || !SAFE_URI_REGEXP.test(trimmed)) return null;

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  const hasDrive = /^[a-z]:(?:[/\\]|%5c)/i.test(trimmed);
  const isPosixAbs = /^\/(?!\/)/.test(trimmed);
  if (hasScheme && !hasDrive) {
    return trimmed;
  }
  if (!hasDrive && !isPosixAbs && !dirPath) {
    return null;
  }
  const abs =
    hasDrive || isPosixAbs
      ? resolveLocalPath('', trimmed)
      : resolveLocalPath(dirPath!, trimmed);
  return `folio-file://local?path=${encodeURIComponent(abs)}`;
}

/**
 * Cleanly commits and ends an active IME composition before relocating pointer selection
 * so Chromium/CM6 never leaves `view.composing` stuck across old and new lines.
 */
export function endActiveCompositionIfNeeded(view: EditorView): boolean {
  if (!view.composing && !view.compositionStarted) return false;
  const scroller = view.dom.closest<HTMLElement>('.live-preview-scroll');
  const savedScrollTop = scroller ? scroller.scrollTop : null;

  view.contentDOM.blur();
  if (view.composing || view.compositionStarted) {
    const editCtx = (view.contentDOM as HTMLElement & { editContext?: EventTarget | null })
      .editContext;
    if (editCtx) {
      editCtx.dispatchEvent(new Event('compositionend'));
    }
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  }

  if (scroller && savedScrollTop !== null && scroller.scrollTop !== savedScrollTop) {
    scroller.scrollTop = savedScrollTop;
  }
  view.contentDOM.focus({ preventScroll: true });
  if (scroller && savedScrollTop !== null && scroller.scrollTop !== savedScrollTop) {
    scroller.scrollTop = savedScrollTop;
  }
  return true;
}

/**
 * Returns true when the main caret position is scrolled outside `.live-preview-scroll`.
 */
export function isSelectionOffscreen(view: EditorView): boolean {
  const scroller = view.dom.closest<HTMLElement>('.live-preview-scroll');
  if (!scroller) return false;
  const scrollerRect = scroller.getBoundingClientRect();
  if (scrollerRect.height <= 0) return false;
  const head = view.state.selection.main.head;
  const coords = view.coordsAtPos(head);
  if (coords) {
    return coords.bottom < scrollerRect.top || coords.top > scrollerRect.bottom;
  }
  try {
    const block = view.lineBlockAt(head);
    const top = view.documentTop + block.top;
    const bottom = view.documentTop + block.bottom;
    return bottom < scrollerRect.top || top > scrollerRect.bottom;
  } catch {
    return true;
  }
}

/**
 * Blurs `.cm-content` when a user interacts with a non-unfolding widget (checkbox, copy, lightbox)
 * while the caret sits off-screen so subsequent typing never snaps the viewport unexpectedly.
 */
export function blurIfSelectionOffscreen(view: EditorView): void {
  const isFocused = view.hasFocus || view.root.activeElement === view.contentDOM;
  if (isFocused && isSelectionOffscreen(view)) {
    view.contentDOM.blur();
  }
}

export function measurePosRelTop(
  view: EditorView,
  pos: number,
  scroller: HTMLElement
): number | null {
  try {
    const scrollerTop = scroller.getBoundingClientRect().top;
    const coords = view.coordsAtPos(pos);
    if (coords) return coords.top - scrollerTop;
    const block = view.lineBlockAt(pos);
    return view.documentTop + block.top - scrollerTop;
  } catch {
    return null;
  }
}

/**
 * Compensates `.live-preview-scroll` `scrollTop` by the measured Y shift of `anchorPos`
 * after a selection change causes blocks above it to refold or unfold, keeping the clicked
 * line visually pinned under the mouse pointer.
 */
export function compensateAnchorScroll(
  view: EditorView,
  anchorPos: number,
  beforeRelTop: number,
  scroller: HTMLElement,
  shouldRequestMeasure = true
): number {
  const scrollerHeight = scroller.getBoundingClientRect().height;
  // Only pin anchors that were actually inside the visible viewport before the click
  if (scrollerHeight <= 0 || beforeRelTop < 0 || beforeRelTop > scrollerHeight) return 0;
  const afterRelTop = measurePosRelTop(view, anchorPos, scroller);
  if (afterRelTop === null) return 0;
  const deltaY = afterRelTop - beforeRelTop;
  if (Math.abs(deltaY) < 2) return 0;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const nextScrollTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + deltaY));
  if (Math.abs(nextScrollTop - scroller.scrollTop) >= 1) {
    scroller.scrollTop = nextScrollTop;
    if (shouldRequestMeasure) {
      view.requestMeasure();
    }
  }
  return deltaY;
}

/**
 * Schedules a single guarded follow-up compensation on the next animation frame in case
 * an upper refolded image or Mermaid card settles its height asynchronously.
 * Immediately aborts if the user scrolled or moved selection in the meantime.
 */
export function scheduleAsyncAnchorStabilize(
  view: EditorView,
  anchorPos: number,
  beforeRelTop: number,
  scroller: HTMLElement
): void {
  const expectedScrollTop = scroller.scrollTop;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  scroller.addEventListener('wheel', cancel, { once: true, passive: true });
  window.requestAnimationFrame(() => {
    scroller.removeEventListener('wheel', cancel);
    if (cancelled || !scroller.isConnected) return;
    if (Math.abs(scroller.scrollTop - expectedScrollTop) > 1) return;
    if (view.state.selection.main.head !== anchorPos) return;
    compensateAnchorScroll(view, anchorPos, beforeRelTop, scroller);
  });
}

function isClickOnScrollbarTrack(
  target: HTMLElement,
  clientX: number,
  clientY: number,
  boundary: HTMLElement
): boolean {
  if (clientX <= 0 && clientY <= 0) return false;
  let el: HTMLElement | null = target;
  while (el) {
    const hasHScroll = el.scrollWidth > el.clientWidth + 1 && el.offsetHeight > el.clientHeight + 2;
    const hasVScroll = el.scrollHeight > el.clientHeight + 1 && el.offsetWidth > el.clientWidth + 2;
    if (hasHScroll || hasVScroll) {
      const rect = el.getBoundingClientRect();
      if (hasHScroll && clientY >= rect.top + el.clientTop + el.clientHeight) {
        return true;
      }
      if (hasVScroll && clientX >= rect.left + el.clientLeft + el.clientWidth) {
        return true;
      }
    }
    if (el === boundary) break;
    el = el.parentElement;
  }
  return false;
}

function dedentRawLines(raw: string, indentCols: number): string {
  if (indentCols <= 0) return raw;
  return raw
    .split('\n')
    .map((line) => {
      let cols = 0;
      let idx = 0;
      while (idx < line.length && cols < indentCols) {
        const ch = line.charCodeAt(idx);
        if (ch === 0x20) {
          cols += 1;
          idx += 1;
        } else if (ch === 0x09) {
          const step = 4 - (cols % 4);
          if (cols + step > indentCols) {
            return ' '.repeat(cols + step - indentCols) + line.slice(idx + 1);
          }
          cols += step;
          idx += 1;
        } else {
          break;
        }
      }
      return line.slice(idx);
    })
    .join('\n');
}

function resolveLiveWidgetStart(view: EditorView, dom: HTMLElement): number {
  try {
    const pos = view.posAtDOM(dom);
    return Math.max(0, Math.min(pos, view.state.doc.length));
  } catch {
    return view.state.selection.main.head;
  }
}

function unfoldAtDom(
  view: EditorView,
  dom: HTMLElement,
  rawLength = 0,
  lineRatio = 0,
  clickClientY?: number
): void {
  endActiveCompositionIfNeeded(view);
  const startPos = resolveLiveWidgetStart(view, dom);
  const startLine = view.state.doc.lineAt(startPos);
  let targetPos = startPos;

  if (lineRatio > 0 && rawLength > 0) {
    const endPos = Math.min(view.state.doc.length, startPos + rawLength);
    const endLine = view.state.doc.lineAt(endPos);
    const span = Math.max(0, endLine.number - startLine.number);
    if (span > 0) {
      const targetLineNo = Math.min(
        view.state.doc.lines,
        startLine.number + Math.round(span * Math.max(0, Math.min(1, lineRatio)))
      );
      targetPos = view.state.doc.line(targetLineNo).from;
    }
  }

  const scroller = view.dom.closest<HTMLElement>('.live-preview-scroll');
  let beforeRelTop: number | null = null;
  if (scroller) {
    const scrollerTop = scroller.getBoundingClientRect().top;
    const domRect = dom.getBoundingClientRect();
    const anchorScreenY =
      clickClientY !== undefined && clickClientY > 0
        ? Math.max(domRect.top, Math.min(clickClientY, domRect.bottom))
        : domRect.top + Math.max(0, Math.min(1, lineRatio)) * domRect.height;
    beforeRelTop = anchorScreenY - scrollerTop;
  }

  view.dispatch({
    selection: { anchor: targetPos },
    scrollIntoView: true,
  });

  if (scroller && beforeRelTop !== null) {
    compensateAnchorScroll(view, targetPos, beforeRelTop, scroller);
    scheduleAsyncAnchorStabilize(view, targetPos, beforeRelTop, scroller);
  }
  view.focus();
}

/**
 * Shared link opener for Live Preview (inline links & links inside rendered block widgets).
 * Supports external URLs, intra-document `#heading` jumps, relative paths on saved tabs,
 * and Windows/POSIX absolute local paths even on unsaved tabs, while blocking UNC & unsafe schemes.
 */
export function openLivePreviewLink(
  rawHref: string,
  dirPath: string | null,
  callbacks: LivePreviewWidgetCallbacks
): boolean {
  const href = rawHref.trim();
  if (!href || !SAFE_URI_REGEXP.test(href)) return false;
  if (/^(?:https?:|mailto:|tel:)/i.test(href)) {
    callbacks.onOpenExternal?.(href);
    return true;
  }
  if (href.startsWith('#')) {
    const rawHash = href.slice(1).trim();
    if (!rawHash) return false;
    return Boolean(callbacks.onJumpToHeading?.(rawHash));
  }
  if (isUncPathLike(href)) return false;

  // Block non-file schemes (file:, blob:, data:, etc.) from being treated as relative paths
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(href);
  const hasDrive = /^[a-z]:(?:[/\\]|%5c)/i.test(href);
  const isPosixAbs = /^\/(?!\/)/.test(href);
  if (hasScheme && !hasDrive) return false;
  if (callbacks.onOpenRelativeLink && (hasDrive || isPosixAbs || dirPath)) {
    const [pathPart, hashPart] = href.split('#');
    if (pathPart) {
      const resolved =
        hasDrive || isPosixAbs
          ? resolveLocalPath('', pathPart)
          : resolveLocalPath(dirPath!, pathPart);
      callbacks.onOpenRelativeLink(resolved, hashPart);
      return true;
    }
  }
  return false;
}

function isUsableImageElement(imgEl: HTMLImageElement | null): imgEl is HTMLImageElement {
  return Boolean(
    imgEl &&
      !imgEl.classList.contains('is-broken') &&
      !(imgEl.complete && imgEl.naturalWidth === 0)
  );
}

/**
 * Renders multi-line preview blocks (table, callout, codeblock, mathblock, frontmatter, hr)
 * using Folio's sanitized Markdown renderer. Single-click unfolds raw Markdown source.
 */
export class RenderedBlockWidget extends WidgetType {
  constructor(
    readonly kind: Exclude<LivePreviewBlockKind, 'mermaid' | 'image'>,
    readonly raw: string,
    readonly dirPath: string | null,
    readonly language: Language,
    readonly mermaidTheme: ThemeId,
    readonly frontmatterKeys: readonly string[] | undefined,
    readonly callbacks: LivePreviewWidgetCallbacks,
    readonly fenceIndent = 0
  ) {
    super();
  }

  eq(other: RenderedBlockWidget): boolean {
    const needsMermaidTheme = this.kind === 'callout' && /mermaid/i.test(this.raw);
    return (
      other.kind === this.kind &&
      other.raw === this.raw &&
      other.dirPath === this.dirPath &&
      other.language === this.language &&
      other.fenceIndent === this.fenceIndent &&
      (!needsMermaidTheme || other.mermaidTheme === this.mermaidTheme) &&
      other.callbacks === this.callbacks
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = `cm-lp-block-widget cm-lp-kind-${this.kind}`;
    wrap.setAttribute('data-lp-kind', this.kind);
    const msg = getMessages(this.language);

    if (this.kind === 'hr') {
      const hr = document.createElement('hr');
      hr.className = 'cm-lp-hr';
      wrap.appendChild(hr);
    } else if (this.kind === 'frontmatter') {
      const card = document.createElement('div');
      card.className = 'cm-lp-frontmatter-card';
      const title = document.createElement('span');
      title.className = 'cm-lp-frontmatter-title';
      title.textContent = msg.editor.frontmatterLabel;
      card.appendChild(title);

      const keys = this.frontmatterKeys || [];
      if (keys.length > 0) {
        const list = document.createElement('span');
        list.className = 'cm-lp-frontmatter-keys';
        list.textContent =
          keys.slice(0, 6).join(' · ') + (keys.length > 6 ? ` +${keys.length - 6}` : '');
        card.appendChild(list);
      }
      wrap.appendChild(card);
    } else {
      const body = document.createElement('div');
      body.className = 'md-body cm-lp-rendered-body';
      const sourceForRender =
        this.kind === 'codeblock' && this.fenceIndent > 0
          ? dedentRawLines(this.raw, this.fenceIndent)
          : this.raw;
      const rendered = renderMarkdown(sourceForRender, this.dirPath, this.language);
      body.innerHTML = rendered.html;
      // Strip Read-mode floating Pin buttons & .table-toolbar inside Live Preview widgets
      body.querySelectorAll('.excerpt-pin-btn, .table-toolbar').forEach((el) => el.remove());

      // Render any nested Mermaid fences (for example inside a GitHub Callout)
      body.querySelectorAll<HTMLElement>('.mermaid-canvas[data-mermaid-b64]').forEach((canvas) => {
        const b64 = canvas.getAttribute('data-mermaid-b64') || '';
        let code = '';
        try {
          code = fromBase64(b64);
        } catch {
          return;
        }
        const cacheKey = `${this.mermaidTheme}\0${code}`;
        const cached = getCachedMermaidSvg(cacheKey);
        if (cached) {
          canvas.innerHTML = instantiateUniqueMermaidSvg(cached);
          return;
        }
        const renderId = `folio-lp-mmd-${++mermaidRenderSeq}`;
        void renderMermaidSafe(renderId, code, this.mermaidTheme)
          .then((svg) => {
            const entry = { idPrefix: renderId, svg };
            setCachedMermaidSvg(cacheKey, entry);
            if (wrap.isConnected) {
              canvas.innerHTML = instantiateUniqueMermaidSvg(entry);
              view.requestMeasure();
            }
          })
          .catch((err) => {
            if (!wrap.isConnected) return;
            canvas.innerHTML = '';
            const errBox = document.createElement('div');
            errBox.className = 'mermaid-error';
            errBox.textContent = `${msg.preview.mermaidErrorPrefix} ${err instanceof Error ? err.message : String(err)}`;
            canvas.appendChild(errBox);
            view.requestMeasure();
          });
      });

      wrap.appendChild(body);
    }

    // Mount `</>` edit chip cleanly without overlapping content:
    // - Code blocks: inline inside `.card-header-actions`
    // - Tables: dedicated non-overlapping `.cm-lp-table-bar` above `<table>`
    // - Other blocks: positioned hover badge (HR vertically centered within bounds)
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.setAttribute('data-lp-edit-source', 'true');
    editBtn.title = msg.editor.editBlockSource;
    editBtn.textContent = '</>';
    const codeHeaderActions =
      this.kind === 'codeblock' ? wrap.querySelector<HTMLElement>('.card-header-actions') : null;
    if (codeHeaderActions) {
      editBtn.className = 'cm-lp-code-edit-btn';
      codeHeaderActions.prepend(editBtn);
    } else if (this.kind === 'table') {
      const tableBar = document.createElement('div');
      tableBar.className = 'cm-lp-table-bar';
      editBtn.className = 'cm-lp-table-edit-btn';
      tableBar.appendChild(editBtn);
      wrap.prepend(tableBar);
    } else {
      editBtn.className = 'cm-lp-edit-chip';
      wrap.appendChild(editBtn);
    }

    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Allow dragging horizontal/vertical scrollbars on wide tables, code blocks, or display math
      if (isClickOnScrollbarTrack(target, e.clientX, e.clientY, wrap)) {
        e.stopPropagation();
        return;
      }

      // Allow Copy button inside rendered code blocks without unfolding
      const copyBtn = target.closest<HTMLButtonElement>('.code-copy-btn[data-copy-b64]');
      if (copyBtn) {
        e.preventDefault();
        e.stopPropagation();
        blurIfSelectionOffscreen(view);
        const b64 = copyBtn.getAttribute('data-copy-b64') || '';
        try {
          const text = fromBase64(b64);
          navigator.clipboard
            ?.writeText(text)
            .then(() => {
              if (!copyBtn.dataset.origLabel) {
                copyBtn.dataset.origLabel = copyBtn.textContent || msg.common.copy;
              }
              if (copyBtn.dataset.copyTimer) {
                window.clearTimeout(Number(copyBtn.dataset.copyTimer));
              }
              copyBtn.textContent = msg.common.copied;
              copyBtn.classList.add('copied');
              const id = window.setTimeout(() => {
                if (copyBtn.isConnected) {
                  copyBtn.textContent = copyBtn.dataset.origLabel || msg.common.copy;
                  copyBtn.classList.remove('copied');
                }
                delete copyBtn.dataset.copyTimer;
              }, 1500);
              copyBtn.dataset.copyTimer = String(id);
            })
            .catch(() => {});
        } catch {
          // Ignore malformed code payload
        }
        return;
      }

      // Clicking a nested Mermaid diagram or zoom button inside a callout opens lightbox
      const nestedMermaid = target.closest<HTMLElement>('.mermaid-card');
      if (nestedMermaid && this.callbacks.onOpenLightbox) {
        const svgEl = nestedMermaid.querySelector<SVGElement>('.mermaid-canvas svg');
        if (svgEl) {
          e.preventDefault();
          e.stopPropagation();
          blurIfSelectionOffscreen(view);
          this.callbacks.onOpenLightbox(
            prepareSvgForLightbox(svgEl, msg.preview.mermaidLightboxTitle)
          );
          return;
        }
      }

      // Clicking an inline image inside a table or callout opens lightbox
      const imgEl = target.closest<HTMLImageElement>('img');
      if (isUsableImageElement(imgEl) && !imgEl.closest('a[href]') && this.callbacks.onOpenLightbox) {
        const prepared = prepareImageForLightbox(imgEl, msg.preview.imageLightboxTitle);
        if (prepared) {
          e.preventDefault();
          e.stopPropagation();
          blurIfSelectionOffscreen(view);
          this.callbacks.onOpenLightbox(prepared);
          return;
        }
      }

      // Ctrl/Cmd+Click on a link inside a callout/table opens the link; plain click unfolds source
      const anchor = target.closest<HTMLAnchorElement>('a[href]');
      if (anchor && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        blurIfSelectionOffscreen(view);
        openLivePreviewLink(anchor.getAttribute('href') || '', this.dirPath, this.callbacks);
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      const rect = wrap.getBoundingClientRect();
      const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0;
      const isEditBtn = Boolean(target.closest('[data-lp-edit-source]'));
      unfoldAtDom(view, wrap, this.raw.length, isEditBtn ? 0 : ratio, isEditBtn ? undefined : e.clientY);
    });

    // Always block direct navigation on links inside rendered blocks
    wrap.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('a[href]')) {
        e.preventDefault();
      }
    });

    return wrap;
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'dragover' && event.type !== 'drop';
  }
}

/**
 * Renders Mermaid diagrams inline in Live Preview with a non-overlapping header bar.
 * Single-clicking the rendered diagram opens MediaLightbox; clicking `</>`
 * (or moving the cursor into the block with arrow keys) unfolds raw Mermaid source.
 */
export class MermaidBlockWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly theme: ThemeId,
    readonly language: Language,
    readonly callbacks: LivePreviewWidgetCallbacks
  ) {
    super();
  }

  eq(other: MermaidBlockWidget): boolean {
    return (
      other.code === this.code &&
      other.theme === this.theme &&
      other.language === this.language &&
      other.callbacks === this.callbacks
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const msg = getMessages(this.language);
    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-block-widget cm-lp-kind-mermaid mermaid-card';
    wrap.setAttribute('data-lp-kind', 'mermaid');

    const header = document.createElement('div');
    header.className = 'mermaid-card-header cm-lp-mermaid-header';

    const langLabel = document.createElement('span');
    langLabel.className = 'code-block-lang';
    langLabel.textContent = 'mermaid';

    const actions = document.createElement('div');
    actions.className = 'card-header-actions cm-lp-mermaid-actions';

    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'cm-lp-media-btn';
    zoomBtn.setAttribute('data-lp-zoom', 'true');
    zoomBtn.title = msg.preview.zoomDiagramTitle;
    zoomBtn.textContent = msg.common.zoom;

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'cm-lp-media-btn';
    editBtn.setAttribute('data-lp-edit-source', 'true');
    editBtn.title = msg.editor.editBlockSource;
    editBtn.textContent = '</>';

    actions.append(zoomBtn, editBtn);
    header.append(langLabel, actions);

    const canvas = document.createElement('div');
    canvas.className = 'mermaid-canvas cm-lp-mermaid-canvas';
    canvas.title = msg.preview.zoomDiagramTitle;

    wrap.append(header, canvas);

    const openDiagramLightbox = () => {
      const svgEl = canvas.querySelector<SVGElement>('svg');
      if (svgEl && this.callbacks.onOpenLightbox) {
        blurIfSelectionOffscreen(view);
        this.callbacks.onOpenLightbox(
          prepareSvgForLightbox(svgEl, msg.preview.mermaidLightboxTitle)
        );
        return true;
      }
      return false;
    };

    const cacheKey = `${this.theme}\0${this.code}`;
    const cachedSvg = getCachedMermaidSvg(cacheKey);
    if (cachedSvg) {
      canvas.innerHTML = instantiateUniqueMermaidSvg(cachedSvg);
    } else {
      const loading = document.createElement('div');
      loading.className = 'mermaid-loading';
      loading.textContent = msg.preview.mermaidRendering;
      canvas.appendChild(loading);

      const renderId = `folio-lp-mmd-${++mermaidRenderSeq}`;
      void renderMermaidSafe(renderId, this.code, this.theme)
        .then((svg) => {
          // renderMermaidSafe enforces Mermaid securityLevel='strict' while preserving SVG <style> rules
          const entry = { idPrefix: renderId, svg };
          setCachedMermaidSvg(cacheKey, entry);
          if (wrap.isConnected) {
            canvas.classList.remove('is-error');
            canvas.innerHTML = instantiateUniqueMermaidSvg(entry);
            view.requestMeasure();
          }
        })
        .catch((err) => {
          if (!wrap.isConnected) return;
          canvas.classList.add('is-error');
          canvas.innerHTML = '';
          const errBox = document.createElement('div');
          errBox.className = 'mermaid-error';
          errBox.textContent = `${msg.preview.mermaidErrorPrefix} ${err instanceof Error ? err.message : String(err)}`;
          canvas.appendChild(errBox);
          view.requestMeasure();
        });
    }

    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Allow dragging horizontal scrollbar on wide diagrams without opening Lightbox or unfolding
      if (isClickOnScrollbarTrack(target, e.clientX, e.clientY, wrap)) {
        e.stopPropagation();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      if (target.closest('[data-lp-edit-source]')) {
        unfoldAtDom(view, wrap, 0, 0);
        return;
      }

      if (target.closest('[data-lp-zoom]') || target.closest('.cm-lp-mermaid-canvas')) {
        if (!openDiagramLightbox()) {
          // If diagram failed to parse or hasn't rendered an SVG, clicking unfolds source for editing
          unfoldAtDom(view, wrap, 0, 0, e.clientY);
        }
        return;
      }

      unfoldAtDom(view, wrap, 0, 0, e.clientY);
    });

    return wrap;
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'dragover' && event.type !== 'drop';
  }
}

/**
 * Renders standalone block images (`![alt](src)`).
 * Single-clicking the image opens MediaLightbox; clicking the hover `</>` button
 * (or moving cursor onto the line via arrow keys) unfolds raw Markdown image syntax.
 */
export class ImageBlockWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly rawSrc: string,
    readonly title: string | undefined,
    readonly dirPath: string | null,
    readonly language: Language,
    readonly callbacks: LivePreviewWidgetCallbacks
  ) {
    super();
  }

  eq(other: ImageBlockWidget): boolean {
    return (
      other.alt === this.alt &&
      other.rawSrc === this.rawSrc &&
      other.title === this.title &&
      other.dirPath === this.dirPath &&
      other.language === this.language &&
      other.callbacks === this.callbacks
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const msg = getMessages(this.language);
    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-block-widget cm-lp-kind-image';
    wrap.setAttribute('data-lp-kind', 'image');

    const resolvedSrc = resolveLivePreviewImageSrc(this.rawSrc, this.dirPath);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'cm-lp-media-btn cm-lp-image-edit-btn';
    editBtn.setAttribute('data-lp-edit-source', 'true');
    editBtn.title = msg.editor.editBlockSource;
    editBtn.textContent = '</>';
    wrap.appendChild(editBtn);

    const mountBrokenFallback = () => {
      wrap.classList.add('is-broken');
      if (!wrap.querySelector('.cm-lp-broken-image')) {
        const broken = document.createElement('div');
        broken.className = 'cm-lp-broken-image';
        broken.textContent = `![${this.alt}](${this.rawSrc})`;
        wrap.appendChild(broken);
      }
    };

    if (resolvedSrc) {
      const img = document.createElement('img');
      img.className = 'cm-lp-block-img';
      img.src = resolvedSrc;
      img.alt = this.alt;
      if (this.title) img.title = this.title;
      img.draggable = false;
      img.addEventListener('load', () => {
        if (wrap.isConnected) view.requestMeasure();
      });
      img.addEventListener('error', () => {
        img.classList.add('is-broken');
        mountBrokenFallback();
        if (wrap.isConnected) view.requestMeasure();
      });
      wrap.appendChild(img);
    } else {
      mountBrokenFallback();
    }

    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();

      if (target.closest('[data-lp-edit-source]')) {
        unfoldAtDom(view, wrap, 0, 0);
        return;
      }

      const imgEl = target.closest<HTMLImageElement>('img.cm-lp-block-img');
      if (isUsableImageElement(imgEl) && this.callbacks.onOpenLightbox) {
        const prepared = prepareImageForLightbox(imgEl, msg.preview.imageLightboxTitle);
        if (prepared) {
          blurIfSelectionOffscreen(view);
          this.callbacks.onOpenLightbox(prepared);
          return;
        }
      }

      unfoldAtDom(view, wrap, 0, 0, e.clientY);
    });

    return wrap;
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'dragover' && event.type !== 'drop';
  }
}

/**
 * Renders an inline image embedded inside a paragraph (`text ![alt](src) text`)
 * or a linked badge image (`[![Badge](img)](url)`).
 * Single-clicking standalone inline images opens MediaLightbox; linked badges open their link on Ctrl/Cmd+Click.
 */
export class InlineImageWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly rawSrc: string,
    readonly title: string | undefined,
    readonly dirPath: string | null,
    readonly language: Language,
    readonly callbacks: LivePreviewWidgetCallbacks,
    readonly linkHref?: string
  ) {
    super();
  }

  eq(other: InlineImageWidget): boolean {
    return (
      other.alt === this.alt &&
      other.rawSrc === this.rawSrc &&
      other.title === this.title &&
      other.dirPath === this.dirPath &&
      other.language === this.language &&
      other.callbacks === this.callbacks &&
      other.linkHref === this.linkHref
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const msg = getMessages(this.language);
    const span = document.createElement('span');
    span.className = this.linkHref
      ? 'cm-lp-inline-img-wrap cm-lp-link cm-lp-linked-badge'
      : 'cm-lp-inline-img-wrap';
    if (this.linkHref) {
      span.setAttribute('data-lp-href', this.linkHref);
    }

    const mountBrokenInline = () => {
      span.classList.add('is-broken');
      if (!span.querySelector('.cm-lp-broken-inline-image')) {
        const fallback = document.createElement('span');
        fallback.className = 'cm-lp-broken-inline-image';
        fallback.textContent = `![${this.alt}](${this.rawSrc})`;
        span.appendChild(fallback);
      }
    };

    const resolvedSrc = resolveLivePreviewImageSrc(this.rawSrc, this.dirPath);
    if (resolvedSrc) {
      const img = document.createElement('img');
      img.className = 'cm-lp-inline-img';
      img.src = resolvedSrc;
      img.alt = this.alt;
      if (this.title) img.title = this.title;
      img.draggable = false;
      img.addEventListener('load', () => {
        if (span.isConnected) view.requestMeasure();
      });
      img.addEventListener('error', () => {
        img.classList.add('is-broken');
        mountBrokenInline();
        if (span.isConnected) view.requestMeasure();
      });
      span.appendChild(img);
    } else {
      mountBrokenInline();
    }

    span.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      if (this.linkHref) {
        if (e.ctrlKey || e.metaKey) {
          blurIfSelectionOffscreen(view);
          openLivePreviewLink(this.linkHref, this.dirPath, this.callbacks);
          return;
        }
        // Linked badge images do not open Lightbox on plain click; unfold for editing instead
        unfoldAtDom(view, span, 0, 0, e.clientY);
        return;
      }

      const imgEl = span.querySelector<HTMLImageElement>('img.cm-lp-inline-img');
      if (isUsableImageElement(imgEl) && this.callbacks.onOpenLightbox) {
        const prepared = prepareImageForLightbox(imgEl, msg.preview.imageLightboxTitle);
        if (prepared) {
          blurIfSelectionOffscreen(view);
          this.callbacks.onOpenLightbox(prepared);
          return;
        }
      }
      unfoldAtDom(view, span, 0, 0, e.clientY);
    });

    return span;
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'dragover' && event.type !== 'drop';
  }
}

/**
 * Renders inline KaTeX math (`$E = mc^2$`) on inactive lines.
 */
export class InlineMathWidget extends WidgetType {
  constructor(readonly formula: string) {
    super();
  }

  eq(other: InlineMathWidget): boolean {
    return other.formula === this.formula;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-lp-inline-math';
    try {
      span.innerHTML = sanitizeRenderedHtml(
        katex.renderToString(this.formula, {
          throwOnError: false,
          displayMode: false,
          strict: false,
        })
      );
    } catch {
      span.textContent = `$${this.formula}$`;
    }

    span.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      unfoldAtDom(view, span, 0, 0, e.clientY);
    });
    return span;
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'dragover' && event.type !== 'drop';
  }
}

/**
 * Interactive task checkbox widget (`- [ ]` / `- [x]`, including inside blockquotes `> - [ ]`).
 * Clicking toggles `[ ]` <-> `[x]` directly in the live Markdown document without unfolding.
 */
export class TaskCheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const label = document.createElement('span');
    label.className = 'cm-lp-task-box-wrap';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-lp-task-checkbox';
    input.checked = this.checked;
    input.tabIndex = -1;
    input.addEventListener('click', (e) => e.preventDefault());
    label.appendChild(input);

    label.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      blurIfSelectionOffscreen(view);
      const pos = resolveLiveWidgetStart(view, label);
      const line = view.state.doc.lineAt(pos);
      const m = line.text.match(/^((?: {0,3}>[ \t]?)*[ \t]*[-*+][ \t]+\[)([ xX])(\])/);
      if (!m) return;
      const bracketCharPos = line.from + m[1].length;
      const nextChar = m[2].toLowerCase() === 'x' ? ' ' : 'x';
      view.dispatch({
        changes: { from: bracketCharPos, to: bracketCharPos + 1, insert: nextChar },
      });
    });

    return label;
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'dragover' && event.type !== 'drop';
  }
}

/**
 * Clean typographic bullet dot replacing raw `-`/`*`/`+` markers on inactive lines.
 */
export class BulletDotWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-lp-bullet-dot';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
}

export function createBlockWidget(
  block: LivePreviewBlock,
  dirPath: string | null,
  language: Language,
  mermaidTheme: ThemeId,
  callbacks: LivePreviewWidgetCallbacks
): WidgetType {
  if (block.kind === 'mermaid') {
    return new MermaidBlockWidget(block.meta?.code || '', mermaidTheme, language, callbacks);
  }
  if (block.kind === 'image') {
    return new ImageBlockWidget(
      block.meta?.alt || '',
      block.meta?.src || '',
      block.meta?.title,
      dirPath,
      language,
      callbacks
    );
  }
  return new RenderedBlockWidget(
    block.kind,
    block.raw,
    dirPath,
    language,
    mermaidTheme,
    block.meta?.frontmatterKeys,
    callbacks,
    block.meta?.fenceIndent ?? 0
  );
}
