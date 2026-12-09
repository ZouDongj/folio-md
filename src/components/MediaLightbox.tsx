import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../lib/escapeStack';
import { getMessages } from '../lib/i18n';
import {
  LIGHTBOX_DRAG_THRESHOLD,
  LIGHTBOX_ZOOM_STEP,
  MAX_LIGHTBOX_ZOOM,
  MIN_LIGHTBOX_ZOOM,
  clampLightboxZoom,
  computeAnchoredWheelZoom,
  computeInitialFitZoom,
  type LightboxPan,
} from '../lib/lightboxMath';
import type { Language } from '../types';

export type MediaLightboxItem =
  | {
      kind: 'svg';
      title: string;
      svgHtml: string;
      naturalWidth: number;
      naturalHeight: number;
    }
  | {
      kind: 'image';
      title: string;
      src: string;
      alt: string;
      naturalWidth: number;
      naturalHeight: number;
    };

export function prepareSvgForLightbox(svgEl: SVGElement, title: string): MediaLightboxItem {
  const clone = svgEl.cloneNode(true) as SVGElement;
  const vb = svgEl.getAttribute('viewBox');
  let naturalWidth = 0;
  let naturalHeight = 0;

  if (vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      naturalWidth = parts[2];
      naturalHeight = parts[3];
    }
  }
  if (!naturalWidth || !naturalHeight) {
    const rect = svgEl.getBoundingClientRect();
    naturalWidth = Math.max(120, Math.round(rect.width) || 400);
    naturalHeight = Math.max(80, Math.round(rect.height) || 240);
  }

  // Strip Mermaid's inline max-width constraint so vector scaling works cleanly at any zoom
  clone.style.removeProperty('max-width');
  clone.style.removeProperty('max-height');
  clone.setAttribute('width', String(Math.round(naturalWidth)));
  clone.setAttribute('height', String(Math.round(naturalHeight)));

  return {
    kind: 'svg',
    title,
    svgHtml: clone.outerHTML,
    naturalWidth,
    naturalHeight,
  };
}

export function prepareImageForLightbox(
  imgEl: HTMLImageElement,
  fallbackTitle: string
): MediaLightboxItem | null {
  const src = imgEl.currentSrc || imgEl.getAttribute('src') || '';
  if (!src) return null;
  const rect = imgEl.getBoundingClientRect();
  const naturalWidth = imgEl.naturalWidth || Math.max(120, Math.round(rect.width) || 640);
  const naturalHeight = imgEl.naturalHeight || Math.max(80, Math.round(rect.height) || 480);
  const alt = (imgEl.getAttribute('alt') || '').trim();
  return {
    kind: 'image',
    title: alt || fallbackTitle,
    src,
    alt,
    naturalWidth,
    naturalHeight,
  };
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('.ProseMirror'))
  );
}

interface LightboxViewState {
  zoom: number;
  pan: LightboxPan;
  animate: boolean;
}

interface MediaLightboxProps {
  item: MediaLightboxItem | null;
  language: Language;
  onClose: () => void;
}

