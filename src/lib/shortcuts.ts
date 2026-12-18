export type ShortcutCategory = 'view' | 'navigation' | 'file' | 'editor';

export type EditorShortcutActionId =
  | 'editor.insertTaskList'
  | 'editor.insertCodeBlock'
  | 'editor.insertCallout'
  | 'editor.insertBulletList'
  | 'editor.insertOrderedList'
  | 'editor.insertBlockquote'
  | 'editor.insertTable'
  | 'editor.insertDivider';

export type ShortcutActionId =
  | 'view.toggleReadLive'
  | 'view.toggleSplit'
  | 'view.toggleSidebar'
  | 'view.toggleFocus'
  | 'view.zoomIn'
  | 'view.zoomOut'
  | 'nav.commandPalette'
  | 'nav.find'
  | 'nav.settings'
  | 'file.open'
  | 'file.openFolder'
  | 'file.newTab'
  | 'file.save'
  | 'file.saveAs'
  | 'file.closeTab'
  | EditorShortcutActionId;

export type ShortcutMatchScope = 'all' | 'global' | 'editor';

export interface ShortcutActionDef {
  id: ShortcutActionId;
  category: ShortcutCategory;
  defaultAccel: string;
  /** Optional fixed fallback alias (for example Mod+Shift+P always opens Command Palette). */
  secondaryAccel?: string;
  /** Avoid hijacking Mod+K inside editable inputs when bound to the default Mod+K accelerator. */
  avoidEditableOnModK?: boolean;
}

export const SHORTCUT_ACTIONS: readonly ShortcutActionDef[] = [
  {
    id: 'view.toggleReadLive',
    category: 'view',
    defaultAccel: 'Mod+E',
  },
  {
    id: 'view.toggleSplit',
    category: 'view',
    defaultAccel: 'Mod+Shift+E',
  },
  {
    id: 'view.toggleSidebar',
    category: 'view',
    defaultAccel: 'Mod+\\',
  },
  {
    id: 'view.toggleFocus',
    category: 'view',
    defaultAccel: 'Mod+Shift+F',
  },
  {
    id: 'view.zoomIn',
    category: 'view',
    defaultAccel: 'Mod+=',
  },
  {
    id: 'view.zoomOut',
    category: 'view',
    defaultAccel: 'Mod+-',
  },
  {
    id: 'nav.commandPalette',
    category: 'navigation',
    defaultAccel: 'Mod+K',
    secondaryAccel: 'Mod+Shift+P',
    avoidEditableOnModK: true,
  },
  {
    id: 'nav.find',
    category: 'navigation',
    defaultAccel: 'Mod+F',
  },
  {
    id: 'nav.settings',
    category: 'navigation',
    defaultAccel: 'Mod+,',
  },
  {
    id: 'file.open',
    category: 'file',
    defaultAccel: 'Mod+O',
  },
  {
    id: 'file.openFolder',
    category: 'file',
    defaultAccel: 'Mod+Shift+O',
  },
  {
    id: 'file.newTab',
    category: 'file',
    defaultAccel: 'Mod+N',
  },
  {
    id: 'file.save',
    category: 'file',
    defaultAccel: 'Mod+S',
  },
  {
    id: 'file.saveAs',
    category: 'file',
    defaultAccel: 'Mod+Shift+S',
  },
  {
    id: 'file.closeTab',
    category: 'file',
    defaultAccel: 'Mod+W',
  },
  {
    id: 'editor.insertTaskList',
    category: 'editor',
    defaultAccel: 'Mod+Shift+9',
  },
  {
    id: 'editor.insertCodeBlock',
    category: 'editor',
    defaultAccel: 'Mod+Shift+C',
  },
  {
    id: 'editor.insertCallout',
    category: 'editor',
    defaultAccel: 'Mod+Shift+A',
  },
  {
    id: 'editor.insertBulletList',
    category: 'editor',
    defaultAccel: 'Mod+Shift+8',
  },
  {
    id: 'editor.insertOrderedList',
    category: 'editor',
    defaultAccel: 'Mod+Shift+7',
  },
  {
    id: 'editor.insertBlockquote',
    category: 'editor',
    defaultAccel: 'Mod+Shift+B',
  },
  {
    id: 'editor.insertTable',
    category: 'editor',
    defaultAccel: 'Mod+Shift+T',
  },
  {
    id: 'editor.insertDivider',
    category: 'editor',
    defaultAccel: 'Mod+Shift+H',
  },
];

