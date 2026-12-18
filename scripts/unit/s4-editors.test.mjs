import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.join(__dirname, '..', '..');
const LIB_DIR = path.join(REPO_DIR, 'src', 'lib');
const req = createRequire(import.meta.url);

// Helper that loads TS modules that also import npm packages (e.g. turndown, markdown-it, @tiptap/pm)
const npmTsUrlCache = new Map();
function toNpmAwareModuleUrl(absPath) {
  const resolved = path.resolve(absPath);
  if (npmTsUrlCache.has(resolved)) return npmTsUrlCache.get(resolved);
  let js = stripTypeScriptTypes(fs.readFileSync(resolved, 'utf8'), {
    mode: 'transform',
    sourceUrl: resolved,
  });
  js = js.replace(
    /(\b(?:import|export)\b[^'"]*?\bfrom\s*)(['"])([^'"]+)\2/g,
    (full, prefix, quote, spec) => {
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(resolved), spec);
        for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && candidate.endsWith('.ts')) {
            return `${prefix}${quote}${toNpmAwareModuleUrl(candidate)}${quote}`;
          }
        }
        return full;
      }
      try {
        const pkgPath = req.resolve(spec, { paths: [path.dirname(resolved), REPO_DIR] });
        return `${prefix}${quote}${pathToFileURL(pkgPath).href}${quote}`;
      } catch {
        return full;
      }
    }
  );
  const url = `data:text/javascript;base64,${Buffer.from(js, 'utf8').toString('base64')}`;
  npmTsUrlCache.set(resolved, url);
  return url;
}

const { escapeMarkdownImageAlt, formatMarkdownImage } = await loadTsModule(
  path.join(LIB_DIR, 'editorImages.ts')
);
const { editorHtmlToMarkdown, joinYamlFrontmatter, splitYamlFrontmatter } = await import(
  toNpmAwareModuleUrl(path.join(LIB_DIR, 'wysiwygMarkdown.ts'))
);
const { convertTextblocksToCodeBlockInTr, selectionTouchesSourceBlock } = await import(
  toNpmAwareModuleUrl(path.join(LIB_DIR, 'richEditorCommands.ts'))
);
const MarkdownIt = req('markdown-it');
const { Schema } = req('@tiptap/pm/model');
const { EditorState, TextSelection } = req('@tiptap/pm/state');

test('s4 ED-02: image alt escaping escapes backslash, [, and ] in exact order across editorImages & wysiwygMarkdown', () => {
  assert.equal(escapeMarkdownImageAlt('photo [1]'), 'photo \\[1\\]');
  assert.equal(escapeMarkdownImageAlt('foo\\'), 'foo\\\\');
  assert.equal(escapeMarkdownImageAlt('a\\[b]\\'), 'a\\\\\\[b\\]\\\\');

  const md = new MarkdownIt({ html: true });

  // formatMarkdownImage must produce valid parseable <img> with exact restored alt text
  const bracketSnippet = formatMarkdownImage('./assets/photo [1].png', 'photo [1]');
  assert.equal(bracketSnippet, '![photo \\[1\\]](<./assets/photo [1].png>)');
  const renderedBracket = md.render(bracketSnippet);
  assert.ok(
    renderedBracket.includes('<img ') && renderedBracket.includes('alt="photo [1]"'),
    `Expected valid <img> for bracketed alt, got: ${renderedBracket}`
  );

  const slashSnippet = formatMarkdownImage('./a.png', 'foo\\');
  assert.equal(slashSnippet, '![foo\\\\](./a.png)');
  const renderedSlash = md.render(slashSnippet);
  assert.ok(
    renderedSlash.includes('<img ') && renderedSlash.includes('alt="foo\\"'),
    `Expected valid <img> for trailing backslash alt, got: ${renderedSlash}`
  );

  // wysiwygMarkdown.ts serializer must match the exact same escaping
  assert.equal(
    editorHtmlToMarkdown('<p><img alt="photo [1]" data-orig-src="./a.png" src="folio-file://local?path=x"></p>'),
    '![photo \\[1\\]](./a.png)\n'
  );
  assert.equal(
    editorHtmlToMarkdown('<p><img alt="foo\\" data-orig-src="./a.png" src="folio-file://local?path=x"></p>'),
    '![foo\\\\](./a.png)\n'
  );
});

test('s4 ED-01: wysiwygMarkdown serializes links and emphasis wrapping inline code cleanly', () => {
  assert.equal(
    editorHtmlToMarkdown('<p><a href="https://react.dev"><code>useState</code></a></p>'),
    '[`useState`](https://react.dev)\n'
  );
  assert.equal(
    editorHtmlToMarkdown(
      '<p><strong><code>bold</code></strong> <em><code>ital</code></em> <s><code>strike</code></s></p>'
    ),
    '**`bold`** *`ital`* ~~`strike`~~\n'
  );
});

