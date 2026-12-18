import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const {
  findLocalImageSrcSpans,
  inlineLocalImagesInHtml,
} = require(path.join(REPO_ROOT, 'electron', 'exportAssets.cjs'));
const {
  createDefaultPinState,
  addExcerptToState,
} = require(path.join(REPO_ROOT, 'electron', 'pinStore.cjs'));
const MarkdownIt = require('markdown-it');

/**
 * Loads a TypeScript module that may import both relative `.ts` files and bare npm packages
 * by rewriting relative TS imports recursively and resolving bare specifiers to file:// URLs.
 */
const tsUrlCache = new Map();
function resolveLocalTs(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && candidate.endsWith('.ts')) {
      return candidate;
    }
  }
  return null;
}

function toTsModuleUrl(absPath) {
  const resolved = path.resolve(absPath);
  if (tsUrlCache.has(resolved)) return tsUrlCache.get(resolved);
  const source = fs.readFileSync(resolved, 'utf8');
  let js = stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: resolved });
  js = js.replace(
    /(\b(?:import|export)\b[^'"]*?\bfrom\s*)(['"])([^'"]+)\2/g,
    (full, prefix, quote, spec) => {
      if (spec.startsWith('.')) {
        const target = resolveLocalTs(resolved, spec);
        if (!target) return full;
        return `${prefix}${quote}${toTsModuleUrl(target)}${quote}`;
      }
      try {
        const pkgPath = require.resolve(spec, { paths: [REPO_ROOT] });
        return `${prefix}${quote}${pathToFileURL(pkgPath).href}${quote}`;
      } catch {
        return full;
      }
    }
  );
  const url = `data:text/javascript;base64,${Buffer.from(js, 'utf8').toString('base64')}`;
  tsUrlCache.set(resolved, url);
  return url;
}

const {
  isUncUri,
  mathPlugin,
  parseYamlFrontmatterEntries,
} = await import(toTsModuleUrl(path.join(REPO_ROOT, 'src', 'lib', 'markdown.ts')));

function createMathMd() {
  const md = new MarkdownIt({ html: true, linkify: true, typographer: true, breaks: false });
  md.use(mathPlugin);
  return md;
}

function extractInlineFormulas(md, source) {
  const tokens = md.parse(source, { language: 'en' });
  const formulas = [];
  for (const tok of tokens) {
    if (tok.type === 'inline' && tok.children) {
      for (const child of tok.children) {
        if (child.type === 'math_inline') formulas.push(child.content);
      }
    }
  }
  return formulas;
}

function extractBlockFormulas(md, source) {
  const tokens = md.parse(source, { language: 'en' });
  return tokens.filter((t) => t.type === 'math_block').map((t) => t.content);
}

test('s3 PV-01 (+RT-03): inline math aborts rejected intermediate $ and skips backtick code spans in \\(...\\)', () => {
  const md = createMathMd();

  // Currency followed by real inline formula
  assert.deepEqual(
    extractInlineFormulas(md, 'The price is $100 and the formula is $x^2$.'),
    ['x^2']
  );
  assert.deepEqual(
    extractInlineFormulas(md, '售价$100，公式为$x^2$。'),
    ['x^2']
  );
  assert.deepEqual(
    extractInlineFormulas(md, '售价$100，$x^2$。'),
    ['x^2']
  );

  // Shell variables followed by real inline formula
  assert.deepEqual(
    extractInlineFormulas(md, 'Check $HOME/$USER then solve $E = mc^2$.'),
    ['E = mc^2']
  );
  assert.deepEqual(
    extractInlineFormulas(md, 'Use "$HOME" and "$USER"'),
    []
  );
  assert.deepEqual(
    extractInlineFormulas(md, 'Use "$HOME" and "$USER" then $a + b$.'),
    ['a + b']
  );
  assert.deepEqual(
    extractInlineFormulas(md, "Use '$HOME' and '$USER'"),
    []
  );
  assert.deepEqual(
    extractInlineFormulas(md, 'Cost $50 ($USD) and $HOME/$USER,$y^2$.'),
    ['y^2']
  );

  // Preserves legitimate ordinal & derivative prime math
  assert.deepEqual(
    extractInlineFormulas(md, 'The $i$th and $n$th terms with $f\'$th derivative and $a$,$b$.'),
    ['i', 'n', "f'", 'a', 'b']
  );

  // \(...\) skips backtick code spans and rejects nested \(
  assert.deepEqual(
    extractInlineFormulas(md, 'Use \\( to open and `\\)` to close.'),
    []
  );
  assert.deepEqual(
    extractInlineFormulas(md, 'Use \\( to open and `\\)` to close, e.g. \\(x^2\\).'),
    ['x^2']
  );
  assert.deepEqual(
    extractInlineFormulas(md, 'Valid \\(a + b\\) and code `\\(c + d\\)`.'),
    ['a + b']
  );
});

