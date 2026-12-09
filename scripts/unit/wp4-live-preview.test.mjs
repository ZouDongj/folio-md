import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LP_DIR = path.join(__dirname, '..', '..', 'src', 'lib', 'livePreview');

const {
  scanLivePreviewDocument,
  scanLivePreviewBlocks,
  parseMarkdownImageAt,
  selectionOverlapsRange,
  collectTextMatches,
} = await loadTsModule(path.join(LP_DIR, 'blockScanner.ts'));

const { scanInlineLine } = await loadTsModule(path.join(LP_DIR, 'inlineScanner.ts'));

test('wp4 blockScanner: detects frontmatter, callout, mermaid, codeblock, mathblock, table, image, and hr', () => {
  const doc = [
    '---',
    'title: Architecture Notes',
    'tags: [folio, live]',
    '---',
    '',
    '# Title',
    '',
    '> [!NOTE]',
    '> Callout line 1',
    '> Callout line 2',
    '',
    '| Name | Role |',
    '| :--- | ---: |',
    '| Alice | Eng |',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '```mermaid',
    'graph LR',
    '  A --> B',
    '```',
    '',
    '````markdown',
    '```js',
    'const x = 1;',
    '```',
    '````',
    '',
    '![Diagram](./assets/arch (1).png "Main view")',
    '',
    '---',
  ].join('\n');

  const blocks = scanLivePreviewBlocks(doc);
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['frontmatter', 'callout', 'table', 'mathblock', 'mermaid', 'codeblock', 'image', 'hr']
  );

  // Frontmatter keys extracted
  assert.deepEqual(blocks[0].meta.frontmatterKeys, ['title', 'tags']);

  // Callout spans all 3 lines
  assert.equal(blocks[1].meta.alertType, 'note');
  assert.equal(blocks[1].raw, '> [!NOTE]\n> Callout line 1\n> Callout line 2');

  // Mermaid code extracted cleanly
  assert.equal(blocks[4].meta.lang, 'mermaid');
  assert.equal(blocks[4].meta.code, 'graph LR\n  A --> B');

  // 4-backtick outer fence safely wraps nested 3-backtick fence
  assert.equal(blocks[5].meta.lang, 'markdown');
  assert.ok(blocks[5].meta.code.includes('```js'));

  // Standalone image with balanced parens & title
  assert.equal(blocks[6].meta.alt, 'Diagram');
  assert.equal(blocks[6].meta.src, './assets/arch (1).png');
  assert.equal(blocks[6].meta.title, 'Main view');

  // Exact slice invariance for every block
  for (const b of blocks) {
    assert.equal(doc.slice(b.from, b.to), b.raw);
  }
});

test('wp4 blockScanner: rejects false positives (Setext H2, unclosed fences/math, linked badges, prose dashes)', () => {
  const doc = [
    'Setext Heading',
    '---',
    '',
    '[![Badge](https://example.com/b.png)](https://example.com)',
    '',
    '$$ trailing prose after $$ invalid',
    '',
    '```js',
    'unclosed code block',
  ].join('\n');

  const blocks = scanLivePreviewBlocks(doc);
  assert.deepEqual(blocks, [], 'Setext H2, linked badges, trailing-prose $$, and unclosed fences must not become blocks');

  // Angle-bracket image path with spaces
  const angleImg = parseMarkdownImageAt('![Shot](<./my folder/pic 1.png>)', 0);
  assert.deepEqual(angleImg, {
    alt: 'Shot',
    src: './my folder/pic 1.png',
    title: undefined,
    endIndex: 32,
  });

  // Inclusive selection overlap checks
  assert.equal(selectionOverlapsRange([{ from: 10, to: 10 }], 10, 20), true);
  assert.equal(selectionOverlapsRange([{ from: 20, to: 20 }], 10, 20), true);
  assert.equal(selectionOverlapsRange([{ from: 9, to: 9 }], 10, 20), false);
  assert.equal(selectionOverlapsRange([{ from: 21, to: 21 }], 10, 20), false);
  assert.equal(selectionOverlapsRange([{ from: 5, to: 25 }], 10, 20), true);
});

