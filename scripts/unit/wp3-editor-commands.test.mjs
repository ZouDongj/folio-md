import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsModule } from './_loadTs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.join(__dirname, '..', '..', 'src', 'lib');

const {
  SHORTCUT_ACTIONS,
  isEditorShortcutAction,
  resolveShortcutBindings,
  sanitizeShortcutOverrides,
  findShortcutConflict,
  matchShortcutEvent,
} = await loadTsModule(path.join(LIB_DIR, 'shortcuts.ts'));

const { applySourceInsertCommand } = await loadTsModule(path.join(LIB_DIR, 'editorCommands.ts'));

const LABELS = {
  codePlaceholder: '// code',
  calloutPlaceholder: 'Write note here',
  tableCol1: 'Column 1',
  tableCol2: 'Column 2',
  tableCol3: 'Column 3',
  tableCell: 'Cell',
};

test('wp3 shortcuts: editor actions integrate with scope filtering and cross-category rebinding', () => {
  const editorActions = SHORTCUT_ACTIONS.filter((a) => a.category === 'editor');
  assert.equal(editorActions.length, 8, 'Expected 8 quick-insert editor actions');
  for (const action of editorActions) {
    assert.equal(isEditorShortcutAction(action.id), true);
  }
  assert.equal(isEditorShortcutAction('view.toggleSplit'), false);

  const defaults = resolveShortcutBindings();
  // Global scope ignores editor actions; editor scope matches only editor actions
  const calloutEvent = { key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true };
  assert.equal(matchShortcutEvent(calloutEvent, defaults, false, true, 'global'), null);
  assert.equal(matchShortcutEvent(calloutEvent, defaults, false, true, 'editor'), 'editor.insertCallout');
  assert.equal(matchShortcutEvent(calloutEvent, defaults, false, true, 'all'), 'editor.insertCallout');

  // Shifted digit 9 on US QWERTY emits '(' with code 'Digit9' -> matches editor.insertTaskList
  const taskEvent = { key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true };
  assert.equal(matchShortcutEvent(taskEvent, defaults, false, true, 'editor'), 'editor.insertTaskList');
  assert.equal(matchShortcutEvent(taskEvent, defaults, false, true, 'global'), null);

  // Global actions never match editor scope (including secondary aliases like Mod+Shift+P)
  assert.equal(
    matchShortcutEvent({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }, defaults, false, true, 'editor'),
    null
  );

  // Cross-category conflict guard & swap
  assert.equal(findShortcutConflict('editor.insertCallout', 'Mod+S', defaults), 'file.save');
  const swapped = sanitizeShortcutOverrides({
    'view.toggleSplit': 'Mod+Shift+A',
    'editor.insertCallout': 'Mod+Shift+E',
  });
  assert.deepEqual(swapped, {
    'view.toggleSplit': 'Mod+Shift+A',
    'editor.insertCallout': 'Mod+Shift+E',
  });

  // Cross-scope edge cases:
  // (a) Editor action rebound to global secondary aliases Mod+Shift+P and Mod+Shift+=
  const aliasRebound = resolveShortcutBindings({
    'editor.insertCallout': 'Mod+Shift+P',
    'editor.insertCodeBlock': 'Mod+Shift+=',
  });
  assert.equal(
    matchShortcutEvent({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }, aliasRebound, false, true, 'global'),
    null
  );
  assert.equal(
    matchShortcutEvent({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }, aliasRebound, false, true, 'editor'),
    'editor.insertCallout'
  );
  assert.equal(
    matchShortcutEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }, aliasRebound, false, true, 'global'),
    null
  );
  assert.equal(
    matchShortcutEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }, aliasRebound, false, true, 'editor'),
    'editor.insertCodeBlock'
  );

  // (b) Global action rebound to an old editor default (Mod+Shift+9)
  const globalTakesEditorDefault = resolveShortcutBindings({
    'editor.insertTaskList': 'Alt+T',
    'view.toggleSplit': 'Mod+Shift+9',
  });
  assert.equal(
    matchShortcutEvent(taskEvent, globalTakesEditorDefault, false, true, 'global'),
    'view.toggleSplit'
  );
  assert.equal(matchShortcutEvent(taskEvent, globalTakesEditorDefault, false, true, 'editor'), null);

  // (c) Editor action rebound to Mod+K (after rebinding Command Palette) must still work inside editable targets
  const modKToEditor = resolveShortcutBindings({
    'nav.commandPalette': 'Alt+P',
    'editor.insertCallout': 'Mod+K',
  });
  assert.equal(
    matchShortcutEvent({ key: 'k', code: 'KeyK', ctrlKey: true }, modKToEditor, false, true, 'global'),
    null
  );
  assert.equal(
    matchShortcutEvent({ key: 'k', code: 'KeyK', ctrlKey: true }, modKToEditor, false, true, 'editor'),
    'editor.insertCallout'
  );
});

