import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.join(__dirname, '..', '..', 'src', 'lib');
const LP_DIR = path.join(LIB_DIR, 'livePreview');

const {
  ESCAPE_PRIORITY,
  createEscapeStack,
  globalEscapeStack,
  hasActiveEscapeLayer,
} = await loadTsModule(path.join(LIB_DIR, 'escapeStackCore.ts'));

const {
  scanLivePreviewDocument,
  scanLivePreviewBlocks,
  parseMarkdownImageAt,
  findHeadingLineForHash,
} = await loadTsModule(path.join(LP_DIR, 'blockScanner.ts'));

const {
  scanInlineLine,
  computeWrapSelectionEdit,
} = await loadTsModule(path.join(LP_DIR, 'inlineScanner.ts'));

test('s2 UX-03: hasActiveEscapeLayer tracks global stack registration accurately', () => {
  assert.equal(hasActiveEscapeLayer(), false);
  const unsub1 = globalEscapeStack.register(() => {}, ESCAPE_PRIORITY.POPOVER);
  assert.equal(hasActiveEscapeLayer(), true);
  const unsub2 = globalEscapeStack.register(() => {}, ESCAPE_PRIORITY.PANEL);
  assert.equal(hasActiveEscapeLayer(), true);
  unsub1();
  // Idempotent double-unregister must keep remaining layer active
  unsub1();
  assert.equal(hasActiveEscapeLayer(), true);
  unsub2();
  assert.equal(hasActiveEscapeLayer(), false);

  const localStack = createEscapeStack();
  assert.equal(localStack.hasActive(), false);
  const u = localStack.register(() => {}, ESCAPE_PRIORITY.MODAL);
  assert.equal(localStack.hasActive(), true);
  u();
  assert.equal(localStack.hasActive(), false);
});

test('s2 LP-03: multiline display math supports closing $$ on formula line without breaking trailing-text rejection', () => {
  const doc = [
    '$$',
    'x = 1 $$',
    '',
    'Normal prose **bold**',
    '',
    '$$',
    'y = 2',
    '$$',
    '',
    '$$a$$ trailing text',
  ].join('\n');

  const blocks = scanLivePreviewBlocks(doc);
  assert.deepEqual(
    blocks.map((b) => ({ kind: b.kind, startLine: b.startLine, endLine: b.endLine })),
    [
      { kind: 'mathblock', startLine: 0, endLine: 1 },
      { kind: 'mathblock', startLine: 5, endLine: 7 },
    ]
  );
  assert.equal(blocks[0].raw, '$$\nx = 1 $$');
  assert.equal(blocks[1].raw, '$$\ny = 2\n$$');

  // Opening line with formula + closing $$ on line 2
  const inlineStartMath = scanLivePreviewBlocks('$$a + b\n= c $$');
  assert.equal(inlineStartMath.length, 1);
  assert.equal(inlineStartMath[0].kind, 'mathblock');

  // Single-line trailing text and empty blocks remain rejected
  assert.deepEqual(scanLivePreviewBlocks('$$a$$ b\n\n$$\n  \n$$'), []);
});

