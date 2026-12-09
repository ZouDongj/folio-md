import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.join(__dirname, '..', '..', 'src', 'lib');

const {
  SHORTCUT_ACTIONS,
  normalizeAccelerator,
  acceleratorFromEvent,
  resolveShortcutBindings,
  sanitizeShortcutOverrides,
  findShortcutConflict,
  isEditableTargetElement,
  matchShortcutEvent,
  acquireShortcutCaptureLock,
  isShortcutCaptureActive,
  formatShortcutForDisplay,
} = await loadTsModule(path.join(LIB_DIR, 'shortcuts.ts'));

test('shortcuts: default action definitions are unique and valid', () => {
  const seen = new Set();
  for (const def of SHORTCUT_ACTIONS) {
    const normalized = normalizeAccelerator(def.defaultAccel);
    assert.equal(normalized, def.defaultAccel, `Default accel for ${def.id} must be canonical`);
    assert.equal(seen.has(normalized), false, `Duplicate default accel: ${normalized}`);
    seen.add(normalized);
  }
});

test('shortcuts: normalizeAccelerator canonicalizes valid combos and rejects invalid or reserved ones', () => {
  assert.equal(normalizeAccelerator('ctrl+shift+e'), 'Mod+Shift+E');
  assert.equal(normalizeAccelerator('CmdOrCtrl + alt + s'), 'Mod+Alt+S');
  assert.equal(normalizeAccelerator('Mod++'), 'Mod+=');
  assert.equal(normalizeAccelerator('F6'), 'F6');
  assert.equal(normalizeAccelerator('macctrl+alt+k'), 'MacCtrl+Alt+K');

  // Invalid / missing modifier / reserved / prototype property names
  assert.equal(normalizeAccelerator(''), null);
  assert.equal(normalizeAccelerator('E'), null);
  assert.equal(normalizeAccelerator('Shift+E'), null);
  assert.equal(normalizeAccelerator('Mod+C'), null);
  assert.equal(normalizeAccelerator('Mod+V'), null);
  assert.equal(normalizeAccelerator('Mod+Shift+Z'), null);
  assert.equal(normalizeAccelerator('Alt+F4'), null);
  assert.equal(normalizeAccelerator('Alt+Shift+P'), null);
  assert.equal(normalizeAccelerator('Super+E'), null);
  assert.equal(normalizeAccelerator('Mod+toString'), null);
  assert.equal(normalizeAccelerator('Mod+__proto__'), null);
  assert.equal(normalizeAccelerator('Mod+constructor'), null);
  assert.equal(normalizeAccelerator('Mod+valueOf'), null);
  assert.deepEqual(
    sanitizeShortcutOverrides({
      'view.toggleSplit': 'Mod+toString',
      'view.toggleFocus': 'Mod+__proto__',
    }),
    {}
  );
});