test('s4 ED-03: wysiwygMarkdown gfmTable only serializes direct child rows and ignores nested tables', () => {
  const nestedTableHtml = [
    '<table>',
    '  <thead><tr><th>H1</th><th>H2</th></tr></thead>',
    '  <tbody>',
    '    <tr>',
    '      <td><p>OuterCell</p><table><tbody><tr><td>Inner1</td></tr><tr><td>Inner2</td></tr></tbody></table></td>',
    '      <td><p>RightCell</p></td>',
    '    </tr>',
    '  </tbody>',
    '</table>',
  ].join('');

  const md = editorHtmlToMarkdown(nestedTableHtml);
  const lines = md.trim().split('\n');
  assert.equal(
    lines.length,
    3,
    `Expected exactly 3 table lines (header + sep + 1 body row), got ${lines.length}:\n${md}`
  );
  assert.equal(lines[0], '| H1 | H2 |');
  assert.equal(lines[1], '| --- | --- |');
  assert.ok(lines[2].startsWith('| OuterCell') && lines[2].endsWith('| RightCell |'));

  // Standard aligned table still serializes cleanly
  const alignedHtml =
    '<table><tbody><tr><th style="text-align: left"><p>L</p></th><th style="text-align: center"><p>C</p></th><th style="text-align: right"><p>R</p></th></tr><tr><td><p>1</p></td><td><p>2</p></td><td><p>3</p></td></tr></tbody></table>';
  assert.equal(
    editorHtmlToMarkdown(alignedHtml),
    '| L | C | R |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |\n'
  );
});

test('s4 ED-05: joinYamlFrontmatter never glues body text onto closing --- when frontmatter lacks trailing LF', () => {
  const raw = '---\ntitle: Frontmatter Only\n---';
  const { frontmatter, body } = splitYamlFrontmatter(raw);
  assert.equal(frontmatter, raw);
  assert.equal(body, '');

  // Joining non-empty body must insert blank-line separator
  assert.equal(
    joinYamlFrontmatter(frontmatter, 'Hello\n'),
    '---\ntitle: Frontmatter Only\n---\n\nHello\n'
  );
  // Empty body keeps frontmatter-only bytes untouched
  assert.equal(joinYamlFrontmatter(frontmatter, ''), raw);
  // Existing trailing newline(s) remain untouched
  assert.equal(
    joinYamlFrontmatter('---\ntitle: A\n---\n\n', '# Title\n'),
    '---\ntitle: A\n---\n\n# Title\n'
  );
  assert.equal(
    joinYamlFrontmatter('---\ntitle: A\n---\n', '# Title\n'),
    '---\ntitle: A\n---\n# Title\n'
  );
  assert.equal(joinYamlFrontmatter('', 'Body\n'), 'Body\n');
});

test('s4 ED-12: tight nested bullet, ordered, task, and mixed lists stay tight without extraneous blank lines', () => {
  const nestedBullet =
    '<ul><li><p>Outer 1</p><ul><li><p>Inner A</p></li><li><p>Inner B</p></li></ul></li><li><p>Outer 2</p></li></ul>';
  assert.equal(
    editorHtmlToMarkdown(nestedBullet),
    '- Outer 1\n  - Inner A\n  - Inner B\n- Outer 2\n'
  );

  const nestedOrdered =
    '<ol data-delimiter="."><li><p>Step 1</p><ol data-delimiter="."><li><p>Sub 1</p></li><li><p>Sub 2</p></li></ol></li><li><p>Step 2</p></li></ol>';
  assert.equal(
    editorHtmlToMarkdown(nestedOrdered),
    '1. Step 1\n   1. Sub 1\n   2. Sub 2\n2. Step 2\n'
  );

  const nestedTasks =
    '<ul data-type="taskList">' +
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>Parent task</p>' +
    '<ul data-type="taskList">' +
    '<li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked="checked"><span></span></label><div><p>Child 1</p></div></li>' +
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>Child 2</p></div></li>' +
    '</ul></div></li>' +
    '<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>Second parent</p></div></li>' +
    '</ul>';
  assert.equal(
    editorHtmlToMarkdown(nestedTasks),
    '- [ ] Parent task\n  - [x] Child 1\n  - [ ] Child 2\n- [ ] Second parent\n'
  );

  const taskWithBullet =
    '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>Parent</p><ul><li><p>Sub bullet</p></li></ul></div></li></ul>';
  assert.equal(editorHtmlToMarkdown(taskWithBullet), '- [ ] Parent\n  - Sub bullet\n');

  const bulletWithTask =
    '<ul><li><p>Outer</p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked="checked"><span></span></label><div><p>Subtask</p></div></li></ul></li></ul>';
  assert.equal(editorHtmlToMarkdown(bulletWithTask), '- Outer\n  - [x] Subtask\n');

  // Genuinely loose multi-paragraph list item keeps blank line between paragraphs
  const multiPara = '<ul><li><p>Para 1</p><p>Para 2</p></li><li><p>Next</p></li></ul>';
  assert.equal(editorHtmlToMarkdown(multiPara), '- Para 1\n  \n  Para 2\n- Next\n');
});

