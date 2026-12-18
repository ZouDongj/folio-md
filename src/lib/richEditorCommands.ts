import type { Editor, JSONContent } from '@tiptap/core';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode, NodeType, ResolvedPos } from '@tiptap/pm/model';
import type { EditorInsertLabels } from './editorCommands';
import { formatMarkdownImage } from './editorImages';
import type { EditorShortcutActionId } from './shortcuts';

const CALLOUT_ESCAPE_BLOCK_TYPES = new Set<string>([
  'table',
  'blockquote',
  'codeBlock',
  'markdownSourceBlock',
]);

const BLOCK_INSERT_ESCAPE_TYPES = new Set<string>([
  'table',
  'codeBlock',
  'markdownSourceBlock',
]);

const SOURCE_BLOCK_TYPES = new Set<string>(['markdownSourceBlock']);

const LIST_ITEM_TYPES = new Set<string>(['listItem', 'taskItem']);

/**
 * Scans outward-to-inward for the outermost ancestor whose node type is in `nodeNames`.
 */
function findAncestorDepth($pos: ResolvedPos, nodeNames: ReadonlySet<string>): number | null {
  for (let depth = 1; depth <= $pos.depth; depth++) {
    if (nodeNames.has($pos.node(depth).type.name)) {
      return depth;
    }
  }
  return null;
}

/**
 * Finds the innermost ancestor whose node type is in `nodeNames`.
 */
function findInnermostAncestorDepth(
  $pos: ResolvedPos,
  nodeNames: ReadonlySet<string>
): number | null {
  for (let depth = $pos.depth; depth >= 1; depth--) {
    if (nodeNames.has($pos.node(depth).type.name)) {
      return depth;
    }
  }
  return null;
}

/**
 * Finds the outermost incompatible container depth (e.g. table, blockquote, codeBlock,
 * markdownSourceBlock, or enclosing block of an inline markdownSourceInline node) so block
 * insertions never nest tables, split code/math blocks, or split inline source tokens.
 */
function findContainerEscapeDepth(
  $pos: ResolvedPos,
  blockTypes: ReadonlySet<string>,
  escapeInlineSource = true
): number | null {
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const name = $pos.node(depth).type.name;
    if (blockTypes.has(name)) {
      return depth;
    }
    if (escapeInlineSource && name === 'markdownSourceInline') {
      return Math.max(1, depth - 1);
    }
  }
  return null;
}

function resolveContainerEscapePos(
  $from: ResolvedPos,
  $to: ResolvedPos,
  blockTypes: ReadonlySet<string>,
  escapeInlineSource = true
): number | null {
  const toDepth = findContainerEscapeDepth($to, blockTypes, escapeInlineSource);
  if (toDepth !== null) {
    return $to.after(toDepth);
  }
  const fromDepth = findContainerEscapeDepth($from, blockTypes, escapeInlineSource);
  if (fromDepth !== null) {
    const afterFrom = $from.after(fromDepth);
    const afterTo = $to.depth >= 1 ? $to.after(1) : $to.pos;
    return Math.max(afterFrom, afterTo);
  }
  return null;
}

/**
 * Walks outward from `pos` until the parent container can legally accept `nodeType`.
 */
function resolveSafeInsertPos(
  doc: ProseMirrorNode,
  pos: number,
  nodeType: NodeType
): number | null {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const parent = $pos.node(depth);
    const insertPos = depth === $pos.depth ? clamped : $pos.after(depth + 1);
    const $at = doc.resolve(insertPos);
    const index = $at.index(depth);
    if (parent.canReplaceWith(index, index, nodeType)) {
      return insertPos;
    }
  }
  return null;
}

/**
 * Returns the escape insertion position after the last `markdownSourceBlock` touched by
 * the selection, or `null` when the selection does not overlap any `markdownSourceBlock`.
 */
function resolveSourceBlockEscapePos(tr: Transaction): number | null {
  const { $from, $to, from, to } = tr.selection;
  const directEscape = resolveContainerEscapePos($from, $to, SOURCE_BLOCK_TYPES, false);
  if (directEscape !== null) {
    return directEscape;
  }
  let lastEnd: number | null = null;
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'markdownSourceBlock') {
      const end = pos + node.nodeSize;
      if (lastEnd === null || end > lastEnd) {
        lastEnd = end;
      }
      return false;
    }
    return true;
  });
  return lastEnd;
}

/**
 * Returns true when the selection starts, ends, or spans across any `markdownSourceBlock`
 * (e.g. display math `$$...$$`, raw HTML block, or footnote definition).
 */