export const SHORTCUT_ACTION_MAP: ReadonlyMap<ShortcutActionId, ShortcutActionDef> = new Map(
  SHORTCUT_ACTIONS.map((def) => [def.id, def])
);

export function isEditorShortcutAction(id: ShortcutActionId): id is EditorShortcutActionId {
  return SHORTCUT_ACTION_MAP.get(id)?.category === 'editor';
}

const RESERVED_ACCELERATORS = new Set<string>([
  'Mod+C',
  'Mod+V',
  'Mod+X',
  'Mod+A',
  'Mod+Z',
  'Mod+Y',
  'Mod+Shift+Z',
  'Mod+Q',
  'Alt+F4',
  'Alt+Shift+P',
]);

const MODIFIER_ONLY_KEYS = new Set<string>([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

const NON_PRINTABLE_FALLBACK_KEYS = new Set<string>(['Dead', 'Process', 'Unidentified']);

const CODE_TO_KEY_MAP = new Map<string, string>([
  ['Equal', '='],
  ['Minus', '-'],
  ['Comma', ','],
  ['Period', '.'],
  ['Slash', '/'],
  ['Backslash', '\\'],
  ['Backquote', '`'],
  ['BracketLeft', '['],
  ['BracketRight', ']'],
  ['Semicolon', ';'],
  ['Quote', "'"],
  ['Space', 'Space'],
  ['Enter', 'Enter'],
  ['Tab', 'Tab'],
  ['Backspace', 'Backspace'],
  ['Delete', 'Delete'],
  ['ArrowUp', 'Up'],
  ['ArrowDown', 'Down'],
  ['ArrowLeft', 'Left'],
  ['ArrowRight', 'Right'],
]);

const KEY_ALIAS_MAP = new Map<string, string>([
  ['arrowup', 'Up'],
  ['arrowdown', 'Down'],
  ['arrowleft', 'Left'],
  ['arrowright', 'Right'],
  ['space', 'Space'],
  ['enter', 'Enter'],
  ['tab', 'Tab'],
  ['backspace', 'Backspace'],
  ['delete', 'Delete'],
  ['up', 'Up'],
  ['down', 'Down'],
  ['left', 'Left'],
  ['right', 'Right'],
]);

const VALID_SINGLE_KEYS = new Set<string>([
  '=',
  '-',
  ',',
  '.',
  '/',
  '\\',
  '`',
  '[',
  ']',
  ';',
  "'",
  'Space',
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Up',
  'Down',
  'Left',
  'Right',
]);

function normalizeKeyToken(rawKey: string): string | null {
  if (!rawKey) return null;
  if (MODIFIER_ONLY_KEYS.has(rawKey) || NON_PRINTABLE_FALLBACK_KEYS.has(rawKey) || rawKey === 'Escape') {
    return null;
  }
  if (rawKey === ' ') return 'Space';
  if (rawKey === '+') return '=';
  if (rawKey === '_') return '-';
  if (/^[a-zA-Z]$/.test(rawKey)) return rawKey.toUpperCase();
  if (/^[0-9]$/.test(rawKey)) return rawKey;
  if (/^F(?:[1-9]|1[0-2])$/i.test(rawKey)) return rawKey.toUpperCase();
  const aliased = KEY_ALIAS_MAP.get(rawKey.toLowerCase());
  if (aliased) return aliased;
  if (VALID_SINGLE_KEYS.has(rawKey)) return rawKey;
  return null;
}

export function normalizeEventKey(
  e: Pick<KeyboardEvent, 'key' | 'code'> & { shiftKey?: boolean }
): string | null {
  const key = e.key || '';
  if (MODIFIER_ONLY_KEYS.has(key) || key === 'Escape') return null;

  const code = e.code || '';
  // On ISO European (DE/ES/IT/Nordic/PT/TR) and JIS layouts, Shift+Digit0..9 yields ASCII punctuation
  // such as '/' or "'" that would otherwise hit VALID_SINGLE_KEYS instead of resolving to the digit key.
  if (e.shiftKey && /^Digit[0-9]$/.test(code) && !/^[0-9]$/.test(key)) {
    return code.slice(5);
  }

  // Prefer logical e.key first so non-QWERTY layouts (AZERTY/QWERTZ/Dvorak) stay accurate;
  // fall back to physical e.code for shifted symbols ('!' -> Digit1), macOS Option/Dead keys, or non-Latin layouts.
  const fromKey = normalizeKeyToken(key);
  if (fromKey) return fromKey;

  if (code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^F(?:[1-9]|1[0-2])$/.test(code)) return code;
    const fromCode = CODE_TO_KEY_MAP.get(code);
    if (fromCode) return fromCode;
  }
  return null;
}

export function isFunctionKeyToken(key: string): boolean {
  return /^F(?:[1-9]|1[0-2])$/.test(key);
}

/**
 * Normalizes a persisted or user-supplied accelerator string into canonical `Mod+Ctrl+Alt+Shift+Key` form.
 * Returns null if the string is invalid, missing a required modifier, or reserved.
 */
export function normalizeAccelerator(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const parts = trimmed.split('+').map((p) => p.trim()).filter(Boolean);
  // Handle trailing literal '+' (e.g. `Mod++`)
  if (trimmed.endsWith('++')) {
    parts.push('=');
  }
  if (parts.length === 0) return null;

  let hasMod = false;
  let hasCtrl = false;
  let hasAlt = false;
  let hasShift = false;
  let keyToken: string | null = null;

  for (let i = 0; i < parts.length; i++) {
    const lower = parts[i].toLowerCase();
    const isLast = i === parts.length - 1;
    if (!isLast) {
      if (lower === 'mod' || lower === 'cmdorctrl' || lower === 'cmd' || lower === 'command' || lower === 'meta') {
        hasMod = true;
      } else if (lower === 'ctrl' || lower === 'control') {
        hasMod = true;
      } else if (lower === 'macctrl') {
        hasCtrl = true;
      } else if (lower === 'alt' || lower === 'option') {
        hasAlt = true;
      } else if (lower === 'shift') {
        hasShift = true;
      } else {
        return null;
      }
    } else {
      keyToken = normalizeKeyToken(parts[i]);
    }
  }

  if (!keyToken) return null;
  if (!hasMod && !hasCtrl && !hasAlt && !isFunctionKeyToken(keyToken)) return null;

  const canonicalParts: string[] = [];
  if (hasMod) canonicalParts.push('Mod');
  if (hasCtrl) canonicalParts.push('MacCtrl');
  if (hasAlt) canonicalParts.push('Alt');
  if (hasShift) canonicalParts.push('Shift');
  canonicalParts.push(keyToken);

  const canonical = canonicalParts.join('+');
  if (RESERVED_ACCELERATORS.has(canonical)) return null;
  return canonical;
}

export type ShortcutCaptureResult =
  | { ok: true; accel: string }
  | { ok: false; reason: 'ime' | 'modifier-only' | 'altgr' | 'missing-modifier' | 'reserved' | 'unsupported' };

export interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  getModifierState?: (keyArg: string) => boolean;
}