test('shortcuts: acceleratorFromEvent handles Win/Mac, physical code fallback, IME, AltGr, and reserved keys', () => {
  // Windows Mod = ctrlKey
  assert.deepEqual(
    acceleratorFromEvent({ key: 'e', code: 'KeyE', ctrlKey: true }, false),
    { ok: true, accel: 'Mod+E' }
  );
  // Physical e.code keeps Shift+Digit1 stable as Mod+Shift+1 instead of '!'
  assert.deepEqual(
    acceleratorFromEvent({ key: '!', code: 'Digit1', ctrlKey: true, shiftKey: true }, false),
    { ok: true, accel: 'Mod+Shift+1' }
  );
  // Synthetic KeyboardEvent with empty code falls back cleanly to e.key
  assert.deepEqual(
    acceleratorFromEvent({ key: 'e', code: '', ctrlKey: true, shiftKey: true }, false),
    { ok: true, accel: 'Mod+Shift+E' }
  );
  // macOS distinguishes Cmd (Mod) vs Ctrl (MacCtrl)
  assert.deepEqual(
    acceleratorFromEvent({ key: 'e', code: 'KeyE', metaKey: true }, true),
    { ok: true, accel: 'Mod+E' }
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: 'e', code: 'KeyE', ctrlKey: true }, true),
    { ok: true, accel: 'MacCtrl+E' }
  );

  // Guards
  assert.deepEqual(
    acceleratorFromEvent({ key: 'e', ctrlKey: true, isComposing: true }, false),
    { ok: false, reason: 'ime' }
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: 'Process', keyCode: 229, ctrlKey: true }, false),
    { ok: false, reason: 'ime' }
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: 'Control', ctrlKey: true }, false),
    { ok: false, reason: 'modifier-only' }
  );
  assert.deepEqual(
    acceleratorFromEvent(
      { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: (k) => k === 'AltGraph' },
      false
    ),
    { ok: false, reason: 'altgr' }
  );
  // Explicit Ctrl+Alt without AltGraph works normally on US/CN keyboards
  assert.deepEqual(
    acceleratorFromEvent(
      { key: 'q', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: () => false },
      false
    ),
    { ok: true, accel: 'Mod+Alt+Q' }
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: 'k', shiftKey: true }, false),
    { ok: false, reason: 'missing-modifier' }
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: 'c', code: 'KeyC', ctrlKey: true }, false),
    { ok: false, reason: 'reserved' }
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: 'P', code: 'KeyP', altKey: true, shiftKey: true }, false),
    { ok: false, reason: 'reserved' }
  );
  // Windows/Linux Meta key must not match as a regular Mod shortcut
  assert.deepEqual(
    acceleratorFromEvent({ key: 'e', code: 'KeyE', ctrlKey: true, metaKey: true }, false),
    { ok: false, reason: 'unsupported' }
  );
  // macOS Option+E dead key falls back to physical KeyE; bare Dead rejects as missing-modifier
  assert.deepEqual(
    acceleratorFromEvent({ key: 'Dead', code: 'KeyE', altKey: true }, true),
    { ok: true, accel: 'Alt+E' }
  );
  assert.deepEqual(
    acceleratorFromEvent({ key: 'Dead', code: 'KeyE' }, true),
    { ok: false, reason: 'missing-modifier' }
  );
});

test('shortcuts: non-QWERTY layouts (AZERTY, QWERTZ, Dvorak) resolve logical e.key before physical e.code', () => {
  const defaults = resolveShortcutBindings();
  // French AZERTY: Ctrl+Z has code 'KeyW' -> must resolve to reserved Mod+Z, NEVER file.closeTab
  assert.deepEqual(
    acceleratorFromEvent({ key: 'z', code: 'KeyW', ctrlKey: true }, false),
    { ok: false, reason: 'reserved' }
  );
  assert.equal(
    matchShortcutEvent({ key: 'z', code: 'KeyW', ctrlKey: true }, defaults, false, false),
    null
  );
  // French AZERTY: Ctrl+W has code 'KeyZ' -> must trigger file.closeTab
  assert.equal(
    matchShortcutEvent({ key: 'w', code: 'KeyZ', ctrlKey: true }, defaults, false, false),
    'file.closeTab'
  );
  // German QWERTZ: Ctrl++ (BracketRight) -> zoomIn, Ctrl+- (Slash) -> zoomOut
  assert.equal(
    matchShortcutEvent({ key: '+', code: 'BracketRight', ctrlKey: true }, defaults, false, false),
    'view.zoomIn'
  );
  assert.equal(
    matchShortcutEvent({ key: '-', code: 'Slash', ctrlKey: true }, defaults, false, false),
    'view.zoomOut'
  );
  // Dvorak: Ctrl+S (Semicolon) -> file.save
  assert.equal(
    matchShortcutEvent({ key: 's', code: 'Semicolon', ctrlKey: true }, defaults, false, false),
    'file.save'
  );
});