test('s4 ED-13: decoded relative Chinese/spaced image paths serialize cleanly without percent-encoding', () => {
  assert.equal(
    editorHtmlToMarkdown(
      '<p><img alt="截图" data-orig-src="./assets/测试/截图 1.png" src="folio-file://local?path=C%3A%2Fdocs%2Fassets"></p>'
    ),
    '![截图](<./assets/测试/截图 1.png>)\n'
  );
  assert.equal(
    editorHtmlToMarkdown(
      '<p><img alt="中文图" data-orig-src="./assets/测试/图.png" src="folio-file://local?path=C%3A%2Fdocs%2Fassets"></p>'
    ),
    '![中文图](./assets/测试/图.png)\n'
  );
});

test('s4 ED-04: convertTextblocksToCodeBlockInTr flattens markdownSourceInline/hardBreak, honors dryRun, and guards markdownSourceBlock', () => {
  const schema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      paragraph: { group: 'block', content: 'inline*' },
      codeBlock: { group: 'block', content: 'text*', marks: '', code: true, attrs: { language: { default: null } } },
      markdownSourceBlock: { group: 'block', content: 'text*', marks: '', code: true },
      markdownSourceInline: { group: 'inline', inline: true, content: 'text*', marks: '', code: true },
      hardBreak: { group: 'inline', inline: true, selectable: false },
      text: { group: 'inline' },
    },
  });

  const inlineMath = schema.nodes.markdownSourceInline.create(null, schema.text('$E=mc^2$'));
  const calloutTag = schema.nodes.markdownSourceInline.create(null, schema.text('[!NOTE]'));
  const footnoteRef = schema.nodes.markdownSourceInline.create(null, schema.text('[^1]'));
  const kbdTag = schema.nodes.markdownSourceInline.create(null, schema.text('<kbd>Ctrl</kbd>'));
  const escapedStar = schema.nodes.markdownSourceInline.create(null, schema.text('\\*'));

  const para = schema.nodes.paragraph.create(null, [
    calloutTag,
    schema.nodes.hardBreak.create(),
    schema.text('Formula '),
    inlineMath,
    schema.text(' ref'),
    footnoteRef,
    schema.text(' '),
    kbdTag,
    schema.text(' '),
    escapedStar,
  ]);
  const mathBlock = schema.nodes.markdownSourceBlock.create(null, schema.text('$$\nx = 1\n$$'));
  const doc = schema.nodes.doc.create(null, [para, mathBlock]);

  // Place caret inside `$E=mc^2$` right after `=`
  // Positions: para(0) -> calloutTag(1..10) -> hardBreak(10..11) -> "Formula "(11..19) -> inlineMath(19..29, text at 20..28)
  const caretInsideMath = 23; // 20 + "$E=".length
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, caretInsideMath),
  });

  // Dry-run must report convertibility without mutating tr
  const dryTr = state.tr;
  assert.equal(selectionTouchesSourceBlock(dryTr), false);
  assert.equal(convertTextblocksToCodeBlockInTr(dryTr, null, true), true);
  assert.equal(dryTr.steps.length, 0, 'dryRun must not append any steps to tr');
  assert.equal(dryTr.docChanged, false, 'dryRun must not mutate tr.doc');

  const tr = state.tr;
  const ok = convertTextblocksToCodeBlockInTr(tr);
  assert.equal(ok, true, 'convertTextblocksToCodeBlockInTr must succeed');
  assert.equal(tr.doc.childCount, 2);
  assert.equal(tr.doc.firstChild.type.name, 'codeBlock');
  const expectedText = '[!NOTE]\nFormula $E=mc^2$ ref[^1] <kbd>Ctrl</kbd> \\*';
  assert.equal(tr.doc.firstChild.textContent, expectedText);

  // Verify caret mapped accurately right after `$E=` inside the new codeBlock
  const expectedFlatOffset = '[!NOTE]\nFormula $E='.length;
  assert.equal(tr.selection.from, 1 + expectedFlatOffset);
  assert.equal(tr.selection.to, 1 + expectedFlatOffset);

  // Selection inside markdownSourceBlock must be detected and left untouched
  const mathBlockStart = para.nodeSize;
  const mathState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, mathBlockStart + 3),
  });
  const mathTr = mathState.tr;
  assert.equal(selectionTouchesSourceBlock(mathTr), true);
  assert.equal(convertTextblocksToCodeBlockInTr(mathTr), false);
  assert.equal(mathTr.steps.length, 0);
});