export function acceleratorFromEvent(
  e: KeyboardEventLike,
  isMac: boolean
): ShortcutCaptureResult {
  if (e.isComposing || e.keyCode === 229) {
    return { ok: false, reason: 'ime' };
  }
  if (MODIFIER_ONLY_KEYS.has(e.key || '')) {
    return { ok: false, reason: 'modifier-only' };
  }
  if (!isMac && e.metaKey) {
    return { ok: false, reason: 'unsupported' };
  }
  if (!isMac && e.ctrlKey && e.altKey) {
    if (Boolean(e.getModifierState?.('AltGraph'))) {
      return { ok: false, reason: 'altgr' };
    }
    const rawKey = e.key || '';
    const code = e.code || '';
    if (rawKey.length === 1 && !/[\x00-\x1f\x7f]/.test(rawKey)) {
      // Protect European LeftCtrl+LeftAlt character composition (Polish 'ć', German '€'/'@'/'{', etc.)
      if (rawKey.charCodeAt(0) > 0x7f) {
        return { ok: false, reason: 'altgr' };
      }
      if (/^Key[A-Z]$/.test(code) && !/^[a-zA-Z]$/.test(rawKey)) {
        return { ok: false, reason: 'altgr' };
      }
      if (/^Digit[0-9]$/.test(code) && !e.shiftKey && rawKey !== code.slice(5)) {
        return { ok: false, reason: 'altgr' };
      }
    }
  }

  const keyToken = normalizeEventKey({
    key: e.key || '',
    code: e.code || '',
    shiftKey: Boolean(e.shiftKey),
  });
  if (!keyToken) {
    return { ok: false, reason: 'unsupported' };
  }

  const hasMod = isMac ? Boolean(e.metaKey) : Boolean(e.ctrlKey);
  const hasMacCtrl = isMac && Boolean(e.ctrlKey);
  const hasAlt = Boolean(e.altKey);
  const hasShift = Boolean(e.shiftKey);

  if (!hasMod && !hasMacCtrl && !hasAlt && !isFunctionKeyToken(keyToken)) {
    return { ok: false, reason: 'missing-modifier' };
  }

  const parts: string[] = [];
  if (hasMod) parts.push('Mod');
  if (hasMacCtrl) parts.push('MacCtrl');
  if (hasAlt) parts.push('Alt');
  if (hasShift) parts.push('Shift');
  parts.push(keyToken);

  const accel = parts.join('+');
  if (RESERVED_ACCELERATORS.has(accel)) {
    return { ok: false, reason: 'reserved' };
  }

  return { ok: true, accel };
}