test('wp3 editorCommands: task list, bullet list, ordered list, blockquote & mid-prefix toggle-off selection', () => {
  // Task list on empty doc, multi-line selection, toggle-off, and offset-0 leading newline
  const emptyTask = applySourceInsertCommand('', 0, 0, 'editor.insertTaskList', LABELS);
  assert.equal(emptyTask.text, '- [ ] ');
  assert.equal(emptyTask.selectionStart, 6);
  assert.equal(emptyTask.selectionEnd, 6);

  const multiTask = applySourceInsertCommand('Alpha\nBeta', 0, 10, 'editor.insertTaskList', LABELS);
  assert.equal(multiTask.text, '- [ ] Alpha\n- [ ] Beta');
  const untoggleTask = applySourceInsertCommand(
    '- [ ] Alpha\n- [x] Beta',
    0,
    22,
    'editor.insertTaskList',
    LABELS
  );
  assert.equal(untoggleTask.text, 'Alpha\nBeta');
  assert.equal(untoggleTask.selectionStart, 0);
  assert.equal(untoggleTask.selectionEnd, 10);

  // Multi-line mid-prefix toggle-off must never pull selectionEnd back across the newline
  const midPrefix1 = applySourceInsertCommand('- [ ] Alpha\n- [ ] Beta', 0, 14, 'editor.insertTaskList', LABELS);
  assert.equal(midPrefix1.text, 'Alpha\nBeta');
  assert.deepEqual([midPrefix1.selectionStart, midPrefix1.selectionEnd], [0, 6]);

  const midPrefix2 = applySourceInsertCommand('- [ ] A\n- [ ] B', 6, 11, 'editor.insertTaskList', LABELS);
  assert.equal(midPrefix2.text, 'A\nB');
  assert.deepEqual([midPrefix2.selectionStart, midPrefix2.selectionEnd], [0, 2]);

  const midPrefixOrd = applySourceInsertCommand('10. First\n11. Second', 0, 12, 'editor.insertOrderedList', LABELS);
  assert.equal(midPrefixOrd.text, 'First\nSecond');
  assert.deepEqual([midPrefixOrd.selectionStart, midPrefixOrd.selectionEnd], [0, 6]);

  const midPrefixQuote = applySourceInsertCommand('> Alpha\n> Beta', 2, 9, 'editor.insertBlockquote', LABELS);
  assert.equal(midPrefixQuote.text, 'Alpha\nBeta');
  assert.deepEqual([midPrefixQuote.selectionStart, midPrefixQuote.selectionEnd], [0, 6]);

  const leadingNewlineTask = applySourceInsertCommand('\nline2', 0, 0, 'editor.insertTaskList', LABELS);
  assert.equal(leadingNewlineTask.text, '- [ ] \nline2');
  assert.equal(leadingNewlineTask.selectionStart, 6);

  // Bullet list does not treat task checkbox lines as plain bullets when toggling
  const taskNotBullet = applySourceInsertCommand('- [ ] Task item', 0, 15, 'editor.insertBulletList', LABELS);
  assert.equal(taskNotBullet.text, '- - [ ] Task item');

  const bullet = applySourceInsertCommand('Item 1\nItem 2', 0, 13, 'editor.insertBulletList', LABELS);
  assert.equal(bullet.text, '- Item 1\n- Item 2');
  const unbullet = applySourceInsertCommand(bullet.text, 0, bullet.text.length, 'editor.insertBulletList', LABELS);
  assert.equal(unbullet.text, 'Item 1\nItem 2');

  // Ordered list numbers lines sequentially and toggles off cleanly
  const ordered = applySourceInsertCommand('First\nSecond\nThird', 0, 18, 'editor.insertOrderedList', LABELS);
  assert.equal(ordered.text, '1. First\n2. Second\n3. Third');
  const unordered = applySourceInsertCommand(
    ordered.text,
    0,
    ordered.text.length,
    'editor.insertOrderedList',
    LABELS
  );
  assert.equal(unordered.text, 'First\nSecond\nThird');

  // Blockquote
  const quoted = applySourceInsertCommand('Quote line', 0, 10, 'editor.insertBlockquote', LABELS);
  assert.equal(quoted.text, '> Quote line');
  const unquoted = applySourceInsertCommand(quoted.text, 0, quoted.text.length, 'editor.insertBlockquote', LABELS);
  assert.equal(unquoted.text, 'Quote line');
});