export function selectionTouchesSourceBlock(tr: Transaction): boolean {
  return resolveSourceBlockEscapePos(tr) !== null;
}

/**
 * Lifts a selection whose anchor/head sits inside `markdownSourceInline` out into the
 * enclosing textblock so list and blockquote toggles operate on the enclosing block
 * instead of failing inside the inline node.
 */
function liftSelectionOutOfInlineSource(tr: Transaction): boolean {
  const { $from, $to, empty } = tr.selection;
  const inlineSet = new Set<string>(['markdownSourceInline']);
  const fromDepth = findInnermostAncestorDepth($from, inlineSet);
  const toDepth = findInnermostAncestorDepth($to, inlineSet);
  if (fromDepth === null && toDepth === null) {
    return false;
  }
  if (empty && fromDepth !== null) {
    const afterInline = $from.after(fromDepth);
    tr.setSelection(TextSelection.near(tr.doc.resolve(afterInline), 1));
    return true;
  }
  const nextFrom = fromDepth !== null ? $from.before(fromDepth) : $from.pos;
  const nextTo = toDepth !== null ? $to.after(toDepth) : $to.pos;
  tr.setSelection(TextSelection.create(tr.doc, nextFrom, Math.max(nextFrom, nextTo)));
  return true;
}

function findEnclosingTextblockDepth($pos: ResolvedPos): number | null {
  for (let depth = $pos.depth; depth >= 1; depth--) {
    if ($pos.node(depth).isTextblock) {
      return depth;
    }
  }
  return null;
}

/**
 * Flattens a textblock's inline children into plain text for `codeBlock` conversion,
 * preserving `markdownSourceInline` verbatim (math, callout tags, footnotes, inline HTML,
 * escapes) and converting `hardBreak` nodes into `\n` while mapping original offsets.
 */
function flattenTextblockWithOffsets(
  tb: ProseMirrorNode,
  tbPos: number,
  targetOffsets: number[]
): { text: string; mapped: number[] } {
  let text = '';
  const mapped = targetOffsets.map(() => -1);
  let childPos = tbPos + 1;
  const tbEnd = tbPos + tb.nodeSize - 1;

  const recordAt = (pos: number, flatIdx: number) => {
    for (let k = 0; k < targetOffsets.length; k++) {
      if (mapped[k] === -1 && targetOffsets[k] <= pos) {
        mapped[k] = flatIdx;
      }
    }
  };

  tb.forEach((child) => {
    recordAt(childPos, text.length);
    if (child.isText && child.text) {
      const startLen = text.length;
      text += child.text;
      for (let k = 0; k < targetOffsets.length; k++) {
        if (
          mapped[k] === -1 &&
          targetOffsets[k] >= childPos &&
          targetOffsets[k] <= childPos + child.nodeSize
        ) {
          mapped[k] =
            startLen + Math.max(0, Math.min(child.text.length, targetOffsets[k] - childPos));
        }
      }
    } else if (child.type.name === 'markdownSourceInline') {
      const inner = child.textContent;
      const startLen = text.length;
      text += inner;
      for (let k = 0; k < targetOffsets.length; k++) {
        if (
          mapped[k] === -1 &&
          targetOffsets[k] >= childPos &&
          targetOffsets[k] <= childPos + child.nodeSize
        ) {
          const rel = targetOffsets[k] - (childPos + 1);
          mapped[k] = startLen + Math.max(0, Math.min(inner.length, rel));
        }
      }
    } else if (child.type.name === 'hardBreak') {
      text += '\n';
    } else if (child.type.name === 'image') {
      const src = String(child.attrs.origSrc || child.attrs.src || '');
      const alt = String(child.attrs.alt || '');
      text += src ? formatMarkdownImage(src, alt) : alt;
    } else {
      text += child.textContent;
    }
    childPos += child.nodeSize;
  });

  recordAt(tbEnd, text.length);
  for (let k = 0; k < targetOffsets.length; k++) {
    if (mapped[k] === -1) {
      mapped[k] = text.length;
    }
  }
  return { text, mapped };
}

/**
 * Converts covered textblock(s) in `tr` into `codeBlock` nodes in a single transaction,
 * flattening `markdownSourceInline` and `hardBreak` children instead of dropping them.
 * When `dryRun` is true, validates convertibility without mutating `tr`.
 */
