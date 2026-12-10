import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.join(__dirname, '..', '..', 'src', 'lib');

const {
  MAX_FONT_FAMILY_LENGTH,
  MAX_FONT_CHAIN_LENGTH,
  cssFontFamily,
  isCssGenericFontFamily,
  isBundledFontFamily,
  sanitizeFontFamily,
  sanitizeFontChain,
  parseFontChainInput,
  formatCssFontFamilyItem,
  buildCssFontStack,
  normalizeFontStyle,
  resolveDocumentFontTokens,
  applyDocumentFontTokens,
  buildExportFontStyleDeclarations,
  getFontSettingsKey,
} = await loadTsModule(path.join(LIB_DIR, 'fonts.ts'));

test('wp6 fonts: sanitization, quote handling, generic keywords, and CSS injection escaping', () => {
  assert.equal(sanitizeFontFamily('  "LXGW WenKai"  '), 'LXGW WenKai');
  assert.equal(sanitizeFontFamily(" 'Noto Sans SC' "), 'Noto Sans SC');
  assert.equal(sanitizeFontFamily('Inter\u0000\r\n\tMono'), 'Inter Mono');
  assert.equal(sanitizeFontFamily(null), '');
  assert.equal(sanitizeFontFamily(123), '');
  assert.equal(sanitizeFontFamily('A'.repeat(200)).length, MAX_FONT_FAMILY_LENGTH);

  // Comma-separated input parsing respects quoted commas and unquoted apostrophes
  assert.deepEqual(
    parseFontChainInput('"Inter", \'LXGW WenKai\', Microsoft YaHei UI, inter'),
    ['Inter', 'LXGW WenKai', 'Microsoft YaHei UI']
  );
  assert.deepEqual(
    parseFontChainInput('"Font, With Comma", O\'Brien Sans, sans-serif'),
    ['Font, With Comma', "O'Brien Sans", 'sans-serif']
  );

  // Max length clamping and deduplication
  const many = Array.from({ length: 15 }, (_, i) => `Font ${i + 1}`);
  assert.equal(sanitizeFontChain(many).length, MAX_FONT_CHAIN_LENGTH);
  assert.deepEqual(
    sanitizeFontChain(['Arial', 'arial', '  ', '"ARIAL"', 'Georgia']),
    ['Arial', 'Georgia']
  );

  // Generic keywords and bundled web fonts are recognized accurately
  assert.equal(isCssGenericFontFamily('sans-serif'), true);
  assert.equal(isCssGenericFontFamily('BlinkMacSystemFont'), true);
  assert.equal(isCssGenericFontFamily('LXGW WenKai'), false);
  assert.equal(isBundledFontFamily('Figtree Variable'), true);
  assert.equal(isBundledFontFamily('source serif 4 variable'), true);
  assert.equal(isBundledFontFamily('JetBrains Mono Variable'), true);
  assert.equal(isBundledFontFamily('LXGW WenKai'), false);
  assert.equal(formatCssFontFamilyItem('sans-serif'), 'sans-serif');
  assert.equal(formatCssFontFamilyItem('blinkmacsystemfont'), 'BlinkMacSystemFont');
  assert.equal(formatCssFontFamilyItem('LXGW WenKai'), '"LXGW WenKai"');

  // CSS injection payload is neutralized inside double quotes
  const hostile = 'Arial"; } body { display: none; } /*';
  const escaped = cssFontFamily(hostile);
  assert.ok(escaped.startsWith('"') && escaped.endsWith('"'));
  assert.equal(escaped.slice(1, -1).includes('"'), false, 'Inner double quotes must be CSS-escaped');
  assert.ok(escaped.includes('\\22 '), 'Double quote must be encoded as \\22 ');

  // Stack deduplication preserves first occurrence
  assert.equal(
    buildCssFontStack(['Inter', 'LXGW WenKai', 'inter', 'sans-serif', 'SANS-SERIF']),
    '"Inter", "LXGW WenKai", sans-serif'
  );
});