test('s2 LP-04: recursive nested inline spans and symmetric run-length guards', () => {
  // Linked badge image
  const badge = scanInlineLine('[![Badge](https://example.com/b.png)](https://example.com)', 0);
  assert.deepEqual(
    badge.tokens.map((t) => ({ kind: t.kind, url: t.url, linkHref: t.linkHref })),
    [
      { kind: 'link', url: 'https://example.com', linkHref: undefined },
      { kind: 'image', url: 'https://example.com/b.png', linkHref: 'https://example.com' },
    ]
  );

  // Bold wrapping inline code
  const boldCode = scanInlineLine('**bold `code`**', 0);
  assert.deepEqual(
    boldCode.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [
      { kind: 'bold', from: 0, to: 15 },
      { kind: 'code', from: 7, to: 13 },
    ]
  );

  // Bold wrapping link
  const boldLink = scanInlineLine('**click [here](https://example.com)**', 0);
  assert.deepEqual(
    boldLink.tokens.map((t) => ({ kind: t.kind, url: t.url })),
    [
      { kind: 'bold', url: undefined },
      { kind: 'link', url: 'https://example.com' },
    ]
  );

  // Link wrapping bold
  const linkBold = scanInlineLine('[**bold**](https://example.com)', 0);
  assert.deepEqual(
    linkBold.tokens.map((t) => ({ kind: t.kind, url: t.url })),
    [
      { kind: 'link', url: 'https://example.com' },
      { kind: 'bold', url: undefined },
    ]
  );

  // Split triple emphasis: ***bold** and italic* and ***italic* and bold**
  const split1 = scanInlineLine('***bold** and italic*', 0);
  assert.deepEqual(
    split1.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [
      { kind: 'italic', from: 0, to: 21 },
      { kind: 'bold', from: 1, to: 9 },
    ]
  );

  const split2 = scanInlineLine('***italic* and bold**', 0);
  assert.deepEqual(
    split2.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [
      { kind: 'bold', from: 0, to: 21 },
      { kind: 'italic', from: 2, to: 10 },
    ]
  );

  // Trailing combined triple delimiter
  const trail1 = scanInlineLine('**bold and *italic***', 0);
  assert.deepEqual(
    trail1.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [
      { kind: 'bold', from: 0, to: 21 },
      { kind: 'italic', from: 11, to: 19 },
    ]
  );

  // Already-closed inner *b* must NOT prematurely split a later *** inside bold (`**a *b* c*** d**`)
  const closedInnerTriple = scanInlineLine('**a *b* c*** d**', 0);
  assert.deepEqual(
    closedInnerTriple.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [
      { kind: 'bold', from: 0, to: 16 },
      { kind: 'italic', from: 4, to: 7 },
    ]
  );

  // Closed *b* followed by genuinely unclosed *c* still splits trailing *** cleanly
  const mixedInnerTriple = scanInlineLine('**a *b* and *c***', 0);
  assert.deepEqual(
    mixedInnerTriple.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [
      { kind: 'bold', from: 0, to: 17 },
      { kind: 'italic', from: 4, to: 7 },
      { kind: 'italic', from: 12, to: 15 },
    ]
  );

  // Symmetric double-delimiter run-length guards (** and ~~ must not close on *** / ~~~)
  const boldLonger = scanInlineLine('**a***b**', 0);
  assert.deepEqual(
    boldLonger.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [{ kind: 'bold', from: 0, to: 9 }]
  );
  const strikeLonger = scanInlineLine('~~a~~~b~~', 0);
  assert.deepEqual(
    strikeLonger.tokens.map((t) => ({ kind: t.kind, from: t.from, to: t.to })),
    [{ kind: 'strike', from: 0, to: 9 }]
  );
});

test('s2 LP-08: nested-list indented code fences and indented code line suppression', () => {
  const listFenceDoc = [
    '- Outer item',
    '  - Nested item',
    '    ```ts',
    '    const a = *notItalic*;',
    '    ```',
    '',
    'Paragraph before indented code:',
    '',
    '    const b = **notBold**;',
    '    - [ ] Not a live task',
  ].join('\n');

  const scan = scanLivePreviewDocument(listFenceDoc);
  assert.equal(scan.blocks.length, 1);
  assert.equal(scan.blocks[0].kind, 'codeblock');
  assert.equal(scan.blocks[0].startLine, 2);
  assert.equal(scan.blocks[0].endLine, 4);
  assert.equal(scan.blocks[0].meta.lang, 'ts');
  assert.equal(scan.blocks[0].meta.code, 'const a = *notItalic*;');
  assert.equal(scan.blocks[0].meta.fenceIndent, 4);

  // Lines 8 and 9 are CommonMark indented code lines (outside list)
  assert.equal(scan.indentedCodeLines.has(8), true);
  assert.equal(scan.indentedCodeLines.has(9), true);
  assert.equal(scan.indentedCodeLines.has(0), false);

  // Standalone scanInlineLine suppresses inline formatting on 4-space indented code lines
  assert.deepEqual(scanInlineLine('    const x = *foo* **bar**', 0).tokens, []);
  assert.deepEqual(
    scanInlineLine('    - [ ] Task', 0, undefined, { isIndentedCode: true }).task,
    undefined
  );
});

