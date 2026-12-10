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

/**
 * Resolves a Markdown image destination into a safe renderable URL (`folio-file://` for local paths).
 * Returns null if the URI scheme is unsafe (e.g. `javascript:`).
 */
export function resolveLivePreviewImageSrc(rawSrc: string, dirPath: string | null): string | null {
  const trimmed = rawSrc.trim();
  if (!trimmed || /^[\\/]{2}/.test(trimmed) || !SAFE_URI_REGEXP.test(trimmed)) return null;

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

function resolveLiveWidgetStart(view: EditorView, dom: HTMLElement): number {
  try {
    const pos = view.posAtDOM(dom);
    return Math.max(0, Math.min(pos, view.state.doc.length));
  } catch {
    return view.state.selection.main.head;
  }
}

function unfoldAtDom(view: EditorView, dom: HTMLElement, rawLength = 0, lineRatio = 0): void {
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

  view.dispatch({
    selection: { anchor: targetPos },
  });
  view.focus();
}

/**
 * Shared link opener for Live Preview (inline links & links inside rendered block widgets).
 * Rejects non-file URI schemes before resolving relative paths against `dirPath`.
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
  if (href.startsWith('#')) return false;
  // Block non-file schemes (file:, blob:, data:, etc.) from being treated as relative paths
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(href);
  const hasDrive = /^[a-z]:(?:[/\\]|%5c)/i.test(href);
  if (hasScheme && !hasDrive) return false;
  if (dirPath && callbacks.onOpenRelativeLink) {
    const [pathPart, hashPart] = href.split('#');
    if (pathPart) {
      const resolved = hasDrive ? resolveLocalPath('', pathPart) : resolveLocalPath(dirPath, pathPart);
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
    readonly callbacks: LivePreviewWidgetCallbacks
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
        list.textContent = keys.slice(0, 6).join(' · ') + (keys.length > 6 ? ` +${keys.length - 6}` : '');
        card.appendChild(list);
      }
      wrap.appendChild(card);
    } else {
      const body = document.createElement('div');
      body.className = 'md-body cm-lp-rendered-body';
      const rendered = renderMarkdown(this.raw, this.dirPath, this.language);
      body.innerHTML = rendered.html;
      // Hide floating Pin buttons & table toolbars inside live preview editor widgets to keep editing chrome quiet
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

    // Floating hover badge hinting click-to-edit (code blocks mount it cleanly inside .card-header-actions)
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
    } else {
      editBtn.className = 'cm-lp-edit-chip';
      wrap.appendChild(editBtn);
    }

    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Allow Copy button inside rendered code blocks without unfolding (skip mermaid zoom buttons)
      const copyBtn = target.closest<HTMLButtonElement>('.code-copy-btn[data-copy-b64]');
      if (copyBtn) {
        e.preventDefault();
        e.stopPropagation();
        const b64 = copyBtn.getAttribute('data-copy-b64') || '';
        try {
          const text = fromBase64(b64);
          navigator.clipboard?.writeText(text).then(() => {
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
          }).catch(() => {});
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
          this.callbacks.onOpenLightbox(prepared);
          return;
        }
      }

      // Ctrl/Cmd+Click on a link inside a callout/table opens the link; plain click unfolds source
      const anchor = target.closest<HTMLAnchorElement>('a[href]');
      if (anchor && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        openLivePreviewLink(anchor.getAttribute('href') || '', this.dirPath, this.callbacks);
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      const rect = wrap.getBoundingClientRect();
      const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0;
      unfoldAtDom(view, wrap, this.raw.length, target.closest('[data-lp-edit-source]') ? 0 : ratio);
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

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Renders Mermaid diagrams inline in Live Preview.
 * Single-clicking the rendered diagram opens MediaLightbox; clicking the hover `</>` button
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

    const toolbar = document.createElement('div');
    toolbar.className = 'cm-lp-media-actions';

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

    toolbar.append(zoomBtn, editBtn);

    const canvas = document.createElement('div');
    canvas.className = 'mermaid-canvas cm-lp-mermaid-canvas';
    canvas.title = msg.preview.zoomDiagramTitle;

    wrap.append(toolbar, canvas);

    const openDiagramLightbox = () => {
      const svgEl = canvas.querySelector<SVGElement>('svg');
      if (svgEl && this.callbacks.onOpenLightbox) {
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

      if (target.closest('[data-lp-zoom]') || target.closest('.cm-lp-mermaid-canvas')) {
        if (!openDiagramLightbox()) {
          // If diagram failed to parse or hasn't rendered an SVG, clicking unfolds source for editing
          unfoldAtDom(view, wrap, 0, 0);
        }
        return;
      }

      unfoldAtDom(view, wrap, 0, 0);
    });

    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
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
        if (wrap.isConnected) view.requestMeasure();
      });
      wrap.appendChild(img);
    } else {
      const broken = document.createElement('div');
      broken.className = 'cm-lp-broken-image';
      broken.textContent = `![${this.alt}](${this.rawSrc})`;
      wrap.appendChild(broken);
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
          this.callbacks.onOpenLightbox(prepared);
          return;
        }
      }

      unfoldAtDom(view, wrap, 0, 0);
    });

    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Renders an inline image embedded inside a paragraph (`text ![alt](src) text`).
 * Single-clicking the image opens MediaLightbox.
 */
export class InlineImageWidget extends WidgetType {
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

  eq(other: InlineImageWidget): boolean {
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
    const span = document.createElement('span');
    span.className = 'cm-lp-inline-img-wrap';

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
        if (span.isConnected) view.requestMeasure();
      });
      span.appendChild(img);
    } else {
      span.textContent = `![${this.alt}](${this.rawSrc})`;
    }

    span.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const imgEl = span.querySelector<HTMLImageElement>('img.cm-lp-inline-img');
      if (isUsableImageElement(imgEl) && this.callbacks.onOpenLightbox) {
        const prepared = prepareImageForLightbox(imgEl, msg.preview.imageLightboxTitle);
        if (prepared) {
          this.callbacks.onOpenLightbox(prepared);
          return;
        }
      }
      unfoldAtDom(view, span, 0, 0);
    });

    return span;
  }

  ignoreEvent(): boolean {
    return true;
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
      unfoldAtDom(view, span, 0);
    });
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Interactive task checkbox widget (`- [ ]` / `- [x]`).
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
      const pos = resolveLiveWidgetStart(view, label);
      const line = view.state.doc.lineAt(pos);
      const m = line.text.match(/^([ \t]*[-*+][ \t]+\[)([ xX])(\])/);
      if (!m) return;
      const bracketCharPos = line.from + m[1].length;
      const nextChar = m[2].toLowerCase() === 'x' ? ' ' : 'x';
      view.dispatch({
        changes: { from: bracketCharPos, to: bracketCharPos + 1, insert: nextChar },
      });
    });

    return label;
  }

  ignoreEvent(): boolean {
    return true;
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
    callbacks
  );
}