test('wp6 fonts: resolveDocumentFontTokens handles presets, system, custom, and code chains', () => {
  // Default empty presets produce no CSS overrides (100% upstream parity)
  for (const preset of ['editorial', 'serif', 'sans', 'system']) {
    assert.deepEqual(resolveDocumentFontTokens({ fontStyle: preset }), {
      customFontFamily: null,
      userFontSans: null,
      userFontSerif: null,
      userFontMono: null,
    });
  }

  // Custom primary with no fallbacks matches upstream --custom-font-family contract
  assert.deepEqual(
    resolveDocumentFontTokens({ fontStyle: 'custom', customFontFamily: 'Arial' }),
    {
      customFontFamily: '"Arial"',
      userFontSans: null,
      userFontSerif: null,
      userFontMono: null,
    }
  );

  // Preset + fallback places user fallbacks immediately after bundled Latin fonts and dedupes
  const editorialWithFallback = resolveDocumentFontTokens({
    fontStyle: 'editorial',
    fontFallbackChain: ['LXGW WenKai', 'PingFang SC'],
  });
  assert.equal(editorialWithFallback.customFontFamily, null);
  assert.equal(
    editorialWithFallback.userFontSans,
    '"Figtree Variable", "LXGW WenKai", "PingFang SC", "Noto Sans SC", "Segoe UI Variable Text", "Microsoft YaHei UI", -apple-system, BlinkMacSystemFont, sans-serif'
  );
  assert.equal(
    editorialWithFallback.userFontSerif,
    '"Source Serif 4 Variable", "LXGW WenKai", "PingFang SC", "Noto Serif SC", "Source Han Serif SC", "Songti SC", "Georgia", serif'
  );
  assert.equal(editorialWithFallback.userFontMono, null);

  // System + fallback keeps system-ui first so CJK falls through to user chain
  const systemWithFallback = resolveDocumentFontTokens({
    fontStyle: 'system',
    fontFallbackChain: ['LXGW WenKai'],
  });
  assert.equal(systemWithFallback.userFontSans, 'system-ui, "LXGW WenKai", sans-serif');
  assert.equal(systemWithFallback.userFontSerif, null);

  // Custom + primary + fallbacks (deduping primary case-insensitively)
  const customChain = resolveDocumentFontTokens({
    fontStyle: 'custom',
    customFontFamily: 'Inter',
    fontFallbackChain: ['inter', 'LXGW WenKai', 'Microsoft YaHei UI'],
  });
  assert.equal(customChain.customFontFamily, '"Inter", "LXGW WenKai", "Microsoft YaHei UI"');
  assert.equal(customChain.userFontSans, null);

  // Custom with empty primary still uses fallback chain
  const customFallbackOnly = resolveDocumentFontTokens({
    fontStyle: 'custom',
    customFontFamily: '',
    fontFallbackChain: ['LXGW WenKai'],
  });
  assert.equal(customFallbackOnly.customFontFamily, '"LXGW WenKai"');

  // Code chain: fallback only keeps bundled JetBrains Mono Variable first
  const codeFallbackOnly = resolveDocumentFontTokens({
    fontStyle: 'editorial',
    codeFontFamily: '',
    codeFontFallbackChain: ['Sarasa Mono SC', 'Microsoft YaHei UI'],
  });
  assert.equal(
    codeFallbackOnly.userFontMono,
    '"JetBrains Mono Variable", "Sarasa Mono SC", "Microsoft YaHei UI", "Cascadia Code", "Fira Code", "Consolas", monospace'
  );

  // Code chain: custom primary + fallback keeps JetBrains Mono + monospace as safety net
  const codePrimaryAndFallback = resolveDocumentFontTokens({
    fontStyle: 'editorial',
    codeFontFamily: 'Fira Code',
    codeFontFallbackChain: ['LXGW WenKai Mono'],
  });
  assert.equal(
    codePrimaryAndFallback.userFontMono,
    '"Fira Code", "LXGW WenKai Mono", "JetBrains Mono Variable", monospace'
  );

  // Invalid/hostile fontStyle normalizes cleanly to editorial (preventing data-font attribute breakout)
  assert.equal(normalizeFontStyle('invalid-style'), 'editorial');
  assert.equal(normalizeFontStyle('editorial" onload="alert(1)'), 'editorial');
  assert.equal(
    resolveDocumentFontTokens({
      fontStyle: 'not-real',
      fontFallbackChain: ['LXGW WenKai'],
    }).userFontSans?.startsWith('"Figtree Variable", "LXGW WenKai"'),
    true
  );
});