test('s2 LP-09: Windows backslash paren paths and CommonMark escaped parens', () => {
  const winImg = parseMarkdownImageAt('![Win](C:\\dir\\(test)\\pic.png)', 0);
  assert.deepEqual(winImg, {
    alt: 'Win',
    src: 'C:\\dir\\(test)\\pic.png',
    title: undefined,
    endIndex: 29,
  });

  const escImg = parseMarkdownImageAt('![Arch](./assets/arch\\(1\\).png "Fig")', 0);
  assert.deepEqual(escImg, {
    alt: 'Arch',
    src: './assets/arch(1).png',
    title: 'Fig',
    endIndex: 37,
  });

  const links = scanInlineLine('[Win](C:\\dir\\(test)\\doc.md) and [Esc](./docs/spec\\(v2\\).md)', 0);
  assert.deepEqual(
    links.tokens.map((t) => ({ kind: t.kind, url: t.url })),
    [
      { kind: 'link', url: 'C:\\dir\\(test)\\doc.md' },
      { kind: 'link', url: './docs/spec(v2).md' },
    ]
  );
});

test('s2 LP-10: tightened inline math guards and Unicode-aware CJK word boundaries', () => {
  assert.deepEqual(scanInlineLine('$50 ($USD)', 0).tokens, []);
  assert.deepEqual(scanInlineLine('"$HOME" and "$USER"', 0).tokens, []);
  assert.deepEqual(scanInlineLine("'$HOME' and '$USER'", 0).tokens, []);

  const envThenMath = scanInlineLine('$HOME/$USER,$x^2$', 0);
  assert.deepEqual(
    envThenMath.tokens.map((t) => ({ kind: t.kind, formula: t.formula })),
    [{ kind: 'math', formula: 'x^2' }]
  );

  const cjkCurrencyMath = scanInlineLine('售价$100，公式为$x^2$。', 0);
  assert.deepEqual(
    cjkCurrencyMath.tokens.map((t) => ({ kind: t.kind, formula: t.formula })),
    [{ kind: 'math', formula: 'x^2' }]
  );

  // Legitimate inline math edge cases still pass
  const legitMath = scanInlineLine("$i$th and $a$,$b$ and ($E=mc^2$) and $f'$th", 0);
  assert.deepEqual(
    legitMath.tokens.map((t) => t.formula),
    ['i', 'a', 'b', 'E=mc^2', "f'"]
  );

  // CJK underscore intraword boundary safety
  assert.deepEqual(scanInlineLine('变量_foo_值', 0).tokens, []);
  const spacedCjk = scanInlineLine('变量 _foo_ 值', 0);
  assert.equal(spacedCjk.tokens.length, 1);
  assert.equal(spacedCjk.tokens[0].kind, 'italic');
});

test('s2 LP-11: nested blockquotes and inner headings/lists/tasks', () => {
  const nestedQuote = scanInlineLine('> > Deep quote **bold**', 10);
  assert.equal(nestedQuote.lineKind, 'blockquote');
  assert.deepEqual(nestedQuote.blockquote, { markerFrom: 10, markerTo: 14, depth: 2 });
  assert.equal(nestedQuote.tokens[0].kind, 'bold');

  const quotedH2 = scanInlineLine('> ## Quoted Heading', 0);
  assert.equal(quotedH2.blockquote.depth, 1);
  assert.equal(quotedH2.headingLevel, 2);
  assert.equal(quotedH2.headingMarkerFrom, 2);
  assert.equal(quotedH2.headingMarkerTo, 5);

  const quotedTask = scanInlineLine('> - [ ] Quoted Task', 0);
  assert.equal(quotedTask.blockquote.depth, 1);
  assert.deepEqual(quotedTask.task, {
    markerFrom: 2,
    markerTo: 8,
    bracketPos: 5,
    checked: false,
  });

  const deepTask = scanInlineLine('> > - [x] Done Task', 0);
  assert.equal(deepTask.blockquote.depth, 2);
  assert.equal(deepTask.task.checked, true);
  assert.equal(deepTask.task.bracketPos, 7);

  const quotedBullet = scanInlineLine('> - Bullet item', 0);
  assert.equal(quotedBullet.blockquote.depth, 1);
  assert.ok(quotedBullet.bullet);

  const quotedOrdered = scanInlineLine('> 1. Step one', 0);
  assert.equal(quotedOrdered.blockquote.depth, 1);
  assert.ok(quotedOrdered.ordered);
});