export type ResolvedShortcutBindings = Record<ShortcutActionId, string>;

export function resolveShortcutBindings(
  overrides?: Record<string, string> | null
): ResolvedShortcutBindings {
  const result = {} as ResolvedShortcutBindings;
  for (const def of SHORTCUT_ACTIONS) {
    result[def.id] = def.defaultAccel;
  }
  if (!overrides || typeof overrides !== 'object') {
    return result;
  }

  const sanitized = sanitizeShortcutOverrides(overrides);
  for (const [id, accel] of Object.entries(sanitized)) {
    result[id as ShortcutActionId] = accel;
  }
  return result;
}

/**
 * Validates raw persisted shortcut overrides, dropping unknown IDs, invalid/reserved combos,
 * and conflicting duplicates while preserving user overrides that remain conflict-free.
 */
export function sanitizeShortcutOverrides(
  raw?: Record<string, unknown> | null
): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};

  const effective = new Map<ShortcutActionId, string>();
  for (const def of SHORTCUT_ACTIONS) {
    effective.set(def.id, def.defaultAccel);
  }

  const clean: Record<string, string> = {};
  for (const def of SHORTCUT_ACTIONS) {
    const candidateRaw = raw[def.id];
    if (typeof candidateRaw !== 'string') continue;
    const normalized = normalizeAccelerator(candidateRaw);
    if (!normalized || normalized === def.defaultAccel) continue;
    clean[def.id] = normalized;
    effective.set(def.id, normalized);
  }

  // Ensure no two actions share the same effective accelerator.
  // Repeat until convergence because reverting one override to its default can collide with another override.
  for (let pass = 0; pass <= SHORTCUT_ACTIONS.length; pass++) {
    for (const def of SHORTCUT_ACTIONS) {
      effective.set(def.id, clean[def.id] ?? def.defaultAccel);
    }
    const seen = new Map<string, ShortcutActionId>();
    let changed = false;
    for (const def of SHORTCUT_ACTIONS) {
      const accel = effective.get(def.id)!;
      const prev = seen.get(accel);
      if (prev && prev !== def.id) {
        if (clean[def.id]) {
          delete clean[def.id];
        } else if (clean[prev]) {
          delete clean[prev];
        }
        changed = true;
        break;
      }
      seen.set(accel, def.id);
    }
    if (!changed) break;
  }

  return clean;
}

