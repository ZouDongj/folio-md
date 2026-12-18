const fs = require('fs');
const path = require('path');

const PIN_COLLAPSED_HEIGHT = 42;
const MAX_PIN_ITEMS = 20;

const DEFAULT_PIN_BOUNDS = {
  width: 390,
  height: 430,
  expandedHeight: 430,
  collapsed: false,
  alwaysOnTop: true,
  opacity: 1,
};

function createDefaultPinState() {
  return {
    items: [],
    activeId: null,
    bounds: { ...DEFAULT_PIN_BOUNDS },
  };
}

function clampNumber(val, min, max, fallback) {
  const n = typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : fallback;
  return Math.max(min, Math.min(max, n));
}

function clampPinOpacity(rawOpacity) {
  return typeof rawOpacity === 'number' && Number.isFinite(rawOpacity)
    ? Math.round(Math.max(0.45, Math.min(1, rawOpacity)) * 100) / 100
    : 1;
}

/**
 * Ensures the floating desktop reference window always appears within a visible display workArea,
 * safely recovering onto the primary display if an external monitor was disconnected.
 */
function clampPinBounds(rawBounds, displays = [], primaryDisplay = null) {
  const base = { ...DEFAULT_PIN_BOUNDS, ...(rawBounds || {}) };
  const collapsed = Boolean(base.collapsed);
  const alwaysOnTop = base.alwaysOnTop !== false;
  const opacity = clampPinOpacity(base.opacity);

  const list = Array.isArray(displays) && displays.length > 0 ? displays : [];
  const primary = primaryDisplay || list[0] || {
    workArea: { x: 0, y: 0, width: 1280, height: 800 },
  };
  const primaryArea = primary.workArea || { x: 0, y: 0, width: 1280, height: 800 };

  const rawWidth = clampNumber(base.width, 280, 760, DEFAULT_PIN_BOUNDS.width);
  const rawExpandedHeight = clampNumber(base.expandedHeight || base.height, 220, 920, DEFAULT_PIN_BOUNDS.expandedHeight);
  const rawHeight = collapsed ? PIN_COLLAPSED_HEIGHT : rawExpandedHeight;

  const hasCoords = typeof base.x === 'number' && Number.isFinite(base.x) && typeof base.y === 'number' && Number.isFinite(base.y);
  let targetDisplay = null;
  if (hasCoords) {
    const centerX = base.x + rawWidth / 2;
    const headerY = base.y + Math.min(20, rawHeight / 2);
    targetDisplay = list.find((d) => {
      const wa = d && d.workArea;
      if (!wa) return false;
      return centerX >= wa.x && centerX <= wa.x + wa.width && headerY >= wa.y && headerY <= wa.y + wa.height;
    });
  }

  const targetArea = (targetDisplay && targetDisplay.workArea) || primaryArea;
  const width = clampNumber(base.width, 280, Math.min(760, Math.max(320, targetArea.width - 32)), DEFAULT_PIN_BOUNDS.width);
  const expandedHeight = clampNumber(
    base.expandedHeight || base.height,
    220,
    Math.min(920, Math.max(260, targetArea.height - 48)),
    DEFAULT_PIN_BOUNDS.expandedHeight
  );
  const height = collapsed ? PIN_COLLAPSED_HEIGHT : expandedHeight;

  if (targetDisplay && targetDisplay.workArea) {
    const wa = targetDisplay.workArea;
    const maxX = wa.x + Math.max(0, wa.width - width);
    const maxY = wa.y + Math.max(0, wa.height - height);
    return {
      x: clampNumber(base.x, wa.x, maxX, wa.x + Math.max(0, wa.width - width - 28)),
      y: clampNumber(base.y, wa.y, maxY, wa.y + 56),
      width,
      height,
      expandedHeight,
      collapsed,
      alwaysOnTop,
      opacity,
    };
  }

  // Fallback to primary display's upper-right safe margin
  const safeX = primaryArea.x + Math.max(16, primaryArea.width - width - 28);
  const safeY = primaryArea.y + Math.min(56, Math.max(12, primaryArea.height - height - 16));
  return {
    x: safeX,
    y: safeY,
    width,
    height,
    expandedHeight,
    collapsed,
    alwaysOnTop,
    opacity,
  };
}

function normalizePinState(raw) {
  const def = createDefaultPinState();
  if (!raw || typeof raw !== 'object') return def;
  const items = Array.isArray(raw.items)
    ? raw.items
        .filter((item) => item && typeof item.id === 'string' && typeof item.html === 'string')
        .slice(0, MAX_PIN_ITEMS)
    : [];
  const activeId =
    typeof raw.activeId === 'string' && items.some((i) => i.id === raw.activeId)
      ? raw.activeId
      : items[0]?.id || null;
  const bounds = {
    ...DEFAULT_PIN_BOUNDS,
    ...(raw.bounds && typeof raw.bounds === 'object' ? raw.bounds : {}),
  };
  return { items, activeId, bounds };
}

function loadPinStateSync(storePath) {
  try {
    if (!storePath || !fs.existsSync(storePath)) return createDefaultPinState();
    const raw = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
    return normalizePinState(raw);
  } catch {
    return createDefaultPinState();
  }
}

function addExcerptToState(state, input) {
  const now = Date.now();
  const normalizedPath = input.sourceFilePath
    ? String(input.sourceFilePath).replace(/\\/g, '/').toLowerCase()
    : '';
  const hasLine = typeof input.sourceLine === 'number' && Number.isFinite(input.sourceLine);

  const existingIdx = state.items.findIndex((item) => {
    const itemPath = item.sourceFilePath ? item.sourceFilePath.replace(/\\/g, '/').toLowerCase() : '';
    if (
      input.kind !== 'selection' &&
      hasLine &&
      normalizedPath &&
      itemPath === normalizedPath &&
      item.sourceLine === input.sourceLine &&
      item.kind === input.kind
    ) {
      return true;
    }
    return item.kind === input.kind && item.plainText === input.plainText && itemPath === normalizedPath;
  });

  let id;
  let nextItems;
  if (existingIdx >= 0) {
    id = state.items[existingIdx].id;
    const updated = { ...input, id, createdAt: now };
    nextItems = [updated, ...state.items.filter((_, idx) => idx !== existingIdx)].slice(0, MAX_PIN_ITEMS);
  } else {
    id = `pin-${now}-${Math.random().toString(36).slice(2, 7)}`;
    const created = { ...input, id, createdAt: now };
    nextItems = [created, ...state.items].slice(0, MAX_PIN_ITEMS);
  }

  return {
    ...state,
    items: nextItems,
    activeId: id,
    bounds: {
      ...state.bounds,
      collapsed: false,
      height: state.bounds.expandedHeight || DEFAULT_PIN_BOUNDS.expandedHeight,
    },
  };
}

function removeExcerptFromState(state, id) {
  const nextItems = state.items.filter((item) => item.id !== id);
  const nextActiveId =
    state.activeId === id ? (nextItems[0]?.id || null) : state.activeId;
  return {
    ...state,
    items: nextItems,
    activeId: nextActiveId,
  };
}

function clearPinState(state) {
  return {
    ...state,
    items: [],
    activeId: null,
  };
}

module.exports = {
  PIN_COLLAPSED_HEIGHT,
  DEFAULT_PIN_BOUNDS,
  clampPinOpacity,
  createDefaultPinState,
  clampPinBounds,
  normalizePinState,
  loadPinStateSync,
  addExcerptToState,
  removeExcerptFromState,
  clearPinState,
};