test('s2 LP-12: 1-col tables, bare pipe rejection, table termination before $$/HR, and YAML frontmatter comments/URLs', () => {
  // 1-col tables (leading pipe and trailing pipe)
  const oneColLead = scanLivePreviewBlocks('| H\n| ---\n| v');
  assert.equal(oneColLead.length, 1);
  assert.equal(oneColLead[0].kind, 'table');

  const oneColTrail = scanLivePreviewBlocks('H |\n--- |\nv |');
  assert.equal(oneColTrail.length, 1);
  assert.equal(oneColTrail[0].kind, 'table');

  // Bare `|` must NOT become a table
  assert.deepEqual(scanLivePreviewBlocks('|\n| --- |\n| v |'), []);

  // Table followed immediately by `$$ |x| $$` and `---` HR must terminate cleanly
  const tblThenMath = scanLivePreviewBlocks('| A | B |\n| --- | --- |\n| 1 | 2 |\n$$ |x| $$');
  assert.deepEqual(
    tblThenMath.map((b) => ({ kind: b.kind, startLine: b.startLine, endLine: b.endLine })),
    [
      { kind: 'table', startLine: 0, endLine: 2 },
      { kind: 'mathblock', startLine: 3, endLine: 3 },
    ]
  );

  const tblThenHr = scanLivePreviewBlocks('| A | B |\n| --- | --- |\n| 1 | 2 |\n---');
  assert.deepEqual(
    tblThenHr.map((b) => ({ kind: b.kind, startLine: b.startLine, endLine: b.endLine })),
    [
      { kind: 'table', startLine: 0, endLine: 2 },
      { kind: 'hr', startLine: 3, endLine: 3 },
    ]
  );

  // YAML frontmatter with # comments and https:// value succeeds
  const validFm = scanLivePreviewBlocks(
    '---\n# Frontmatter metadata comment\ntitle: Spec\n# URL entry\nurl: https://example.com\n---\n\nBody'
  );
  assert.equal(validFm.length, 1);
  assert.equal(validFm[0].kind, 'frontmatter');
  assert.deepEqual(validFm[0].meta.frontmatterKeys, ['title', 'url']);

  // Bare URL between --- rules is NOT frontmatter (rendered as two HRs instead)
  const urlBetweenHrs = scanLivePreviewBlocks('---\nhttps://example.com\n---');
  assert.equal(
    urlBetweenHrs.some((b) => b.kind === 'frontmatter'),
    false
  );
});

test('s2 LP-15 & LP-16: heading hash resolution and toggle-aware wrapSelection', () => {
  const doc = [
    '---',
    'title: Ignore Frontmatter',
    '---',
    '',
    '# Intro',
    '',
    '```md',
    '# Not A Real Heading',
    '```',
    '',
    '## Section **Bold**',
    '',
    '## Intro',
    '',
    '### 中文 标题',
  ].join('\n');

  assert.equal(findHeadingLineForHash(doc, '#intro'), 4);
  assert.equal(findHeadingLineForHash(doc, 'INTRO'), 4);
  assert.equal(findHeadingLineForHash(doc, 'not-a-real-heading'), null);
  assert.equal(findHeadingLineForHash(doc, 'section-bold'), 10);
  assert.equal(findHeadingLineForHash(doc, 'intro-2'), 12);
  assert.equal(findHeadingLineForHash(doc, encodeURIComponent('中文-标题')), 14);

  // LP-16: wrap -> unwrap -> bold+italic composition
  const w1 = computeWrapSelectionEdit('word', 0, 4, '**', '**', 'bold');
  assert.equal(w1.insert, '**word**');
  assert.equal(w1.selectionAnchor, 2);
  assert.equal(w1.selectionHead, 6);

  const w2 = computeWrapSelectionEdit('**word**', 2, 6, '**', '**', 'bold');
  assert.equal(w2.from, 0);
  assert.equal(w2.to, 8);
  assert.equal(w2.insert, 'word');
  assert.equal(w2.selectionAnchor, 0);
  assert.equal(w2.selectionHead, 4);

  // Selecting markers too unwraps cleanly
  const w3 = computeWrapSelectionEdit('**word**', 0, 8, '**', '**', 'bold');
  assert.equal(w3.insert, 'word');

  // Ctrl+I on **word** composes to ***word*** instead of unwrapping a single *
  const w4 = computeWrapSelectionEdit('**word**', 2, 6, '*', '*', 'italic');
  assert.equal(w4.from, 2);
  assert.equal(w4.to, 6);
  assert.equal(w4.insert, '*word*');

  // Ctrl+I on ***word*** unwraps the italic * cleanly back to **word**
  const w5 = computeWrapSelectionEdit('***word***', 3, 7, '*', '*', 'italic');
  assert.equal(w5.from, 2);
  assert.equal(w5.to, 8);
  assert.equal(w5.insert, 'word');

  // Multi-span selections must NOT invert or corrupt interior markers (**, *, `, ***)
  const w6 = computeWrapSelectionEdit('**a** and **b**', 0, 15, '**', '**', 'bold');
  assert.equal(w6.insert, '****a** and **b****');

  const w7 = computeWrapSelectionEdit('*a* and *b*', 0, 11, '*', '*', 'italic');
  assert.equal(w7.insert, '**a* and *b**');

  const w8 = computeWrapSelectionEdit('`a` and `b`', 0, 11, '`', '`', 'code');
  assert.equal(w8.insert, '``a` and `b``');

  const w9 = computeWrapSelectionEdit('*word*', 0, 6, '*', '*', 'italic');
  assert.equal(w9.insert, 'word');

  const w10 = computeWrapSelectionEdit('`code`', 0, 6, '`', '`', 'code');
  assert.equal(w10.insert, 'code');

  const w11 = computeWrapSelectionEdit('***word***', 0, 10, '*', '*', 'italic');
  assert.equal(w11.insert, '**word**');

  const w12 = computeWrapSelectionEdit('***a*** and ***b***', 0, 19, '*', '*', 'italic');
  assert.equal(w12.insert, '****a*** and ***b****');
});

