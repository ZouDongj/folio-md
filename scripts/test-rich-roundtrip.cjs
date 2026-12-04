const assert = require('node:assert/strict');

module.exports = async function testRichRoundtrip(evalJS, sleep) {
  const source = [
    '# Original title',
    '',
    'Read this[^note] and *the next section*.',
    '',
    '[^note]: Footnote text',
    '',
    '    Second paragraph.',
    '',
    String.raw`Inline \(a+b\) and $x_1$. Literal \*draft\*.`,
    '',
    '$$',
    String.raw`\begin{aligned}`,
    String.raw`x &= 1 \\ `.trimEnd(),
    '',
    '',
    'y &= 2',
    String.raw`\end{aligned}`,
    '$$',
    '',
    'Before ![icon](icon.png) after.',
    '',
    '<!-- editorial note -->',
    '',
    'Press <kbd>Ctrl</kbd>.',
    '',
    '> [!NOTE]',
    '> First line',
    '',
    '4) [x] Numbered and done',
    '5) Ordinary numbered item',
    '6) [ ] Numbered and pending',
    '',
    '- Plain bullet',
    '- [x] Done',
    '- [ ] Pending',
    '',
    '<div class="sample">Example</div>',
    '',
  ].join('\n');

  const waitFor = async (expression) => {
    for (let i = 0; i < 60; i++) {
      if (await evalJS(expression)) return;
      await sleep(50);
    }
    assert.fail('Editor did not reach expected state: ' + expression);
  };

  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`);
  await evalJS(`document.querySelector('[data-view-mode="split"]').click()`);
  await waitFor(`Boolean(document.querySelector('.editor-textarea'))`);
  await evalJS(`(() => {
    const el = document.querySelector('.editor-textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(source)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evalJS(`document.querySelector('[data-view-mode="edit"]').click()`);
  await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]')?.click()`);
  await waitFor(`document.querySelector('.rich-editor-prosemirror h1')?.textContent === 'Original title'`);
  assert.equal(await evalJS(`document.querySelector('.rich-editor-prosemirror img').parentElement.textContent`), 'Before  after.');
  assert.deepEqual(await evalJS(`Array.from(document.querySelectorAll('.rich-editor-prosemirror li input'), input => input.checked)`), [true, false, true, false]);
  await evalJS(`(() => {
    const heading = document.querySelector('.rich-editor-prosemirror h1');
    heading.textContent = 'Edited title';
    heading.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evalJS(`document.querySelector('[data-editor-mode="source"]').click()`);
  await waitFor(`Boolean(document.querySelector('.editor-textarea'))`);
  const headingEdit = source.replace('# Original title', '# Edited title');
  assert.equal(await evalJS(`document.querySelector('.editor-textarea').value`), headingEdit);

  await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]').click()`);
  await waitFor(`Boolean(document.querySelector('.rich-editor-prosemirror [data-markdown-source="block"]'))`);
  await evalJS(`(() => {
    const math = [...document.querySelectorAll('.rich-editor-prosemirror pre')].find(el => el.textContent.startsWith('$$'));
    math.textContent = math.textContent.replace('y &= 2', 'y &= 3');
    math.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evalJS(`(() => {
    const checks = document.querySelectorAll('.rich-editor-prosemirror li input');
    checks[0].click();
    checks[3].click();
  })()`);
  await evalJS(`document.querySelector('[data-editor-mode="source"]').click()`);
  await waitFor(`Boolean(document.querySelector('.editor-textarea'))`);
  const finalSource = headingEdit
    .replace('y &= 2', 'y &= 3')
    .replace('4) [x] Numbered and done', '4) [ ] Numbered and done')
    .replace('- [ ] Pending', '- [x] Pending');
  assert.equal(await evalJS(`document.querySelector('.editor-textarea').value`), finalSource);
  console.log('PASS Visual editing preserves footnotes, formulas, escaped text, HTML and inline images');
};