export function findShortcutConflict(
  targetId: ShortcutActionId,
  candidateAccel: string,
  bindings: ResolvedShortcutBindings
): ShortcutActionId | null {
  for (const def of SHORTCUT_ACTIONS) {
    if (def.id === targetId) continue;
    if (bindings[def.id] === candidateAccel) {
      return def.id;
    }
  }
  return null;
}

export function isEditableTargetElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = (el.tagName || '').toUpperCase();
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(el.isContentEditable) ||
    Boolean(el.closest?.('.ProseMirror'))
  );
}

export function isPaletteInputElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    classList?: { contains?: (cls: string) => boolean };
    closest?: (selector: string) => unknown;
  };
  return Boolean(el.classList?.contains?.('palette-input') || el.closest?.('.palette-input'));
}

export interface MatchShortcutOptions {
  allowModKInEditable?: boolean;
}

function matchesScope(def: ShortcutActionDef, scope: ShortcutMatchScope): boolean {
  if (scope === 'all') return true;
  if (scope === 'editor') return def.category === 'editor';
  return def.category !== 'editor';
}

/**
 * Matches a keyboard event against resolved shortcut bindings.
 * Respects IME composition, Windows AltGr, editable-target guards for Mod+K,
 * scope filtering (`global` vs `editor`), and allows Mod+Shift+= (`Ctrl++`) to trigger `view.zoomIn`.
 */
export function matchShortcutEvent(
  e: KeyboardEventLike,
  bindings: ResolvedShortcutBindings,
  isMac: boolean,
  inEditable: boolean,
  scope: ShortcutMatchScope = 'all',
  options?: MatchShortcutOptions
): ShortcutActionId | null {
  const captured = acceleratorFromEvent(e, isMac);
  if (!captured.ok) return null;
  const accel = captured.accel;

  for (const def of SHORTCUT_ACTIONS) {
    const bound = bindings[def.id];
    if (bound !== accel) continue;
    if (!matchesScope(def, scope)) {
      return null;
    }
    if (
      def.avoidEditableOnModK &&
      bound === 'Mod+K' &&
      inEditable &&
      !options?.allowModKInEditable
    ) {
      return null;
    }
    return def.id;
  }

  if (scope === 'editor') {
    return null;
  }

  // Secondary compatibility aliases only apply when no action explicitly claimed the accelerator:
  // 1. Mod+Shift+= (`Ctrl++` on US keyboards) triggers zoomIn when zoomIn is bound to Mod+=
  if (accel === 'Mod+Shift+=' && bindings['view.zoomIn'] === 'Mod+=') {
    return 'view.zoomIn';
  }
  // 2. Fixed secondary alias (e.g. Mod+Shift+P for Command Palette even inside editors)
  for (const def of SHORTCUT_ACTIONS) {
    if (def.secondaryAccel && def.secondaryAccel === accel && matchesScope(def, scope)) {
      return def.id;
    }
  }

  return null;
}

let activeShortcutCaptureCount = 0;

/**
 * Tracks whether a shortcut recorder is currently armed so global shortcut listeners
 * never execute app commands while capturing a new keybinding.
 */
export function acquireShortcutCaptureLock(): () => void {
  activeShortcutCaptureCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeShortcutCaptureCount = Math.max(0, activeShortcutCaptureCount - 1);
  };
}

export function isShortcutCaptureActive(): boolean {
  return activeShortcutCaptureCount > 0;
}

export function formatShortcutForDisplay(accel: string, isMac: boolean): string {
  if (!accel) return '';
  const parts = accel.split('+');
  if (isMac) {
    return parts
      .map((part) => {
        if (part === 'Mod') return '⌘';
        if (part === 'MacCtrl') return '⌃';
        if (part === 'Alt') return '⌥';
        if (part === 'Shift') return '⇧';
        return part;
      })
      .join('');
  }
  return parts
    .map((part) => {
      if (part === 'Mod' || part === 'MacCtrl') return 'Ctrl';
      return part;
    })
    .join('+');
}