test('s3 PV-02: single-line math_block rejects multiple $$...$$ blocks on one line', () => {
  const md = createMathMd();

  assert.deepEqual(extractBlockFormulas(md, '$$a$$ and $$b$$'), []);
  assert.deepEqual(extractBlockFormulas(md, '\\[a\\] and \\[b\\]'), []);
  assert.deepEqual(extractBlockFormulas(md, '$$e = mc^2$$ trailing text'), []);
  assert.deepEqual(extractBlockFormulas(md, '$$   $$'), []);

  // Valid single-line and multi-line math blocks still work
  assert.deepEqual(extractBlockFormulas(md, '$$x^2 + y^2 = z^2$$'), ['x^2 + y^2 = z^2']);
  assert.deepEqual(extractBlockFormulas(md, '\\[\\int_0^1 x\\,dx\\]'), ['\\int_0^1 x\\,dx']);
  assert.deepEqual(extractBlockFormulas(md, '$$\na + b = c\n$$'), ['a + b = c']);

  // PV-17: math_block renders sticky .katex-toolbar instead of overlapping .excerpt-pin-float
  const html = md.render('$$x^2 \\tag{1}$$', { language: 'en' });
  assert.match(html, /<div class="katex-toolbar"><button[^>]*data-pin-kind="math"/);
  assert.doesNotMatch(html, /excerpt-pin-float/);
});

test('s3 PV-03 (+RT-04): parseYamlFrontmatterEntries validates strict YAML and rejects prose/headings/URLs', () => {
  const valid = parseYamlFrontmatterEntries([
    'title: "Architecture: Spec"',
    "mixed: \"Hello\" and 'World'",
    'multi: "First" and "Second"',
    'author: Alice',
    '# inline comment after key',
    'tags:',
    '  - markdown',
    '  - desktop',
    'summary: |',
    '  Line one',
    '  Line two',
    '标题: 中文键名',
  ]);
  assert.deepEqual(valid, [
    { key: 'title', value: 'Architecture: Spec' },
    { key: 'mixed', value: "\"Hello\" and 'World'" },
    { key: 'multi', value: '"First" and "Second"' },
    { key: 'author', value: 'Alice' },
    { key: 'tags', value: 'markdown, desktop' },
    { key: 'summary', value: 'Line one Line two' },
    { key: '标题', value: '中文键名' },
  ]);

  // Rejects blank first line, leading headings, bare URLs, and arbitrary prose between --- rules
  assert.equal(parseYamlFrontmatterEntries(['', 'title: Bad']), null);
  assert.equal(parseYamlFrontmatterEntries(['# Not Frontmatter', 'Note: prose']), null);
  assert.equal(parseYamlFrontmatterEntries(['## Heading Only']), null);
  assert.equal(parseYamlFrontmatterEntries(['https://example.com']), null);
  assert.equal(parseYamlFrontmatterEntries(['Just plain prose']), null);
  assert.equal(parseYamlFrontmatterEntries([]), null);
});

test('s3 RT-09: isUncUri catches raw, mixed, percent-encoded, double-encoded, file://, and folio-file:// UNC URIs', () => {
  const uncCases = [
    '//evil.host/share/pic.png',
    '\\\\evil.host\\share\\pic.png',
    '/\\evil.host/share/pic.png',
    '\\/evil.host/share/pic.png',
    '%5C%5Cevil.host%5Cshare%5Cpic.png',
    '%5c%5cevil.host/share/pic%ZZ.png',
    '%2F%2Fevil.host/share/pic.png',
    '%255C%255Cevil.host%255Cshare%255Cpic.png',
    'file://evil.host/share/pic.png',
    'file:////evil.host/share/pic.png',
    'file:///\\\\evil.host\\share\\pic.png',
    'file:///%5C%5Cevil.host/share/pic.png',
    'file://localhost/%5C%5Cevil.host/share/pic.png',
    'folio-file://local?path=%5C%5Cevil.host%5Cshare%5Cpic.png',
    'folio-file://local?path=//evil.host/share/pic.png',
  ];
  for (const sample of uncCases) {
    assert.equal(isUncUri(sample), true, `Expected UNC to be blocked: ${sample}`);
  }

  const safeCases = [
    'https://example.com/pic.png',
    'http://localhost:3000/a.png',
    './assets/chart.png',
    'figure #1.png',
    '/Users/alice/docs/pic.png',
    'C:/Users/alice/pic.png',
    'C:\\Users\\alice\\pic.png',
    'C:%5CUsers%5Calice%5Cpic.png',
    'file:///C:/Users/alice/pic.png',
    'file:///Users/alice/pic.png',
    'file://localhost/C:/Users/alice/pic.png',
    'folio-file://local?path=C%3A%2FUsers%2Falice%2Fpic.png',
    'data:image/png;base64,iVBORw0KGgo=',
  ];
  for (const sample of safeCases) {
    assert.equal(isUncUri(sample), false, `Expected safe URI not to be flagged as UNC: ${sample}`);
  }
});