test('wp6 fonts: applyDocumentFontTokens cleans stale vars & export declarations stay DRY', () => {
  const props = new Map();
  const mockRoot = {
    dataset: {},
    style: {
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    },
  };

  // Start in editorial with prose + code fallbacks
  applyDocumentFontTokens(mockRoot, {
    fontStyle: 'editorial',
    fontFallbackChain: ['LXGW WenKai'],
    codeFontFamily: 'Consolas',
    codeFontFallbackChain: ['Sarasa Mono SC'],
  });
  assert.equal(mockRoot.dataset.font, 'editorial');
  assert.equal(props.has('--custom-font-family'), false);
  assert.ok(props.get('--user-font-sans')?.includes('"LXGW WenKai"'));
  assert.ok(props.get('--user-font-serif')?.includes('"LXGW WenKai"'));
  assert.ok(props.get('--user-font-mono')?.startsWith('"Consolas", "Sarasa Mono SC"'));

  // Switch to custom mode: --user-font-sans and --user-font-serif must be removed cleanly
  applyDocumentFontTokens(mockRoot, {
    fontStyle: 'custom',
    customFontFamily: 'Georgia',
    fontFallbackChain: ['LXGW WenKai'],
    codeFontFamily: '',
    codeFontFallbackChain: [],
  });
  assert.equal(mockRoot.dataset.font, 'custom');
  assert.equal(props.get('--custom-font-family'), '"Georgia", "LXGW WenKai"');
  assert.equal(props.has('--user-font-sans'), false);
  assert.equal(props.has('--user-font-serif'), false);
  assert.equal(props.has('--user-font-mono'), false);

  // Switch back to plain editorial: all 4 custom properties cleared
  applyDocumentFontTokens(mockRoot, { fontStyle: 'editorial' });
  assert.equal(props.size, 0);

  // Export style declarations
  assert.equal(buildExportFontStyleDeclarations({ fontStyle: 'editorial' }), '');
  const exportDecls = buildExportFontStyleDeclarations({
    fontStyle: 'editorial',
    fontFallbackChain: ['LXGW WenKai'],
    codeFontFamily: 'Cascadia Code',
    codeFontFallbackChain: ['Sarasa Mono SC'],
  });
  assert.ok(exportDecls.includes('--user-font-sans: "Figtree Variable", "LXGW WenKai"'));
  assert.ok(exportDecls.includes('--user-font-serif: "Source Serif 4 Variable", "LXGW WenKai"'));
  assert.ok(exportDecls.includes('--user-font-mono: "Cascadia Code", "Sarasa Mono SC"'));

  const hostileExportDecls = buildExportFontStyleDeclarations({
    fontStyle: 'editorial" onload="x',
    fontFallbackChain: ['Evil"; } body { display: none; }'],
    codeFontFamily: 'Bad"Mono',
  });
  assert.ok(hostileExportDecls.includes('Evil\\22 ; } body { display: none; }'));
  assert.ok(hostileExportDecls.includes('Bad\\22 Mono'));

  // Settings key normalizes fontStyle and changes whenever any chain item or order changes
  const k1 = getFontSettingsKey({ fontStyle: 'editorial', fontFallbackChain: ['A', 'B'] });
  const k2 = getFontSettingsKey({ fontStyle: 'editorial', fontFallbackChain: ['B', 'A'] });
  const k3 = getFontSettingsKey({ fontStyle: 'editorial', fontFallbackChain: ['A', 'B'], codeFontFamily: 'Consolas' });
  const kInvalid = getFontSettingsKey({ fontStyle: 'bad-style', fontFallbackChain: ['A', 'B'] });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.equal(k1, kInvalid);
});