export const MediaLightbox: React.FC<MediaLightboxProps> = ({ item, language, onClose }) => {
  const msg = getMessages(language);
  const modalRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<LightboxViewState>({
    zoom: 1,
    pan: { x: 0, y: 0 },
    animate: false,
  });
  const [isPanning, setIsPanning] = useState(false);
  const [measuredDims, setMeasuredDims] = useState<{ w: number; h: number } | null>(null);

  const viewRef = useRef(view);
  viewRef.current = view;
  const userZoomedRef = useRef(false);
  const panOriginRef = useRef<{
    x: number;
    y: number;
    panX: number;
    panY: number;
    pointerId: number;
  } | null>(null);
  const draggedRef = useRef(false);
  const pointerDownOnBlankRef = useRef(false);
  const backdropPointerDownRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const computeFitFor = useCallback(
    (target: MediaLightboxItem, overrideDims?: { w: number; h: number } | null): number => {
      const body = bodyRef.current;
      const stageW = (body?.clientWidth || Math.min(window.innerWidth * 0.92, 1320)) - 72;
      const stageH = (body?.clientHeight || Math.min(window.innerHeight * 0.86, 880) - 52) - 72;
      const w = overrideDims?.w || target.naturalWidth;
      const h = overrideDims?.h || target.naturalHeight;
      return computeInitialFitZoom(target.kind, w, h, stageW, stageH);
    },
    []
  );

  // Measure actual `.lightbox-body` dimensions synchronously before first paint (keeping render pure)
  // and move keyboard focus into the dialog so keystrokes never leak into editors behind the backdrop.
  useLayoutEffect(() => {
    if (!item) {
      setMeasuredDims(null);
      setIsPanning(false);
      panOriginRef.current = null;
      draggedRef.current = false;
      pointerDownOnBlankRef.current = false;
      backdropPointerDownRef.current = false;
      userZoomedRef.current = false;
      const prevFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prevFocus && prevFocus.isConnected) {
        prevFocus.focus();
      }
      return;
    }

    if (!previousFocusRef.current && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }
    setMeasuredDims(null);
    setIsPanning(false);
    userZoomedRef.current = false;
    draggedRef.current = false;
    pointerDownOnBlankRef.current = false;
    backdropPointerDownRef.current = false;
    panOriginRef.current = null;
    setView({
      zoom: computeFitFor(item, null),
      pan: { x: 0, y: 0 },
      animate: false,
    });
    modalRef.current?.focus({ preventScroll: true });
  }, [item, computeFitFor]);

  const handleFit = useCallback(() => {
    if (!item) return;
    userZoomedRef.current = true;
    setView({
      zoom: computeFitFor(item, measuredDims),
      pan: { x: 0, y: 0 },
      animate: true,
    });
  }, [item, measuredDims, computeFitFor]);

  const handleActual = useCallback(() => {
    userZoomedRef.current = true;
    setView({
      zoom: 1,
      pan: { x: 0, y: 0 },
      animate: true,
    });
  }, []);

  const stepZoom = useCallback((delta: number) => {
    userZoomedRef.current = true;
    setView((prev) => ({
      zoom: clampLightboxZoom(prev.zoom + delta),
      pan: prev.pan,
      animate: true,
    }));
  }, []);

  // Register at MODAL tier so opening CommandPalette above Lightbox dismisses in strict LIFO order.
  useEscapeLayer(Boolean(item), onClose, ESCAPE_PRIORITY.MODAL);

  // Keyboard zoom shortcuts while lightbox is open (never intercepting typing in overlays like CommandPalette)
  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableEventTarget(e.target)) return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        stepZoom(LIGHTBOX_ZOOM_STEP);
      } else if (e.key === '-') {
        e.preventDefault();
        stepZoom(-LIGHTBOX_ZOOM_STEP);
      } else if (e.key === '0') {
        e.preventDefault();
        handleFit();
      } else if (e.key === '1') {
        e.preventDefault();
        handleActual();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, stepZoom, handleFit, handleActual]);

  // Attach non-passive wheel listener so mouse-wheel zooming never scrolls the background document,
  // and update combined { zoom, pan } functionally so rapid wheel ticks never overwrite each other.
  useEffect(() => {
    const body = bodyRef.current;
    if (!item || !body) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.deltaY === 0) return;
      userZoomedRef.current = true;
      const rect = body.getBoundingClientRect();
      const cursorX = e.clientX - (rect.left + rect.width / 2);
      const cursorY = e.clientY - (rect.top + rect.height / 2);
      setView((prev) => {
        const next = computeAnchoredWheelZoom(prev.zoom, prev.pan, e.deltaY, cursorX, cursorY);
        return { zoom: next.zoom, pan: next.pan, animate: false };
      });
    };
    body.addEventListener('wheel', onWheel, { passive: false });
    return () => body.removeEventListener('wheel', onWheel);
  }, [item]);

  // Guarantee drag state cleans up even if pointer is released outside `.lightbox-body` pre-threshold or window blurs
  useEffect(() => {
    if (!item) return;
    const clearPanGesture = (e?: Event) => {
      const origin = panOriginRef.current;
      if (!origin) return;
      if (e instanceof PointerEvent && e.pointerId !== origin.pointerId) return;
      panOriginRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('pointerup', clearPanGesture);
    window.addEventListener('pointercancel', clearPanGesture);
    window.addEventListener('blur', clearPanGesture);
    return () => {
      window.removeEventListener('pointerup', clearPanGesture);
      window.removeEventListener('pointercancel', clearPanGesture);
      window.removeEventListener('blur', clearPanGesture);
    };
  }, [item]);

  if (!item) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    draggedRef.current = false;
    pointerDownOnBlankRef.current = e.target === e.currentTarget;
    panOriginRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: viewRef.current.pan.x,
      panY: viewRef.current.pan.y,
      pointerId: e.pointerId,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = panOriginRef.current;
    if (!origin || e.pointerId !== origin.pointerId) return;
    const dx = e.clientX - origin.x;
    const dy = e.clientY - origin.y;
    if (!draggedRef.current && Math.hypot(dx, dy) >= LIGHTBOX_DRAG_THRESHOLD) {
      draggedRef.current = true;
      setIsPanning(true);
      try {
        e.currentTarget.setPointerCapture(origin.pointerId);
      } catch {
        // ignore if capture unsupported
      }
    }
    if (draggedRef.current) {
      setView((prev) => ({
        zoom: prev.zoom,
        pan: { x: origin.panX + dx, y: origin.panY + dy },
        animate: false,
      }));
    }
  };

  const endPan = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = panOriginRef.current;
    if (!origin || e.pointerId !== origin.pointerId) return;
    if (draggedRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if not captured
      }
    }
    panOriginRef.current = null;
    setIsPanning(false);
  };

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const wasBlankClick = pointerDownOnBlankRef.current && e.target === e.currentTarget;
    pointerDownOnBlankRef.current = false;
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    // Clicking blank space around the zoomed image/diagram dismisses and restores cleanly
    if (wasBlankClick) {
      onClose();
    }
  };

  const handleMediaDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const fitZoom = computeFitFor(item, measuredDims);
    userZoomedRef.current = true;
    const cur = viewRef.current;
    if (
      Math.abs(cur.zoom - fitZoom) < 0.08 &&
      Math.abs(cur.pan.x) < 4 &&
      Math.abs(cur.pan.y) < 4
    ) {
      const target = Math.abs(fitZoom - 1) < 0.08 ? 2 : 1;
      setView({ zoom: target, pan: { x: 0, y: 0 }, animate: true });
    } else {
      setView({ zoom: fitZoom, pan: { x: 0, y: 0 }, animate: true });
    }
  };

  const stageClass = `lightbox-stage ${view.animate && !isPanning ? 'is-animated' : ''}`;

  return (
    <div
      className={`lightbox-backdrop lightbox-kind-${item.kind}`}
      data-lightbox-kind={item.kind}
      onPointerDown={(e) => {
        backdropPointerDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropPointerDownRef.current) {
          onClose();
        }
        backdropPointerDownRef.current = false;
      }}
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
    >
      <div
        ref={modalRef}
        className="lightbox-modal"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lightbox-header">
          <span className="lightbox-title" title={item.title}>
            {item.title}
          </span>
          <div className="lightbox-controls">
            <button
              type="button"
              className="icon-btn"
              data-lightbox-action="zoom-out"
              onClick={() => stepZoom(-LIGHTBOX_ZOOM_STEP)}
              title={msg.preview.zoomOutTitle}
              aria-label={msg.preview.zoomOutTitle}
              disabled={view.zoom <= MIN_LIGHTBOX_ZOOM}
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="lightbox-zoom-pill"
              data-lightbox-action="zoom-reset"
              onClick={handleFit}
              title={msg.preview.zoomFit}
            >
              {Math.round(view.zoom * 100)}%
            </button>
            <button
              type="button"
              className="icon-btn"
              data-lightbox-action="zoom-in"
              onClick={() => stepZoom(LIGHTBOX_ZOOM_STEP)}
              title={msg.preview.zoomInTitle}
              aria-label={msg.preview.zoomInTitle}
              disabled={view.zoom >= MAX_LIGHTBOX_ZOOM}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="lightbox-action-btn"
              data-lightbox-action="zoom-fit"
              onClick={handleFit}
            >
              {msg.preview.zoomFit}
            </button>
            <button
              type="button"
              className="lightbox-action-btn"
              data-lightbox-action="zoom-actual"
              onClick={handleActual}
            >
              {msg.preview.zoomActual}
            </button>
            <span className="lightbox-divider" aria-hidden="true" />
            <button
              type="button"
              className="icon-btn"
              data-lightbox-action="close"
              onClick={onClose}
              title={msg.common.close}
              aria-label={msg.common.close}
            >
              <X size={15} />
            </button>
          </div>
        </div>
        <div
          ref={bodyRef}
          className={`lightbox-body ${isPanning ? 'is-panning' : ''}`}
          onClick={handleBodyClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endPan}
          onPointerCancel={endPan}
          onLostPointerCapture={() => {
            panOriginRef.current = null;
            setIsPanning(false);
          }}
        >
          {item.kind === 'svg' ? (
            <div
              className={stageClass}
              style={{
                transform: `translate(${view.pan.x}px, ${view.pan.y}px) scale(${view.zoom})`,
              }}
              onDoubleClick={handleMediaDoubleClick}
              dangerouslySetInnerHTML={{ __html: item.svgHtml }}
            />
          ) : (
            <div
              className={stageClass}
              style={{
                transform: `translate(${view.pan.x}px, ${view.pan.y}px) scale(${view.zoom})`,
              }}
              onDoubleClick={handleMediaDoubleClick}
            >
              <img
                src={item.src}
                alt={item.alt}
                draggable={false}
                className="lightbox-image"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    const dims = { w: img.naturalWidth, h: img.naturalHeight };
                    setMeasuredDims(dims);
                    if (!userZoomedRef.current) {
                      setView({
                        zoom: computeFitFor(item, dims),
                        pan: { x: 0, y: 0 },
                        animate: false,
                      });
                    }
                  }
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
