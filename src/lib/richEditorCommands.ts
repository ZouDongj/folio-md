import type { Editor, JSONContent } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import type { ResolvedPos } from '@tiptap/pm/model';
import type { EditorInsertLabels } from './editorCommands';
import type { EditorShortcutActionId } from './shortcuts';

const CALLOUT_ESCAPE_BLOCK_TYPES = new Set<string>([
  'table',
  'blockquote',
  'codeBlock',
  'markdownSourceBlock',
]);

/**
 * Finds the outermost incompatible container depth (table, existing blockquote/callout,
 * code block, raw markdown source block, or enclosing paragraph of an inline markdown source node)
 * so inserting a Callout never corrupts table cells, splits math/raw blocks, or splits `[!NOTE]`.
 */
function findCalloutEscapeDepth($pos: ResolvedPos): number | null {
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const name = $pos.node(depth).type.name;
    if (CALLOUT_ESCAPE_BLOCK_TYPES.has(name)) {
      return depth;
    }
    if (name === 'markdownSourceInline') {
      return Math.max(1, depth - 1);
    }
  }
  return null;
}

function resolveCalloutEscapePos($from: ResolvedPos, $to: ResolvedPos): number | null {
  const toDepth = findCalloutEscapeDepth($to);
  if (toDepth !== null) {
    return $to.after(toDepth);
  }
  const fromDepth = findCalloutEscapeDepth($from);
  if (fromDepth !== null) {
    const afterFrom = $from.after(fromDepth);
    const afterTo = $to.depth >= 1 ? $to.after(1) : $to.pos;
    return Math.max(afterFrom, afterTo);
  }
  return null;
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
 * Callouts insert a blockquote prefixed with a `markdownSourceInline` `[!NOTE]`
 * marker + soft break so they round-trip cleanly to GitHub Alert syntax (`> [!NOTE]`).
 */
export function applyRichInsertCommand(
  editor: Editor,
  commandId: EditorShortcutActionId,
  labels: EditorInsertLabels
): boolean {
  if (editor.isDestroyed) return false;

  switch (commandId) {
    case 'editor.insertTaskList':
      return editor.chain().focus().toggleTaskList().run();

    case 'editor.insertCodeBlock':
      return editor.chain().focus().toggleCodeBlock().run();

    case 'editor.insertBulletList':
      return editor.chain().focus().toggleBulletList().run();

    case 'editor.insertOrderedList':
      return editor.chain().focus().toggleOrderedList().run();

    case 'editor.insertBlockquote':
      return editor.chain().focus().toggleBlockquote().run();

    case 'editor.insertTable':
      return editor
        .chain()
        .focus()
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run();

    case 'editor.insertDivider':
      return editor.chain().focus().setHorizontalRule().run();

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
          const escapePos = resolveCalloutEscapePos($from, $to);
          const stepStartIdx = tr.steps.length;

          if (escapePos !== null) {
            tr.insert(escapePos, pmNode);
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