test('s3 EL-11: inlineLocalImagesInHtml uses quote-aware scanning and fileURLToPath with &amp;/?query/#hash', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-s3-el11-'));
  try {
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const chartPath = path.join(tmpDir, 'chart.png');
    const ampPath = path.join(tmpDir, 'a&b chart.png');
    fs.writeFileSync(chartPath, pngBytes);
    fs.writeFileSync(ampPath, pngBytes);

    const expectedDataUri = `data:image/png;base64,${pngBytes.toString('base64')}`;
    const folioSrc = `folio-file://local?path=${encodeURIComponent(chartPath.replace(/\\/g, '/'))}`;
    const fileUrl = `${pathToFileURL(ampPath).href}?v=2&amp;fmt=png#section`;

    const html = [
      '<style>.x::after { content: "<img src=\\"file:///fake.png\\">"; }</style>',
      '<!-- <img src="file:///comment.png"> -->',
      `<img alt="A -> B" src="${folioSrc}" title="x > y">`,
      `<img title="left > right" src="${fileUrl}" alt="amp & query">`,
      '<img alt="unc1" src="file://evil.host/share/leak.png">',
      '<img alt="unc2" src="file:////evil.host/share/leak.png">',
      '<img alt="unc3" src="folio-file://local?path=%5C%5Cevil.host%5Cshare%5Cleak.png">',
    ].join('\n');

    const spans = findLocalImageSrcSpans(html);
    assert.equal(spans.length, 5, 'Scanner must skip <style> and HTML comments and match all 5 real <img> tags');

    const out = await inlineLocalImagesInHtml(html);
    assert.ok(
      out.includes(`<img alt="A -> B" src="${expectedDataUri}" title="x > y">`),
      `Expected <img alt="A -> B"> to inline cleanly, got:\n${out}`
    );
    assert.ok(
      out.includes(`<img title="left > right" src="${expectedDataUri}" alt="amp & query">`),
      `Expected file:// URL with &amp;, ?query, and #hash to inline cleanly, got:\n${out}`
    );
    // UNC images must never be inlined
    assert.ok(out.includes('src="file://evil.host/share/leak.png"'));
    assert.ok(out.includes('src="file:////evil.host/share/leak.png"'));
    assert.ok(out.includes('src="folio-file://local?path=%5C%5Cevil.host%5Cshare%5Cleak.png"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('s3 EL-08: pinStore keeps distinct selection excerpts from the same paragraph line while deduplicating blocks', () => {
  let state = createDefaultPinState();

  // Two distinct phrases from the same file and same paragraph sourceLine (line 12)
  state = addExcerptToState(state, {
    title: 'First phrase',
    kind: 'selection',
    html: '<p>First phrase</p>',
    plainText: 'First phrase',
    sourceFilePath: 'C:\\docs\\notes.md',
    sourceFileName: 'notes.md',
    sourceHeading: 'Intro',
    sourceLine: 12,
  });
  state = addExcerptToState(state, {
    title: 'Second phrase',
    kind: 'selection',
    html: '<p>Second phrase</p>',
    plainText: 'Second phrase',
    sourceFilePath: 'C:/docs/notes.md',
    sourceFileName: 'notes.md',
    sourceHeading: 'Intro',
    sourceLine: 12,
  });
  assert.equal(state.items.length, 2, 'Two different selection phrases on the same line must both be kept');
  assert.deepEqual(
    state.items.map((i) => i.plainText),
    ['Second phrase', 'First phrase']
  );

  // Re-pinning the exact same selection text in the same file deduplicates cleanly
  state = addExcerptToState(state, {
    title: 'First phrase',
    kind: 'selection',
    html: '<p>First phrase</p>',
    plainText: 'First phrase',
    sourceFilePath: 'C:\\docs\\notes.md',
    sourceFileName: 'notes.md',
    sourceHeading: 'Intro',
    sourceLine: 12,
  });
  assert.equal(state.items.length, 2, 'Identical selection plainText in same file must deduplicate');
  assert.equal(state.items[0].plainText, 'First phrase');

  // Non-selection block excerpts on the same (file, line, kind) still deduplicate
  state = addExcerptToState(state, {
    title: 'Code v1',
    kind: 'code',
    html: '<pre><code>v1</code></pre>',
    plainText: 'v1',
    sourceFilePath: 'C:\\docs\\notes.md',
    sourceFileName: 'notes.md',
    sourceHeading: 'Code',
    sourceLine: 30,
  });
  state = addExcerptToState(state, {
    title: 'Code v2',
    kind: 'code',
    html: '<pre><code>v2</code></pre>',
    plainText: 'v2',
    sourceFilePath: 'C:\\docs\\notes.md',
    sourceFileName: 'notes.md',
    sourceHeading: 'Code',
    sourceLine: 30,
  });
  const codeItems = state.items.filter((i) => i.kind === 'code');
  assert.equal(codeItems.length, 1, 'Non-selection blocks at same (file, line, kind) must still deduplicate');
  assert.equal(codeItems[0].plainText, 'v2');
});
