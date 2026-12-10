import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.join(__dirname, '..', '..', 'src', 'lib');

const { resolveSourceLineAnchor, computeSyncedScrollTop, resolveTopVisibleSourceLine } =
  await loadTsModule(path.join(LIB_DIR, 'scrollSync.ts'));

test('wp7 scrollSync: resolveSourceLineAnchor picks narrowest nested element and interpolates multi-line blocks', () => {
  const anchors = [
    // Outer bullet list [10, 40)
    { startLine: 10, endLine: 40, top: 200, height: 900 },
    // Item 1 [10, 11)
    { startLine: 10, endLine: 11, top: 200, height: 28 },
    // Item 21 [30, 31)
    { startLine: 30, endLine: 31, top: 760, height: 28 },
    // 60-line code block [45, 105)
    { startLine: 45, endLine: 105, top: 1200, height: 1200 },
    // Paragraph after blank lines [110, 114)
    { startLine: 110, endLine: 114, top: 2500, height: 100 },
  ];

  // Mode sync on line 30 inside the list picks item 21 (index 2), NOT the outer list (index 0)
  assert.deepEqual(resolveSourceLineAnchor(anchors, 30), { index: 2, targetY: 760 });

  // Mode sync on line 10 picks narrowest [10, 11) (index 1); PinBoard preferOuterExact picks outer list (index 0)
  assert.deepEqual(resolveSourceLineAnchor(anchors, 10), { index: 1, targetY: 200 });
  assert.deepEqual(resolveSourceLineAnchor(anchors, 10, { preferOuterExact: true }), {
    index: 0,
    targetY: 200,
  });

  // Multi-line code block interpolates proportionally: line 75 is 50% through [45, 105) -> 1200 + 600 = 1800
  assert.deepEqual(resolveSourceLineAnchor(anchors, 75), { index: 3, targetY: 1800 });

  // Blank line 107 between code block [45, 105) and paragraph [110, 114) maps to bottom of preceding block
  assert.deepEqual(resolveSourceLineAnchor(anchors, 107), { index: 3, targetY: 2400 });

  // Cursor inside frontmatter before first rendered block (line 2 < 10) maps to first anchor top
  assert.deepEqual(resolveSourceLineAnchor(anchors, 2), { index: 0, targetY: 200 });

  // Empty anchors returns null
  assert.equal(resolveSourceLineAnchor([], 10), null);

  // Handles endLine: null and same-span nested blocks (e.g. Callout wrapping single paragraph)
  const nestedSameSpan = [
    { startLine: 20, endLine: 24, top: 400, height: 120 },
    { startLine: 20, endLine: 24, top: 430, height: 80 },
    { startLine: 30, endLine: null, top: 600, height: 24 },
  ];
  assert.deepEqual(resolveSourceLineAnchor(nestedSameSpan, 22), { index: 1, targetY: 470 });
  assert.deepEqual(resolveSourceLineAnchor(nestedSameSpan, 20, { preferOuterExact: true }), {
    index: 0,
    targetY: 400,
  });
  assert.deepEqual(resolveSourceLineAnchor(nestedSameSpan, 30), { index: 2, targetY: 600 });
  assert.deepEqual(resolveSourceLineAnchor(nestedSameSpan, 32), { index: 2, targetY: 600 });
});

test('wp7 scrollSync: resolveTopVisibleSourceLine interpolates tall blocks and handles bottom-padding fallback', () => {
  const anchors = [
    { startLine: 0, endLine: 2, top: -300, height: 40 },
    { startLine: 10, endLine: 50, top: -180, height: 400 },
    { startLine: 55, endLine: 60, top: 260, height: 80 },
  ];

  // Crossing thresholdTop=20 halfway down [10, 50) -> (20 - (-180)) / 400 = 0.5 -> line 30
  assert.equal(resolveTopVisibleSourceLine(anchors, 20), 30);

  // All anchors scrolled above thresholdTop (e.g. into bottom padding) -> falls back to last valid anchor
  assert.equal(resolveTopVisibleSourceLine(anchors, 500), 55);

  // Empty anchors -> null
  assert.equal(resolveTopVisibleSourceLine([], 20), null);
});

test('wp7 scrollSync: computeSyncedScrollTop preserves visual offset and clamps within bounds', () => {
  // Preserves exact visual Y offset when cursor was visible (240px from top)
  assert.equal(
    computeSyncedScrollTop({
      targetY: 1500,
      containerTop: 44,
      containerScrollTop: 100,
      containerClientHeight: 700,
      containerScrollHeight: 4000,
      viewportOffsetY: 240,
    }),
    100 + (1500 - 44) - 240
  );

  // Clamps tiny or oversized viewportOffsetY cleanly into [24, clientHeight - 72]
  assert.equal(
    computeSyncedScrollTop({
      targetY: 1000,
      containerTop: 0,
      containerScrollTop: 0,
      containerClientHeight: 600,
      containerScrollHeight: 4000,
      viewportOffsetY: 4,
    }),
    1000 - 24
  );
  assert.equal(
    computeSyncedScrollTop({
      targetY: 1000,
      containerTop: 0,
      containerScrollTop: 0,
      containerClientHeight: 600,
      containerScrollHeight: 4000,
      viewportOffsetY: 590,
    }),
    1000 - (600 - 72)
  );

  // Off-screen cursor (viewportOffsetY: null) uses comfortable upper-third offset min(120, height * 0.22)
  assert.equal(
    computeSyncedScrollTop({
      targetY: 1500,
      containerTop: 0,
      containerScrollTop: 0,
      containerClientHeight: 800,
      containerScrollHeight: 4000,
      viewportOffsetY: null,
    }),
    1500 - 120
  );

  // Clamps into [0, maxScroll]
  assert.equal(
    computeSyncedScrollTop({
      targetY: 50,
      containerTop: 0,
      containerScrollTop: 0,
      containerClientHeight: 800,
      containerScrollHeight: 4000,
      viewportOffsetY: 200,
    }),
    0
  );
  assert.equal(
    computeSyncedScrollTop({
      targetY: 3950,
      containerTop: 0,
      containerScrollTop: 0,
      containerClientHeight: 800,
      containerScrollHeight: 4000,
      viewportOffsetY: 100,
    }),
    3200
  );
});