export function convertTextblocksToCodeBlockInTr(
  tr: Transaction,
  attrs?: Record<string, unknown> | null,
  dryRun = false
): boolean {
  const schema = tr.doc.type.schema;
  const codeBlockType = schema.nodes.codeBlock;
  if (!codeBlockType) return false;

  const origAnchor = tr.selection.anchor;
  const origHead = tr.selection.head;
  const { $from, $to } = tr.selection;
  const fromTbDepth = findEnclosingTextblockDepth($from);
  const toTbDepth = findEnclosingTextblockDepth($to);
  if (fromTbDepth === null || toTbDepth === null) return false;

  const rangeStart = $from.before(fromTbDepth);
  const rangeEnd = $to.after(toTbDepth);

  const targets: Array<{ pos: number; node: ProseMirrorNode }> = [];
  tr.doc.nodesBetween(rangeStart, rangeEnd, (node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.name === 'codeBlock' || node.type.name === 'markdownSourceBlock') {
      return false;
    }
    const $p = tr.doc.resolve(pos);
    const parent = $p.parent;
    const index = $p.index();
    if (parent.canReplaceWith(index, index + 1, codeBlockType)) {
      targets.push({ pos, node });
    }
    return false;
  });

  if (targets.length === 0) return false;
  if (dryRun) return true;

  let offsetDelta = 0;
  let mappedAnchor: number | null = null;
  let mappedHead: number | null = null;

  for (const target of targets) {
    const curPos = target.pos + offsetDelta;
    const curEnd = curPos + target.node.nodeSize;
    const { text, mapped } = flattenTextblockWithOffsets(target.node, target.pos, [
      origAnchor,
      origHead,
    ]);
    const codeNode = codeBlockType.create(
      attrs ?? null,
      text.length > 0 ? schema.text(text) : undefined
    );
    tr.replaceWith(curPos, curEnd, codeNode);

    if (origAnchor >= target.pos && origAnchor <= target.pos + target.node.nodeSize) {
      mappedAnchor = curPos + 1 + mapped[0];
    }
    if (origHead >= target.pos && origHead <= target.pos + target.node.nodeSize) {
      mappedHead = curPos + 1 + mapped[1];
    }
    offsetDelta += codeNode.nodeSize - target.node.nodeSize;
  }

  const maxPos = tr.doc.content.size;
  if (mappedAnchor !== null && mappedHead !== null) {
    const a = Math.max(0, Math.min(mappedAnchor, maxPos));
    const h = Math.max(0, Math.min(mappedHead, maxPos));
    tr.setSelection(TextSelection.create(tr.doc, a, h));
  } else {
    const fallback = Math.max(0, Math.min(targets[0].pos + 1, maxPos));
    tr.setSelection(TextSelection.near(tr.doc.resolve(fallback), 1));
  }
  return true;
}

function createTableNode(
  editor: Editor,
  rowsCount: number,
  colsCount: number,
  withHeaderRow: boolean
): ProseMirrorNode | null {
  const { table, tableRow, tableHeader, tableCell } = editor.state.schema.nodes;
  if (!table || !tableRow || !tableHeader || !tableCell) return null;
  const rows: ProseMirrorNode[] = [];
  for (let r = 0; r < rowsCount; r++) {
    const cells: ProseMirrorNode[] = [];
    const cellType = withHeaderRow && r === 0 ? tableHeader : tableCell;
    for (let c = 0; c < colsCount; c++) {
      const cell = cellType.createAndFill();
      if (cell) cells.push(cell);
    }
    rows.push(tableRow.createChecked(null, cells));
  }
  return table.createChecked(null, rows);
}

function insertEmptyListAfterSourceBlock(
  editor: Editor,
  listTypeName: 'bulletList' | 'orderedList' | 'taskList',
  itemTypeName: 'listItem' | 'taskItem',
  escapePos: number
): boolean {
  const schema = editor.state.schema;
  const listType = schema.nodes[listTypeName];
  const itemType = schema.nodes[itemTypeName];
  const paragraphType = schema.nodes.paragraph;
  if (!listType || !itemType || !paragraphType) return false;

  const itemAttrs = itemTypeName === 'taskItem' ? { checked: false } : null;
  const listNode = listType.create(null, itemType.create(itemAttrs, paragraphType.create()));

  return editor
    .chain()
    .focus()
    .command(({ tr, dispatch }) => {
      const safePos = resolveSafeInsertPos(tr.doc, escapePos, listType);
      if (safePos === null) return false;
      tr.insert(safePos, listNode);
      // Enter list (+1) -> item (+1) -> paragraph (+1)
      const cursorPos = Math.min(tr.doc.content.size, safePos + 3);
      tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos), 1));
      if (dispatch) dispatch(tr.scrollIntoView());
      return true;
    })
    .run();
}