test('wp3 editorCommands: code block, callout, table, and divider handle spacing, trailing newline, CRLF, and nested fences', () => {
  // Code block on empty doc selects placeholder
  const emptyCode = applySourceInsertCommand('', 0, 0, 'editor.insertCodeBlock', LABELS);
  assert.equal(emptyCode.text, '```\n// code\n```\n');
  assert.equal(emptyCode.text.slice(emptyCode.selectionStart, emptyCode.selectionEnd), '// code');

  // Trailing newline in selection stays outside the fenced code block / callout
  const trailingCode = applySourceInsertCommand('const a = 1;\nnext', 0, 13, 'editor.insertCodeBlock', LABELS);
  assert.equal(trailingCode.text, '```\nconst a = 1;\n```\n\nnext');

  const trailingCallout = applySourceInsertCommand('Line 1\nnext', 0, 7, 'editor.insertCallout', LABELS);
  assert.equal(trailingCallout.text, '> [!NOTE]\n> Line 1\n\nnext');

  // CRLF direct input normalizes cleanly without mixed line endings
  const crlfCallout = applySourceInsertCommand('Line A\r\nLine B', 0, 14, 'editor.insertCallout', LABELS);
  assert.equal(crlfCallout.text, '> [!NOTE]\n> Line A\n> Line B\n');

  // Code block wrapping text that contains triple backticks widens fence to 4 backticks
  const nestedSrc = 'before ```js\nconst x = 1;\n```';
  const nestedCode = applySourceInsertCommand(nestedSrc, 7, nestedSrc.length, 'editor.insertCodeBlock', LABELS);
  assert.ok(nestedCode.text.includes('````\n```js\nconst x = 1;\n```\n````'));

  // Callout on empty doc & wrapping multi-line selection
  const emptyCallout = applySourceInsertCommand('', 0, 0, 'editor.insertCallout', LABELS);
  assert.equal(emptyCallout.text, '> [!NOTE]\n> Write note here\n');
  assert.equal(
    emptyCallout.text.slice(emptyCallout.selectionStart, emptyCallout.selectionEnd),
    'Write note here'
  );

  const multiCallout = applySourceInsertCommand('Line A\nLine B', 0, 13, 'editor.insertCallout', LABELS);
  assert.equal(multiCallout.text, '> [!NOTE]\n> Line A\n> Line B\n');

  // Table selects first data cell
  const table = applySourceInsertCommand('Intro', 5, 5, 'editor.insertTable', LABELS);
  assert.ok(table.text.startsWith('Intro\n\n| Column 1 | Column 2 | Column 3 |\n| :--- | :--- | :--- |\n| Cell | Cell | Cell |\n'));
  assert.equal(table.text.slice(table.selectionStart, table.selectionEnd), 'Cell');

  // Divider inserts clean horizontal rule and places cursor after it
  const divider = applySourceInsertCommand('Top', 3, 3, 'editor.insertDivider', LABELS);
  assert.equal(divider.text, 'Top\n\n---\n');
  assert.equal(divider.selectionStart, divider.text.length);
  assert.equal(divider.selectionEnd, divider.text.length);
});