test('s2 LP-17: reference link and image definitions resolve in block and inline scanners', () => {
  const doc = [
    'Read [Folio Docs][docs], [Collapsed][], or [docs] and inline ![Icon][ico].',
    '',
    '![Standalone Banner][banner]',
    '',
    '[docs]: https://folio.dev "Folio Site"',
    '[collapsed]: https://example.com/collapsed',
    '[ico]: ./assets/icon.png',
    '[banner]: <./assets/my banner.png> "Hero"',
  ].join('\n');

  const scan = scanLivePreviewDocument(doc);
  assert.equal(scan.linkDefs.size, 4);
  assert.equal(scan.linkDefs.get('docs').url, 'https://folio.dev');
  assert.equal(scan.linkDefs.get('banner').url, './assets/my banner.png');
  assert.equal(scan.linkDefLines.has(4), true);

  // Standalone reference image promoted to image block
  const imgBlock = scan.blocks.find((b) => b.kind === 'image');
  assert.ok(imgBlock, 'Standalone ![Standalone Banner][banner] must become an image block');
  assert.equal(imgBlock.meta.src, './assets/my banner.png');
  assert.equal(imgBlock.meta.title, 'Hero');

  // Inline reference links and images resolve cleanly
  const line0 = scanInlineLine(doc.split('\n')[0], 0, scan.linkDefs);
  assert.deepEqual(
    line0.tokens.map((t) => ({ kind: t.kind, url: t.url })),
    [
      { kind: 'link', url: 'https://folio.dev' },
      { kind: 'link', url: 'https://example.com/collapsed' },
      { kind: 'link', url: 'https://folio.dev' },
      { kind: 'image', url: './assets/icon.png' },
    ]
  );

  // Definition line itself does not emit false shortcut link when marked isLinkDefLine
  const defLine = scanInlineLine('[docs]: https://folio.dev', 0, scan.linkDefs, {
    isLinkDefLine: true,
  });
  assert.deepEqual(defLine.tokens, []);

  // Footnote definitions (`[^1]: ...`, `[^fn1]: Done.`) must NOT be hijacked as reference links
  const footnoteDoc = [
    'See note[^1] and second[^fn1].',
    '',
    '[^1]: https://example.com',
    '[^fn1]: Done.',
  ].join('\n');
  const fnScan = scanLivePreviewDocument(footnoteDoc);
  assert.equal(fnScan.linkDefs.size, 0, 'Footnote definitions must not enter linkDefs');
  assert.equal(fnScan.linkDefLines.size, 0, 'Footnote definitions must not enter linkDefLines');
  assert.deepEqual(
    scanInlineLine('See note[^1] and second[^fn1].', 0, fnScan.linkDefs).tokens,
    [],
    'Footnote references must not be converted into reference links'
  );
});