function runListToggleCommand(
  editor: Editor,
  listTypeName: 'bulletList' | 'orderedList' | 'taskList',
  itemTypeName: 'listItem' | 'taskItem'
): boolean {
  // Never let TipTap's toggleList fall back to clearNodes() on a markdownSourceBlock ($$...$$)
  const sourceBlockEscape = resolveSourceBlockEscapePos(editor.state.tr);
  if (sourceBlockEscape !== null) {
    return insertEmptyListAfterSourceBlock(editor, listTypeName, itemTypeName, sourceBlockEscape);
  }

  const chain = editor
    .chain()
    .focus()
    .command(({ tr }) => {
      liftSelectionOutOfInlineSource(tr);
      return true;
    });

  if (listTypeName === 'taskList') {
    return chain.toggleTaskList().run();
  }
  if (listTypeName === 'orderedList') {
    return chain.toggleOrderedList().run();
  }
  return chain.toggleBulletList().run();
}

function runBlockquoteCommand(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .command(({ tr }) => {
      liftSelectionOutOfInlineSource(tr);
      return true;
    })
    .command(({ tr, chain, can }) => {
      if (can().toggleBlockquote()) {
        return chain().toggleBlockquote().run();
      }
      // Inside listItem/taskItem, child 0 must be a paragraph ("paragraph block*"), so wrapIn('blockquote')
      // cannot run directly. Lift out of enclosing list item(s) in the same transaction, then wrap.
      const listDepth = findAncestorDepth(tr.selection.$from, LIST_ITEM_TYPES);
      if (listDepth === null) return false;
      for (let guard = 0; guard < 8; guard++) {
        if (can().wrapIn('blockquote')) break;
        const itemDepth = findInnermostAncestorDepth(tr.selection.$from, LIST_ITEM_TYPES);
        if (itemDepth === null) break;
        const itemName = tr.selection.$from.node(itemDepth).type.name;
        if (!chain().liftListItem(itemName).run()) break;
      }
      return chain().wrapIn('blockquote').run();
    })
    .run();
}

function runCodeBlockCommand(editor: Editor): boolean {
  if (editor.isActive('codeBlock')) {
    return editor.chain().focus().toggleCodeBlock().run();
  }

  // Protect markdownSourceBlock ($$...$$, raw HTML, footnotes): insert a new codeBlock after it.
  const sourceBlockEscape = resolveSourceBlockEscapePos(editor.state.tr);
  if (sourceBlockEscape !== null) {
    const codeBlockType = editor.state.schema.nodes.codeBlock;
    if (!codeBlockType) return false;
    return editor
      .chain()
      .focus()
      .command(({ tr, dispatch }) => {
        const safePos = resolveSafeInsertPos(tr.doc, sourceBlockEscape, codeBlockType);
        if (safePos === null) return false;
        const emptyCode = codeBlockType.create();
        tr.insert(safePos, emptyCode);
        tr.setSelection(TextSelection.create(tr.doc, Math.min(tr.doc.content.size, safePos + 1)));
        if (dispatch) dispatch(tr.scrollIntoView());
        return true;
      })
      .run();
  }

  return editor
    .chain()
    .focus()
    .command(({ tr, chain, dispatch }) => {
      // Lift out of listItem/taskItem if the first-child paragraph cannot be replaced with codeBlock
      const codeBlockType = tr.doc.type.schema.nodes.codeBlock;
      if (!codeBlockType) return false;
      const fromTbDepth = findEnclosingTextblockDepth(tr.selection.$from);
      if (fromTbDepth !== null) {
        const parent = tr.selection.$from.node(fromTbDepth - 1);
        const index = tr.selection.$from.index(fromTbDepth - 1);
        if (!parent.canReplaceWith(index, index + 1, codeBlockType)) {
          liftSelectionOutOfInlineSource(tr);
          for (let guard = 0; guard < 8; guard++) {
            const tbDepth = findEnclosingTextblockDepth(tr.selection.$from);
            if (tbDepth === null) break;
            const curParent = tr.selection.$from.node(tbDepth - 1);
            const curIdx = tr.selection.$from.index(tbDepth - 1);
            if (curParent.canReplaceWith(curIdx, curIdx + 1, codeBlockType)) break;
            const itemDepth = findInnermostAncestorDepth(tr.selection.$from, LIST_ITEM_TYPES);
            if (itemDepth === null) break;
            const itemName = tr.selection.$from.node(itemDepth).type.name;
            if (!chain().liftListItem(itemName).run()) break;
          }
        }
      }
      if (!convertTextblocksToCodeBlockInTr(tr)) {
        return false;
      }
      if (dispatch) dispatch(tr.scrollIntoView());
      return true;
    })
    .run();
}