test('wp4 inlineScanner: scans headings, lists, task boxes, emphasis, links, math, code spans, and shell guards', () => {
  const h2 = scanInlineLine('## Section **Bold**', 100);
  assert.equal(h2.lineKind, 'heading');
  assert.equal(h2.headingLevel, 2);
  assert.equal(h2.headingMarkerFrom, 100);
  assert.equal(h2.headingMarkerTo, 103);
  assert.equal(h2.tokens.length, 1);
  assert.equal(h2.tokens[0].kind, 'bold');

  const task = scanInlineLine('  - [x] Ship *fast* `**raw**` ~~old~~', 20);
  assert.equal(task.lineKind, 'task');
  assert.equal(task.task.checked, true);
  assert.equal(task.task.bracketPos, 25);
  assert.deepEqual(
    task.tokens.map((t) => t.kind),
    ['italic', 'code', 'strike']
  );

  // Word-boundary underscore safety (foo_bar_baz is NOT italic) + shell env vars NOT math + real inline math works
  const tricky = scanInlineLine('foo_bar_baz and $HOME/$USER and $100 and $x^2$ and [Folio](https://folio.dev)', 0);
  assert.deepEqual(
    tricky.tokens.map((t) => ({ kind: t.kind, formula: t.formula, url: t.url })),
    [
      { kind: 'math', formula: 'x^2', url: undefined },
      { kind: 'link', formula: undefined, url: 'https://folio.dev' },
    ]
  );

  // Escaped characters do not trigger formatting
  const escaped = scanInlineLine('\\*literal\\* and \\$5\\$', 0);
  assert.equal(escaped.tokens.length, 0);

  // Single `*` does not prematurely close on `**`
  const mixedStars = scanInlineLine('*a**b*', 0);
  assert.equal(mixedStars.tokens.length, 1);
  assert.equal(mixedStars.tokens[0].kind, 'italic');
  assert.equal(mixedStars.tokens[0].from, 0);
  assert.equal(mixedStars.tokens[0].to, 6);
});

test('wp4 scanners: CommonMark edge cases, apostrophe image paths, and Unicode find offsets', () => {
  // Unclosed code fence stops block scan to EOF and records unclosedFenceFrom
  const unclosedDoc = [
    '# Header',
    '',
    '```markdown',
    '> [!NOTE]',
    '> Should stay raw inside unclosed fence',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
  ].join('\n');
  const unclosedScan = scanLivePreviewDocument(unclosedDoc);
  assert.deepEqual(unclosedScan.blocks, [], 'Blocks inside an unclosed fence must not collapse');
  assert.equal(unclosedScan.unclosedFenceFrom, unclosedDoc.indexOf('```markdown'));

  // Mismatched table columns, 4-space indented table/image, multi-$$ single line, and empty $$ are rejected
  const falsePositiveDoc = [
    '| A | B | C |',
    '| --- | --- |',
    '| 1 | 2 | 3 |',
    '',
    '    | Indented | Table |',
    '    | --- | --- |',
    '',
    '    ![Indented](./code.png)',
    '',
    '$$a$$ and $$b$$',
    '',
    '$$',
    '   ',
    '$$',
  ].join('\n');
  assert.deepEqual(scanLivePreviewBlocks(falsePositiveDoc), []);

  // List item immediately after a table is NOT swallowed into the table block
  const tableThenList = ['| K | V |', '| --- | --- |', '| a | b |', '- item | with pipe'].join('\n');
  const tblBlocks = scanLivePreviewBlocks(tableThenList);
  assert.equal(tblBlocks.length, 1);
  assert.equal(tblBlocks[0].kind, 'table');
  assert.equal(tblBlocks[0].endLine, 2);

  // Apostrophes inside local filenames must not trigger title-quote mode
  const apostropheSrc = "![Chart](./Bob's chart.png)";
  const apostropheImg = parseMarkdownImageAt(apostropheSrc, 0);
  assert.deepEqual(apostropheImg, {
    alt: 'Chart',
    src: "./Bob's chart.png",
    title: undefined,
    endIndex: apostropheSrc.length,
  });
  const apostropheTitleSrc = '![Cover](./O\'Reilly/fig (1).png "Book")';
  const apostropheWithTitle = parseMarkdownImageAt(apostropheTitleSrc, 0);
  assert.deepEqual(apostropheWithTitle, {
    alt: 'Cover',
    src: "./O'Reilly/fig (1).png",
    title: 'Book',
    endIndex: apostropheTitleSrc.length,
  });

  // Unicode case-folding expansion (Turkish U+0130 'İ' -> length 2 under toLowerCase) must preserve exact UTF-16 offsets
  const unicodeDoc = 'İ foo İ foo';
  const matches = collectTextMatches(unicodeDoc, 'foo');
  assert.deepEqual(matches, [
    { from: 2, to: 5 },
    { from: 8, to: 11 },
  ]);
  for (const m of matches) {
    assert.equal(unicodeDoc.slice(m.from, m.to), 'foo');
    assert.ok(m.to <= unicodeDoc.length);
  }
});
