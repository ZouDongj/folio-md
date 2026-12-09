export const MIN_LIGHTBOX_ZOOM = 0.25;
export const MAX_LIGHTBOX_ZOOM = 8;
export const LIGHTBOX_ZOOM_STEP = 0.25;
export const LIGHTBOX_WHEEL_FACTOR = 1.12;
export const LIGHTBOX_DRAG_THRESHOLD = 5;

export interface LightboxPan {
  x: number;
  y: number;
}

export function clampLightboxZoom(zoom: number): number {
  const rounded = Math.round(zoom * 100) / 100;
  return Math.max(MIN_LIGHTBOX_ZOOM, Math.min(MAX_LIGHTBOX_ZOOM, rounded));
}

/**
 * Computes initial fit zoom for a media item inside a viewport stage.
 * Compact Mermaid SVGs enlarge cleanly up to 2.25x; images enlarge modestly up to 1.5x
 * and large assets shrink cleanly to fit the stage.
 */
export function computeInitialFitZoom(
  kind: 'svg' | 'image',
  naturalWidth: number,
  naturalHeight: number,
  stageWidth: number,
  stageHeight: number
): number {
  if (naturalWidth <= 0 || naturalHeight <= 0 || stageWidth <= 0 || stageHeight <= 0) {
    return 1;
  }
  const fitW = stageWidth / naturalWidth;
  const fitH = stageHeight / naturalHeight;
  const rawFit = Math.min(fitW, fitH);
  const target =
    kind === 'svg'
      ? rawFit >= 1
        ? Math.min(rawFit * 0.82, 2.25)
        : Math.max(rawFit, MIN_LIGHTBOX_ZOOM)
      : rawFit >= 1
        ? Math.min(rawFit * 0.88, 1.5)
        : Math.max(rawFit * 0.92, MIN_LIGHTBOX_ZOOM);
  const snapped = Math.round(target * 20) / 20;
  return Math.max(MIN_LIGHTBOX_ZOOM, Math.min(MAX_LIGHTBOX_ZOOM, snapped));
}

/**
 * Zooms toward a cursor point expressed relative to the stage center,
 * keeping the media point under the pointer stationary.
 */
export function computeAnchoredWheelZoom(
  oldZoom: number,
  oldPan: LightboxPan,
  deltaY: number,
  cursorOffsetX: number,
  cursorOffsetY: number
): { zoom: number; pan: LightboxPan } {
  if (deltaY === 0 || oldZoom <= 0) {
    return { zoom: oldZoom, pan: oldPan };
  }
  const factor = deltaY < 0 ? LIGHTBOX_WHEEL_FACTOR : 1 / LIGHTBOX_WHEEL_FACTOR;
  const nextZoom = clampLightboxZoom(oldZoom * factor);
  if (nextZoom === oldZoom) {
    return { zoom: oldZoom, pan: oldPan };
  }
  const ratio = nextZoom / oldZoom;
  return {
    zoom: nextZoom,
    pan: {
      x: Math.round((cursorOffsetX - (cursorOffsetX - oldPan.x) * ratio) * 100) / 100,
      y: Math.round((cursorOffsetY - (cursorOffsetY - oldPan.y) * ratio) * 100) / 100,
    },
  };
}