function runInsertTableCommand(editor: Editor): boolean {
  const { $from, $to } = editor.state.selection;
  const escapePos = resolveContainerEscapePos($from, $to, BLOCK_INSERT_ESCAPE_TYPES, true);
  if (escapePos === null) {
    return editor
      .chain()
      .focus()
      .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
      .run();
  }

  const tableNode = createTableNode(editor, 3, 3, true);
  if (!tableNode) return false;
  return editor
    .chain()
    .focus()
    .command(({ tr, dispatch }) => {
      const safePos = resolveSafeInsertPos(tr.doc, escapePos, tableNode.type);
      if (safePos === null) return false;
      tr.insert(safePos, tableNode);
      const cellPos = Math.min(tr.doc.content.size, safePos + 1);
      tr.setSelection(TextSelection.near(tr.doc.resolve(cellPos), 1));
      if (dispatch) dispatch(tr.scrollIntoView());
      return true;
    })
    .run();
}

function runInsertDividerCommand(editor: Editor): boolean {
  const { $from, $to } = editor.state.selection;
  const escapePos = resolveContainerEscapePos($from, $to, BLOCK_INSERT_ESCAPE_TYPES, true);
  if (escapePos === null) {
    return editor.chain().focus().setHorizontalRule().run();
  }

  const schema = editor.state.schema;
  const hrType = schema.nodes.horizontalRule;
  const paragraphType = schema.nodes.paragraph;
  if (!hrType) return false;

  return editor
    .chain()
    .focus()
    .command(({ tr, dispatch }) => {
      const safePos = resolveSafeInsertPos(tr.doc, escapePos, hrType);
      if (safePos === null) return false;
      const hrNode = hrType.create();
      tr.insert(safePos, hrNode);
      const afterHrPos = safePos + hrNode.nodeSize;
      const $afterHr = tr.doc.resolve(afterHrPos);
      if ($afterHr.nodeAfter && $afterHr.nodeAfter.isTextblock) {
        tr.setSelection(TextSelection.create(tr.doc, afterHrPos + 1));
      } else if (
        paragraphType &&
        $afterHr.parent.canReplaceWith($afterHr.index(), $afterHr.index(), paragraphType)
      ) {
        tr.insert(afterHrPos, paragraphType.create());
        tr.setSelection(TextSelection.create(tr.doc, afterHrPos + 1));
      } else {
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(afterHrPos, tr.doc.content.size)), 1));
      }
      if (dispatch) dispatch(tr.scrollIntoView());
      return true;
    })
    .run();
}

function buildCalloutJson(bodyText: string): JSONContent {
  const paragraphs = bodyText.split(/\n{2,}/);
  const content: JSONContent[] = [];

  paragraphs.forEach((paraText, pIdx) => {
    const inlineNodes: JSONContent[] = [];
    if (pIdx === 0) {
      inlineNodes.push({
        type: 'markdownSourceInline',
        content: [{ type: 'text', text: '[!NOTE]' }],
      });
      inlineNodes.push({
        type: 'hardBreak',
        attrs: { soft: true },
      });
    }

    const lines = paraText.split('\n');
    lines.forEach((line, lIdx) => {
      if (lIdx > 0) {
        inlineNodes.push({
          type: 'hardBreak',
          attrs: { soft: true },
        });
      }
      if (line.length > 0) {
        inlineNodes.push({ type: 'text', text: line });
      }
    });

    content.push({
      type: 'paragraph',
      content: inlineNodes,
    });
  });

  return {
    type: 'blockquote',
    content,
  };
}

/**
 * Executes a unified quick-insert editor command inside TipTap WYSIWYG.
 * Uses shared container-escape guards across all 8 commands so tables, code blocks,
 * math/source blocks, and inline source tokens are never nested or silently corrupted.
 */
