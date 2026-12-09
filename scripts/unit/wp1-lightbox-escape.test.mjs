import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.join(__dirname, '..', '..', 'src', 'lib');

const {
  MIN_LIGHTBOX_ZOOM,
  MAX_LIGHTBOX_ZOOM,
  clampLightboxZoom,
  computeInitialFitZoom,
  computeAnchoredWheelZoom,
} = await loadTsModule(path.join(LIB_DIR, 'lightboxMath.ts'));

const { ESCAPE_PRIORITY, createEscapeStack } = await loadTsModule(
  path.join(LIB_DIR, 'escapeStackCore.ts')
);

test('lightboxMath: clamp, initial fit zoom, and cursor-anchored wheel zoom', () => {
  assert.equal(clampLightboxZoom(0.05), MIN_LIGHTBOX_ZOOM);
  assert.equal(clampLightboxZoom(99), MAX_LIGHTBOX_ZOOM);
  assert.equal(clampLightboxZoom(1.337), 1.34);

  const svgFit = computeInitialFitZoom('svg', 200, 100, 1000, 600);
  assert.equal(svgFit, 2.25);
  const imgSmallFit = computeInitialFitZoom('image', 200, 100, 1000, 600);
  assert.equal(imgSmallFit, 1.5);

  const imgLargeFit = computeInitialFitZoom('image', 2000, 1000, 1000, 600);
  assert.ok(imgLargeFit < 0.6 && imgLargeFit >= 0.4, `Expected ~0.45 fit zoom, got ${imgLargeFit}`);

  const oldZoom = 1;
  const oldPan = { x: 0, y: 0 };
  const cursorX = 100;
  const cursorY = -50;
  const zoomedIn = computeAnchoredWheelZoom(oldZoom, oldPan, -120, cursorX, cursorY);
  assert.ok(zoomedIn.zoom > oldZoom);
  assert.ok(Math.abs(zoomedIn.pan.x + 100 * zoomedIn.zoom - cursorX) < 0.05);
  assert.ok(Math.abs(zoomedIn.pan.y + -50 * zoomedIn.zoom - cursorY) < 0.05);

  const atMin = computeAnchoredWheelZoom(MIN_LIGHTBOX_ZOOM, { x: 25, y: -15 }, 120, 80, 40);
  assert.equal(atMin.zoom, MIN_LIGHTBOX_ZOOM);
  assert.deepEqual(atMin.pan, { x: 25, y: -15 });

  // Horizontal scroll (deltaY === 0) must never zoom or shift pan
  const horiz = computeAnchoredWheelZoom(1.5, { x: 10, y: 20 }, 0, 50, 50);
  assert.equal(horiz.zoom, 1.5);
  assert.deepEqual(horiz.pan, { x: 10, y: 20 });

  // Cursor-anchored zoom from non-zero initial pan preserves stationary point under cursor
  const zoomedFromPan = computeAnchoredWheelZoom(2, { x: 30, y: -40 }, -120, 90, 20);
  const mediaX = (90 - 30) / 2;
  const mediaY = (20 - -40) / 2;
  assert.ok(Math.abs(zoomedFromPan.pan.x + mediaX * zoomedFromPan.zoom - 90) < 0.05);
  assert.ok(Math.abs(zoomedFromPan.pan.y + mediaY * zoomedFromPan.zoom - 20) < 0.05);
});

test('escapeStackCore: priority order, equal-priority LIFO, IME ignore, and false deferral', () => {
  const stack = createEscapeStack();
  const calls = [];
  const makeEsc = (overrides = {}) => {
    let prevented = false;
    return {
      key: 'Escape',
      defaultPrevented: false,
      isComposing: false,
      keyCode: 27,
      preventDefault() {
        prevented = true;
        this.defaultPrevented = true;
      },
      get prevented() {
        return prevented;
      },
      ...overrides,
    };
  };

  const unsubFocus = stack.register(() => calls.push('focus'), ESCAPE_PRIORITY.FOCUS_MODE);
  const unsubPop1 = stack.register(() => calls.push('pop1'), ESCAPE_PRIORITY.POPOVER);
  const unsubPop2 = stack.register(() => calls.push('pop2'), ESCAPE_PRIORITY.POPOVER);
  const unsubBox = stack.register(() => calls.push('lightbox'), ESCAPE_PRIORITY.LIGHTBOX);

  // IME composing or keyCode 229 or already-prevented Escape must be ignored completely
  const imeEvent = makeEsc({ isComposing: true });
  assert.equal(stack.dispatch(imeEvent), false);
  assert.equal(stack.dispatch(makeEsc({ keyCode: 229 })), false);
  assert.equal(stack.dispatch(makeEsc({ defaultPrevented: true })), false);
  assert.deepEqual(calls, []);

  // Highest priority wins (lightbox)
  const e1 = makeEsc();
  assert.equal(stack.dispatch(e1), true);
  assert.equal(e1.prevented, true);
  assert.deepEqual(calls, ['lightbox']);
  unsubBox();
  // Idempotent double-unregister must not remove any other handler
  unsubBox();

  // Equal priority runs LIFO (pop2 before pop1)
  stack.dispatch(makeEsc());
  assert.deepEqual(calls, ['lightbox', 'pop2']);
  unsubPop2();

  // Returning false defers to native browser control without cascading to lower focus layer
  const unsubDeferred = stack.register(() => {
    calls.push('deferred');
    return false;
  }, ESCAPE_PRIORITY.POPOVER);
  const deferredEvent = makeEsc();
  assert.equal(stack.dispatch(deferredEvent), true);
  assert.equal(deferredEvent.prevented, false);
  assert.deepEqual(calls, ['lightbox', 'pop2', 'deferred']);
  unsubDeferred();

  unsubPop1();
  stack.dispatch(makeEsc());
  assert.deepEqual(calls, ['lightbox', 'pop2', 'deferred', 'focus']);
  unsubFocus();
  assert.equal(stack.size(), 0);
});