test('shortcuts: capture lock ref-counting and isEditableTargetElement', () => {
  assert.equal(isShortcutCaptureActive(), false);
  const release1 = acquireShortcutCaptureLock();
  const release2 = acquireShortcutCaptureLock();
  assert.equal(isShortcutCaptureActive(), true);
  release1();
  release1(); // idempotent double release
  assert.equal(isShortcutCaptureActive(), true);
  release2();
  assert.equal(isShortcutCaptureActive(), false);

  assert.equal(isEditableTargetElement(null), false);
  assert.equal(isEditableTargetElement({ tagName: 'DIV' }), false);
  assert.equal(isEditableTargetElement({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTargetElement({ tagName: 'textarea' }), true);
  assert.equal(isEditableTargetElement({ tagName: 'SELECT' }), true);
  assert.equal(isEditableTargetElement({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(
    isEditableTargetElement({ tagName: 'SPAN', closest: (sel) => (sel === '.ProseMirror' ? {} : null) }),
    true
  );
});

test('shortcuts: sanitizeShortcutOverrides allows swaps and resolves cascading conflicts cleanly', () => {
  // Clean two-way swap between toggleReadLive and toggleSplit is preserved
  const swapped = sanitizeShortcutOverrides({
    'view.toggleReadLive': 'Mod+Shift+E',
    'view.toggleSplit': 'Mod+E',
    'unknown.action': 'Alt+1',
    'nav.find': 'Mod+C',
    'file.save': 'Mod+S', // same as default -> omitted
  });
  assert.deepEqual(swapped, {
    'view.toggleReadLive': 'Mod+Shift+E',
    'view.toggleSplit': 'Mod+E',
  });

  // Cascading conflict:
  // view.toggleReadLive -> Mod+Shift+E collides with default view.toggleSplit -> reverts to Mod+E;
  // view.toggleSidebar -> Mod+E now collides with reverted view.toggleReadLive -> must also revert!
  const cascaded = sanitizeShortcutOverrides({
    'view.toggleReadLive': 'Mod+Shift+E',
    'view.toggleSidebar': 'Mod+E',
  });
  const resolved = resolveShortcutBindings(cascaded);
  const values = Object.values(resolved);
  assert.equal(new Set(values).size, values.length, 'Resolved bindings must never contain duplicates');
  assert.equal(resolved['view.toggleReadLive'], 'Mod+E');
  assert.equal(resolved['view.toggleSplit'], 'Mod+Shift+E');
  assert.equal(resolved['view.toggleSidebar'], 'Mod+\\');
});

test('shortcuts: matchShortcutEvent and findShortcutConflict enforce editable guards, aliases, and overrides', () => {
  const defaults = resolveShortcutBindings();

  // Separated view toggles
  assert.equal(matchShortcutEvent({ key: 'e', ctrlKey: true }, defaults, false, false), 'view.toggleReadLive');
  assert.equal(
    matchShortcutEvent({ key: 'e', ctrlKey: true, shiftKey: true }, defaults, false, false),
    'view.toggleSplit'
  );

  // Mod+K respects editable target guard, while Mod+Shift+P always triggers Command Palette
  assert.equal(matchShortcutEvent({ key: 'k', ctrlKey: true }, defaults, false, false), 'nav.commandPalette');
  assert.equal(matchShortcutEvent({ key: 'k', ctrlKey: true }, defaults, false, true), null);
  assert.equal(
    matchShortcutEvent({ key: 'p', ctrlKey: true, shiftKey: true }, defaults, false, true),
    'nav.commandPalette'
  );

  // Mod+Shift+= triggers zoomIn by default
  assert.equal(
    matchShortcutEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }, defaults, false, false),
    'view.zoomIn'
  );

  // Custom override replaces old binding and shadows secondary aliases if claimed
  const custom = resolveShortcutBindings({
    'view.toggleSplit': 'Alt+S',
    'nav.commandPalette': 'Alt+P',
    'view.toggleFocus': 'Mod+Shift+P',
  });
  assert.equal(matchShortcutEvent({ key: 'e', ctrlKey: true, shiftKey: true }, custom, false, false), null);
  assert.equal(matchShortcutEvent({ key: 's', altKey: true }, custom, false, false), 'view.toggleSplit');
  // Rebound command palette works inside editable fields too
  assert.equal(matchShortcutEvent({ key: 'p', altKey: true }, custom, false, true), 'nav.commandPalette');
  // Claiming Mod+Shift+P overrides secondary alias cleanly
  assert.equal(
    matchShortcutEvent({ key: 'p', ctrlKey: true, shiftKey: true }, custom, false, false),
    'view.toggleFocus'
  );

  // Conflict detection
  assert.equal(findShortcutConflict('view.toggleSplit', 'Mod+S', defaults), 'file.save');
  assert.equal(findShortcutConflict('file.save', 'Mod+S', defaults), null);
  assert.equal(findShortcutConflict('view.toggleSplit', 'Alt+S', defaults), null);

  // Display formatting
  assert.equal(formatShortcutForDisplay('Mod+Shift+E', false), 'Ctrl+Shift+E');
  assert.equal(formatShortcutForDisplay('Mod+Shift+E', true), '⌘⇧E');
  assert.equal(formatShortcutForDisplay('MacCtrl+Alt+K', true), '⌃⌥K');
});