export function applyRichInsertCommand(
  editor: Editor,
  commandId: EditorShortcutActionId,
  labels: EditorInsertLabels
): boolean {
  if (editor.isDestroyed) return false;

  switch (commandId) {
    case 'editor.insertTaskList':
      return runListToggleCommand(editor, 'taskList', 'taskItem');

    case 'editor.insertCodeBlock':
      return runCodeBlockCommand(editor);

    case 'editor.insertBulletList':
      return runListToggleCommand(editor, 'bulletList', 'listItem');

    case 'editor.insertOrderedList':
      return runListToggleCommand(editor, 'orderedList', 'listItem');

    case 'editor.insertBlockquote':
      return runBlockquoteCommand(editor);

    case 'editor.insertTable':
      return runInsertTableCommand(editor);

    case 'editor.insertDivider':
      return runInsertDividerCommand(editor);

    case 'editor.insertCallout': {
      const { from, to } = editor.state.selection;
      // Preserve Shift+Enter / Markdown soft breaks as newlines via the leafText callback.
      const selectedText =
        from < to
          ? editor.state.doc
              .textBetween(from, to, '\n\n', (node) => (node.type.name === 'hardBreak' ? '\n' : ''))
              .trim()
          : '';
      const bodyText = selectedText || labels.calloutPlaceholder;
      const calloutJson = buildCalloutJson(bodyText);
      const pmNode = editor.state.schema.nodeFromJSON(calloutJson);

      // Compute exact placeholder offset relative to `pmNode` itself so selection can never
      // jump into a pre-existing Callout elsewhere in the document.
      let placeholderRelRange: { from: number; to: number } | null = null;
      if (!selectedText) {
        let sawMarker = false;
        pmNode.descendants((child, relPos) => {
          if (placeholderRelRange) return false;
          if (child.type.name === 'markdownSourceInline' && child.textContent === '[!NOTE]') {
            sawMarker = true;
            return false;
          }
          if (sawMarker && child.isText && child.text === bodyText) {
            placeholderRelRange = { from: 1 + relPos, to: 1 + relPos + child.text.length };
            return false;
          }
          return true;
        });
      }

      return editor
        .chain()
        .focus()
        .command(({ tr, dispatch }) => {
          const { $from, $to } = tr.selection;
          const escapePos = resolveContainerEscapePos(
            $from,
            $to,
            CALLOUT_ESCAPE_BLOCK_TYPES,
            true
          );
          const stepStartIdx = tr.steps.length;

          if (escapePos !== null) {
            const safePos = resolveSafeInsertPos(tr.doc, escapePos, pmNode.type) ?? escapePos;
            tr.insert(safePos, pmNode);
          } else if (
            $from.sameParent($to) &&
            $from.parent.type.name === 'paragraph' &&
            $from.parent.content.size === 0
          ) {
            tr.replaceWith($from.before(), $from.after(), pmNode);
          } else {
            tr.replaceSelectionWith(pmNode, false);
          }

          // Resolve the exact inserted blockquote position from the transaction's step maps
          // (handles schema auto-fillers such as a required leading <p> inside listItem/taskItem).
          let insertedPos: number | null = null;
          if (tr.steps.length > stepStartIdx) {
            let newStart = tr.doc.content.size;
            let newEnd = 0;
            for (let i = stepStartIdx; i < tr.steps.length; i++) {
              const tailMapping = tr.mapping.slice(i + 1);
              tr.mapping.maps[i].forEach((_oldS, _oldE, ns, ne) => {
                const mappedStart = tailMapping.map(ns, -1);
                const mappedEnd = tailMapping.map(ne, 1);
                if (mappedStart < newStart) newStart = mappedStart;
                if (mappedEnd > newEnd) newEnd = mappedEnd;
              });
            }
            if (newStart <= newEnd) {
              tr.doc.nodesBetween(newStart, newEnd, (node, pos) => {
                if (insertedPos !== null) return false;
                if (node.type.name === 'blockquote') {
                  insertedPos = pos;
                  return false;
                }
                return true;
              });
            }
          }

          if (insertedPos !== null) {
            if (placeholderRelRange) {
              const selFrom = insertedPos + placeholderRelRange.from;
              const selTo = insertedPos + placeholderRelRange.to;
              tr.setSelection(TextSelection.create(tr.doc, selFrom, selTo));
            } else {
              const endInside = Math.min(tr.doc.content.size, insertedPos + pmNode.nodeSize - 2);
              tr.setSelection(TextSelection.near(tr.doc.resolve(endInside), -1));
            }
          }

          if (dispatch) {
            dispatch(tr.scrollIntoView());
          }
          return true;
        })
        .run();
    }
  }
}
