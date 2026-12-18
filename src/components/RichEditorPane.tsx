import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, Extension, Node as EditorNode, useEditor } from '@tiptap/react';
import { DOMParser as ProseMirrorDOMParser, type Node as ProseMirrorNode, type NodeType } from '@tiptap/pm/model';
import { EditorState, Plugin, PluginKey, TextSelection, type Selection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import CodeMark from '@tiptap/extension-code';
import CodeBlock from '@tiptap/extension-code-block';
import { BulletList, OrderedList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bold,
  Check,
  CheckSquare,
  Code,
  FileCode,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Info,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo2,
  Unlink,
  X,
} from 'lucide-react';
import { getMessages } from '../lib/i18n';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../lib/escapeStack';
import type { EditorInsertLabels } from '../lib/editorCommands';
import {
  applyRichInsertCommand,
  convertTextblocksToCodeBlockInTr,
  selectionTouchesSourceBlock,
} from '../lib/richEditorCommands';
import {
  acceleratorFromEvent,
  formatShortcutForDisplay,
  isEditorShortcutAction,
  isShortcutCaptureActive,
  matchShortcutEvent,
  resolveShortcutBindings,
  type EditorShortcutActionId,
  type ResolvedShortcutBindings,
} from '../lib/shortcuts';
import {
  extractImageFilesFromDataTransfer,
  toFolioFileUrl,
  type EditorImageInput,
  type SavedEditorImage,
} from '../lib/editorImages';
import { registerTabCacheClear, setActiveRichEditorFlusher } from '../lib/editorCacheBridge';
import { SAFE_URI_REGEXP } from '../lib/markdown';
import {
  editorHtmlToMarkdown,
  joinYamlFrontmatter,
  markdownToEditorHtml,
  splitYamlFrontmatter,
} from '../lib/wysiwygMarkdown';
import { prepareImageForLightbox, type MediaLightboxItem } from './MediaLightbox';
import type { Editor } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import type { EditorMode, Language } from '../types';

interface FindState {
  query: string;
  index: number;
}

interface CachedTabEditorState {
  editor: Editor;
  state: EditorState;
  markdown: string;
  frontmatter: string;
  dirPath: string | null;
}

const MAX_PENDING_EMITTED = 24;
const IMAGE_ESCAPE_BLOCK_TYPES = new Set<string>(['codeBlock', 'markdownSourceBlock']);

function findSafeBlockInsertPos(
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

function docHasRelativeImages(doc: ProseMirrorNode): boolean {
  let hasRelative = false;
  doc.descendants((node) => {
    if (hasRelative) return false;
    if (node.type.name === 'image') {
      const orig = String(node.attrs.origSrc || node.attrs.src || '');
      if (
        orig &&
        !/^(https?:|data:|blob:|folio-file:|file:)/i.test(orig) &&
        !/^[a-zA-Z]:[/\\]/.test(orig) &&
        !/^\/(?!\/)/.test(orig)
      ) {
        hasRelative = true;
        return false;
      }
    }
    return true;
  });
  return hasRelative;
}

function insertImagesIntoProseMirror(
  view: EditorView,
  insertAt: number,
  saved: SavedEditorImage[],
  replaceTo?: number
): void {
  if (saved.length === 0 || view.isDestroyed) return;
  const schema = view.state.schema;
  const imageType = schema.nodes.image;
  const paragraphType = schema.nodes.paragraph;
  if (!imageType) return;

  const doc = view.state.doc;
  const docSize = doc.content.size;
  const from = Math.max(0, Math.min(insertAt, docSize));
  const to = replaceTo !== undefined ? Math.max(from, Math.min(replaceTo, docSize)) : from;
  const nodes = saved.map((img) =>
    imageType.create({
      src: toFolioFileUrl(img.absolutePath),
      alt: img.alt,
      origSrc: img.relativePath,
    })
  );
  const nodesSize = nodes.reduce((sum, n) => sum + n.nodeSize, 0);

  const $from = doc.resolve(from);
  const $to = doc.resolve(to);

  // Escape enclosing codeBlock or markdownSourceBlock (e.g. $$...$$) so inserting images never splits them
  let blockEscapePos: number | null = null;
  for (let d = 1; d <= $to.depth; d++) {
    if (IMAGE_ESCAPE_BLOCK_TYPES.has($to.node(d).type.name)) {
      blockEscapePos = $to.after(d);
      break;
    }
  }
  if (blockEscapePos === null) {
    for (let d = 1; d <= $from.depth; d++) {
      if (IMAGE_ESCAPE_BLOCK_TYPES.has($from.node(d).type.name)) {
        blockEscapePos = Math.max($from.after(d), $to.depth >= 1 ? $to.after(1) : to);
        break;
      }
    }
  }

  const tr = view.state.tr;
  let targetPosAfterImages: number;

  if (blockEscapePos !== null && paragraphType) {
    const safePos = findSafeBlockInsertPos(tr.doc, blockEscapePos, paragraphType);
    if (safePos === null) return;
    const paraNode = paragraphType.create(null, nodes);
    tr.insert(safePos, paraNode);
    targetPosAfterImages = safePos + 1 + nodesSize;
  } else {
    // Escape enclosing markdownSourceInline (inline math, callout tag, footnote, inline HTML)
    let toInlineDepth: number | null = null;
    for (let d = $to.depth; d >= 1; d--) {
      if ($to.node(d).type.name === 'markdownSourceInline') {
        toInlineDepth = d;
        break;
      }
    }
    let fromInlineDepth: number | null = null;
    for (let d = $from.depth; d >= 1; d--) {
      if ($from.node(d).type.name === 'markdownSourceInline') {
        fromInlineDepth = d;
        break;
      }
    }

    if (toInlineDepth !== null || fromInlineDepth !== null) {
      const insertPos =
        toInlineDepth !== null
          ? $to.after(toInlineDepth)
          : Math.max($from.after(fromInlineDepth!), to);
      tr.insert(insertPos, nodes);
      targetPosAfterImages = insertPos + nodesSize;
    } else if (
      $from.parent.isTextblock &&
      $from.parent.canReplaceWith($from.index(), $from.index(), imageType)
    ) {
      if (to > from) {
        tr.replaceWith(from, to, nodes);
        targetPosAfterImages = tr.mapping.map(to, 1);
      } else {
        tr.insert(from, nodes);
        targetPosAfterImages = tr.mapping.map(from, 1);
      }
    } else if (paragraphType) {
      const safePos = findSafeBlockInsertPos(tr.doc, to, paragraphType);
      if (safePos === null) return;
      const paraNode = paragraphType.create(null, nodes);
      tr.insert(safePos, paraNode);
      targetPosAfterImages = safePos + 1 + nodesSize;
    } else {
      return;
    }
  }

  const clampedTarget = Math.max(0, Math.min(targetPosAfterImages, tr.doc.content.size));
  tr.setSelection(TextSelection.near(tr.doc.resolve(clampedTarget)));
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

// Per-tab ProseMirror EditorState cache preserving isolated undo/redo history across tab switches
const tabEditorStateCache = new Map<string, CachedTabEditorState>();

export function clearRichEditorTabState(tabId: string): void {
  tabEditorStateCache.delete(tabId);
}

registerTabCacheClear(clearRichEditorTabState);

const findHighlightKey = new PluginKey<FindState>('folioFindHighlight');

/**
 * Normalizes a link entered in the toolbar without turning relative document paths
 * like `beta.md` or `./docs/ch2.md` into `https://beta.md`.
 */
function normalizeLinkHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^(?:https?:|mailto:|tel:|#|\/|\.\.?\/|[a-zA-Z]:[/\\])/i.test(trimmed)) return trimmed;
  if (/^www\.[a-z0-9-]+/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  const firstSegment = trimmed.split(/[/:?#]/)[0];
  const isLocalFileName =
    /\.(?:md|markdown|mdown|mkd|mdx|txt|html?|pdf|png|jpe?g|gif|webp|svg)$/i.test(firstSegment);
  if (
    !isLocalFileName &&
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(firstSegment)
  ) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

/**
 * Finds all case-insensitive phrase matches across formatting and `markdownSourceInline` boundaries
 * by concatenating each textblock's inline text and matching with an escaped RegExp so Unicode
 * case-folding length expansions (e.g. Turkish U+0130) never shift or drop ProseMirror offsets.
 */
function collectDocMatches(
  doc: Parameters<typeof DecorationSet.create>[0],
  rawQuery: string
): Array<{ from: number; to: number }> {
  const q = rawQuery.trim();
  if (!q) return [];
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped, 'gi');
  const matches: Array<{ from: number; to: number }> = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return;

    let blockText = '';
    const posMap: number[] = [];
    let offset = pos + 1;

    node.forEach((child) => {
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i++) {
          blockText += child.text[i];
          posMap.push(offset + i);
        }
      } else if (child.type.name === 'markdownSourceInline') {
        // Recurse into markdownSourceInline (math, callout tags, footnotes, inline HTML, escapes)
        // mapping each inner UTF-16 code unit to its exact ProseMirror offset (`offset + 1 + innerRel + i`).
        child.forEach((grandChild, innerRel) => {
          if (grandChild.isText && grandChild.text) {
            for (let i = 0; i < grandChild.text.length; i++) {
              blockText += grandChild.text[i];
              posMap.push(offset + 1 + innerRel + i);
            }
          }
        });
      } else {
        // Non-text inline leaf (e.g. hardBreak or inline image) acts as a boundary separator
        blockText += '\u0000';
        posMap.push(offset);
      }
      offset += child.nodeSize;
    });

    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(blockText)) !== null) {
      if (match[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      const from = posMap[match.index];
      const toBase = posMap[match.index + match[0].length - 1];
      if (from !== undefined && toBase !== undefined && toBase + 1 > from) {
        matches.push({ from, to: toBase + 1 });
      }
    }

    return false;
  });

  return matches;
}

function createFindHighlightExtension() {
  return Extension.create({
    name: 'folioFindHighlight',
    addProseMirrorPlugins() {
      return [
        new Plugin<FindState>({
          key: findHighlightKey,
          state: {
            init: () => ({ query: '', index: 0 }),
            apply(tr, prev) {
              const meta = tr.getMeta(findHighlightKey) as FindState | undefined;
              return meta ? { query: meta.query, index: meta.index } : prev;
            },
          },
          props: {
            decorations(state) {
              const pluginState = findHighlightKey.getState(state);
              if (!pluginState || !pluginState.query) return DecorationSet.empty;
              const matches = collectDocMatches(state.doc, pluginState.query);
              if (matches.length === 0) return DecorationSet.empty;
              const activeIdx = Math.max(0, Math.min(pluginState.index, matches.length - 1));
              const decos = matches.map((m, i) =>
                Decoration.inline(m.from, m.to, {
                  nodeName: 'mark',
                  class: i === activeIdx ? 'folio-find-hit current' : 'folio-find-hit',
                })
              );
              return DecorationSet.create(state.doc, decos);
            },
          },
        }),
      ];
    },
  });
}

function markdownSourceNode(inline: boolean) {
  const type = inline ? 'inline' : 'block';
  const tag = inline ? 'code' : 'pre';
  return EditorNode.create({
    name: inline ? 'markdownSourceInline' : 'markdownSourceBlock',
    priority: 110,
    inline,
    group: type,
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    parseHTML: () => [{
      tag: tag + '[data-markdown-source="' + type + '"]',
      priority: 60,
      preserveWhitespace: 'full',
    }],
    renderHTML: () => [tag, { 'data-markdown-source': type }, 0],
  });
}

const MarkdownSourceBlock = markdownSourceNode(false);
const MarkdownSourceInline = markdownSourceNode(true);

// Allow links and emphasis marks (bold/italic/strike) to coexist around inline `code`
// with lower mark priority so outer `<a>`/`<strong>`/`<em>`/`<s>` tags always wrap `<code>`.
const FolioCode = CodeMark.extend({
  priority: 50,
  excludes: '',
});

const FolioCodeBlock = CodeBlock.extend({
  addCommands() {
    return {
      ...this.parent?.(),
      setCodeBlock:
        (attributes) =>
        ({ tr, dispatch, commands, can }) => {
          // Never flatten markdownSourceBlock ($$...$$, raw HTML, footnotes) via clearNodes()
          if (selectionTouchesSourceBlock(tr)) {
            return false;
          }
          if (!dispatch) {
            if (convertTextblocksToCodeBlockInTr(tr, attributes, true)) {
              return true;
            }
            const { $from } = tr.selection;
            if ($from.parent.type.name === this.name) {
              return false;
            }
            return can().clearNodes();
          }
          if (convertTextblocksToCodeBlockInTr(tr, attributes)) {
            dispatch(tr);
            return true;
          }
          if (commands.clearNodes() && convertTextblocksToCodeBlockInTr(tr, attributes)) {
            dispatch(tr);
            return true;
          }
          return false;
        },
      toggleCodeBlock:
        (attributes) =>
        ({ editor: ed, commands }) => {
          if (ed.isActive(this.name, attributes)) {
            return commands.setNode('paragraph');
          }
          return commands.setCodeBlock(attributes);
        },
    };
  },
});

const VISUALLY_HIDDEN_STYLE =
  'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0';

const FolioTaskItem = TaskItem.extend({
  addNodeView() {
    return ({ node, HTMLAttributes, getPos, editor }) => {
      const listItem = document.createElement('li');
      const checkboxWrapper = document.createElement('label');
      const checkboxStyler = document.createElement('span');
      const checkbox = document.createElement('input');
      const content = document.createElement('div');
      checkboxStyler.style.cssText = VISUALLY_HIDDEN_STYLE;

      const updateA11Y = (currentNode: ProseMirrorNode) => {
        const label = `Task item checkbox for ${currentNode.textContent || 'empty task item'}`;
        checkbox.setAttribute('aria-label', label);
        checkboxStyler.textContent = label;
      };
      updateA11Y(node);

      checkboxWrapper.contentEditable = 'false';
      checkbox.type = 'checkbox';
      checkbox.addEventListener('mousedown', (event) => event.preventDefault());
      checkbox.addEventListener('change', (event) => {
        if (!editor.isEditable) {
          checkbox.checked = !checkbox.checked;
          return;
        }
        const { checked } = event.target as HTMLInputElement;
        if (typeof getPos !== 'function') return;
        const position = getPos();
        if (typeof position !== 'number') return;

        const tr = editor.state.tr;
        const currentNode = tr.doc.nodeAt(position);
        if (!currentNode) return;
        tr.setNodeMarkup(position, undefined, {
          ...currentNode.attrs,
          checked,
        });
        // When clicking a checkbox outside the current selection (e.g. after scrolling far away
        // from an off-screen caret), move selection into the clicked task item so subsequent typing
        // never jumps back up to the stale off-screen caret.
        const itemEnd = position + currentNode.nodeSize;
        const { from, to } = tr.selection;
        if (from < position || to > itemEnd) {
          const firstChild = currentNode.firstChild;
          const targetPos =
            firstChild && firstChild.isTextblock
              ? position + 1 + firstChild.nodeSize - 1
              : position + 1;
          tr.setSelection(
            TextSelection.near(tr.doc.resolve(Math.min(targetPos, tr.doc.content.size)), -1)
          );
        }
        editor.view.dispatch(tr);
        editor.view.dom.focus({ preventScroll: true });
      });

      Object.entries(this.options.HTMLAttributes).forEach(([key, val]) => {
        listItem.setAttribute(key, String(val));
      });
      listItem.setAttribute('data-type', this.name);
      listItem.dataset.checked = String(Boolean(node.attrs.checked));
      checkbox.checked = Boolean(node.attrs.checked);
      checkboxWrapper.append(checkbox, checkboxStyler);
      listItem.append(checkboxWrapper, content);
      Object.entries(HTMLAttributes).forEach(([key, val]) => {
        if (val !== null && val !== undefined) {
          listItem.setAttribute(key, String(val));
        }
      });

      return {
        dom: listItem,
        contentDOM: content,
        update: (updatedNode) => {
          if (updatedNode.type !== this.type) return false;
          listItem.dataset.checked = String(Boolean(updatedNode.attrs.checked));
          checkbox.checked = Boolean(updatedNode.attrs.checked);
          updateA11Y(updatedNode);
          return true;
        },
      };
    };
  },
});

const FolioImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      origSrc: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-orig-src'),
        renderHTML: (attrs) => (attrs.origSrc ? { 'data-orig-src': attrs.origSrc } : {}),
      },
    };
  },
});

const FolioOrderedList = OrderedList.extend({
  content: '(listItem | taskItem)+',
  addAttributes() {
    return {
      ...this.parent?.(),
      delimiter: {
        default: '.',
        parseHTML: (el) => el.getAttribute('data-delimiter') === ')' ? ')' : '.',
        renderHTML: (attrs) => ({ 'data-delimiter': attrs.delimiter }),
      },
    };
  },
});

const FolioBulletList = BulletList.extend({ content: '(listItem | taskItem)+' });

const MarkdownBreaks = Extension.create({
  name: 'markdownBreaks',
  addGlobalAttributes: () => [{
    types: ['hardBreak'],
    attributes: {
      soft: {
        default: false,
        parseHTML: (element) => element.getAttribute('data-markdown-break') === 'soft',
        renderHTML: (attrs) => attrs.soft ? { 'data-markdown-break': 'soft' } : {},
      },
    },
  }],
});

const textAlignAttribute = {
  textAlign: {
    default: null,
    parseHTML: (el: HTMLElement) => el.style.textAlign || el.getAttribute('align') || null,
    renderHTML: (attrs: { textAlign?: string | null }) =>
      attrs.textAlign ? { style: `text-align: ${attrs.textAlign}` } : {},
  },
};

const FolioTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...textAlignAttribute,
    };
  },
});

const FolioTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...textAlignAttribute,
    };
  },
});

// TipTap built-in block shortcuts delegated to Folio's customizable shortcut registry.
// Consumed when rebound so old default bindings never ghost-trigger inside WYSIWYG.
const TIPTAP_MANAGED_DEFAULT_ACCELS = new Set<string>([
  'Mod+Shift+9',
  'Mod+Shift+8',
  'Mod+Shift+7',
  'Mod+Shift+B',
  'Mod+Alt+C',
]);

export interface RichEditorPaneProps {
  language: Language;
  isMac?: boolean;
  shortcuts?: ResolvedShortcutBindings;
  tabId: string;
  value: string;
  dirPath: string | null;
  fontSize: number;
  editorMode: EditorMode;
  findQuery?: string;
  findIndex?: number;
  onFindMatchCount?: (count: number) => void;
  onChangeEditorMode: (mode: EditorMode) => void;
  onChange: (tabId: string, next: string) => void;
  onSaveImages?: (inputs: EditorImageInput[]) => Promise<SavedEditorImage[]>;
  onPickImages?: () => Promise<SavedEditorImage[]>;
  onOpenLightbox?: (item: MediaLightboxItem) => void;
  onClearDragOverlay?: () => void;
}

export const RichEditorPane: React.FC<RichEditorPaneProps> = ({
  language,
  isMac = false,
  shortcuts,
  tabId,
  value,
  dirPath,
  fontSize,
  editorMode,
  findQuery = '',
  findIndex = 0,
  onFindMatchCount,
  onChangeEditorMode,
  onChange,
  onSaveImages,
  onPickImages,
  onOpenLightbox,
  onClearDragOverlay,
}) => {
  const msg = getMessages(language);
  const resolvedShortcuts = shortcuts || resolveShortcutBindings();
  const insertLabels: EditorInsertLabels = {
    codePlaceholder: msg.editor.codePlaceholder,
    calloutPlaceholder: msg.editor.calloutPlaceholder,
    tableCol1: msg.editor.tableCol1,
    tableCol2: msg.editor.tableCol2,
    tableCol3: msg.editor.tableCol3,
    tableCell: msg.editor.tableCell,
  };
  const shortcutsRef = useRef<ResolvedShortcutBindings>(resolvedShortcuts);
  shortcutsRef.current = resolvedShortcuts;
  const isMacRef = useRef<boolean>(isMac);
  isMacRef.current = isMac;
  const insertLabelsRef = useRef<EditorInsertLabels>(insertLabels);
  insertLabelsRef.current = insertLabels;
  const editorInstanceRef = useRef<Editor | null>(null);

  const fmtShortcut = (id: EditorShortcutActionId) =>
    formatShortcutForDisplay(resolvedShortcuts[id], isMac);
  const [initialContent] = useState(() => {
    const { frontmatter, body } = splitYamlFrontmatter(value);
    return { frontmatter, html: markdownToEditorHtml(body, dirPath) };
  });
  const lastTabIdRef = useRef<string>(tabId);
  const lastDirPathRef = useRef<string | null>(dirPath);
  const frontmatterRef = useRef<string>(initialContent.frontmatter);
  const lastSerializedRef = useRef<string>(value);
  const pendingEmittedRef = useRef<string[]>([]);
  const lastFindScrollKeyRef = useRef<string>('');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveImagesRef = useRef(onSaveImages);
  onSaveImagesRef.current = onSaveImages;
  const onOpenLightboxRef = useRef(onOpenLightbox);
  onOpenLightboxRef.current = onOpenLightbox;
  const languageRef = useRef(language);
  languageRef.current = language;
  const onClearDragOverlayRef = useRef(onClearDragOverlay);
  onClearDragOverlayRef.current = onClearDragOverlay;
  const placeholderRef = useRef(msg.editor.richPlaceholder);
  placeholderRef.current = msg.editor.richPlaceholder;
  const findExtensionRef = useRef(createFindHighlightExtension());
  const syncTimerRef = useRef<number | null>(null);
  const hasPendingSyncRef = useRef(false);
  const [, forceToolbarSync] = useState(0);

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const linkInputRef = useRef<HTMLInputElement>(null);

  const editor = useEditor({
    shouldRerenderOnTransaction: true,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        orderedList: false,
        bulletList: false,
        code: false,
        codeBlock: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: 'https',
          shouldAutoLink: (url) => /^(?:https?:\/\/|mailto:|www\.)/i.test(url),
          isAllowedUri: (url) => SAFE_URI_REGEXP.test(url),
          HTMLAttributes: {
            rel: 'noopener noreferrer',
          },
        },
      }),
      FolioCode,
      FolioCodeBlock,
      Table.configure({
        resizable: false,
      }),
      TableRow,
      FolioTableHeader,
      FolioTableCell,
      TaskList,
      FolioTaskItem.configure({
        nested: true,
      }),
      FolioImage.configure({
        inline: true,
        allowBase64: true,
      }),
      MarkdownSourceBlock,
      MarkdownSourceInline,
      FolioOrderedList,
      FolioBulletList,
      MarkdownBreaks,
      Placeholder.configure({
        placeholder: () => placeholderRef.current,
      }),
      findExtensionRef.current,
    ],
    content: initialContent.html,
    editorProps: {
      attributes: {
        class: 'md-body rich-editor-prosemirror',
        spellcheck: 'false',
      },
      handleKeyDown: (_view, event) => {
        if (
          event.defaultPrevented ||
          event.isComposing ||
          event.keyCode === 229 ||
          isShortcutCaptureActive()
        ) {
          return false;
        }
        const ed = editorInstanceRef.current;
        if (!ed || ed.isDestroyed) return false;

        const actionId = matchShortcutEvent(
          event,
          shortcutsRef.current,
          isMacRef.current,
          true,
          'editor'
        );
        if (actionId && isEditorShortcutAction(actionId)) {
          event.preventDefault();
          applyRichInsertCommand(ed, actionId, insertLabelsRef.current);
          return true;
        }

        // Prevent TipTap's hardcoded defaults from ghost-firing after a user rebinds them.
        // For Mod+Alt+C on Windows/Linux, only suppress when logical key is 'c' so layouts like
        // Polish LeftCtrl+LeftAlt+C ('ć') still pass through natively.
        const captured = acceleratorFromEvent(event, isMacRef.current);
        if (captured.ok && TIPTAP_MANAGED_DEFAULT_ACCELS.has(captured.accel)) {
          if (
            captured.accel === 'Mod+Alt+C' &&
            !isMacRef.current &&
            event.key.toLowerCase() !== 'c'
          ) {
            return false;
          }
          event.preventDefault();
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        dblclick: (_view, event) => {
          const openLightbox = onOpenLightboxRef.current;
          if (!openLightbox || !(event.target instanceof Element)) return false;
          const imgEl = event.target.closest<HTMLImageElement>('img');
          if (!imgEl) return false;
          const prepared = prepareImageForLightbox(
            imgEl,
            getMessages(languageRef.current).preview.imageLightboxTitle
          );
          if (!prepared) return false;
          event.preventDefault();
          openLightbox(prepared);
          return true;
        },
        click: (_view, event) => {
          const openLightbox = onOpenLightboxRef.current;
          if (!openLightbox || !(event.ctrlKey || event.metaKey) || !(event.target instanceof Element)) {
            return false;
          }
          const imgEl = event.target.closest<HTMLImageElement>('img');
          if (!imgEl) return false;
          const prepared = prepareImageForLightbox(
            imgEl,
            getMessages(languageRef.current).preview.imageLightboxTitle
          );
          if (!prepared) return false;
          event.preventDefault();
          openLightbox(prepared);
          return true;
        },
      },
      handlePaste: (view, event) => {
        const saveFn = onSaveImagesRef.current;
        if (!saveFn) return false;
        const imageFiles = extractImageFilesFromDataTransfer(event.clipboardData);
        if (imageFiles.length === 0) return false;
        event.preventDefault();
        const originTabId = lastTabIdRef.current;
        const insertFrom = view.state.selection.from;
        const insertTo = view.state.selection.to;
        void saveFn(imageFiles.map((file) => ({ file }))).then((saved) => {
          if (lastTabIdRef.current !== originTabId) return;
          insertImagesIntoProseMirror(view, insertFrom, saved, insertTo);
        });
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const saveFn = onSaveImagesRef.current;
        if (!saveFn) return false;
        const totalFiles = event.dataTransfer?.files?.length || 0;
        if (totalFiles === 0) return false;
        const imageFiles = extractImageFilesFromDataTransfer(event.dataTransfer);
        if (imageFiles.length === 0 || imageFiles.length !== totalFiles) return false;
        event.preventDefault();
        event.stopPropagation();
        onClearDragOverlayRef.current?.();
        const originTabId = lastTabIdRef.current;
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        const insertAt = coords ? coords.pos : view.state.selection.from;
        void saveFn(imageFiles.map((file) => ({ file }))).then((saved) => {
          if (lastTabIdRef.current !== originTabId) return;
          insertImagesIntoProseMirror(view, insertAt, saved);
        });
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      hasPendingSyncRef.current = true;
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
      // Debounce full HTML -> Markdown serialization on long documents for snappy typing;
      // synchronous flush runs automatically on save, tab switch, mode switch, or unmount.
      const delay = ed.state.doc.content.size > 12000 ? 180 : 60;
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        if (ed.isDestroyed) return;
        hasPendingSyncRef.current = false;
        const bodyMd = editorHtmlToMarkdown(ed.getHTML());
        const nextMd = joinYamlFrontmatter(frontmatterRef.current, bodyMd);
        tabEditorStateCache.set(lastTabIdRef.current, {
          editor: ed,
          state: ed.state,
          markdown: nextMd,
          frontmatter: frontmatterRef.current,
          dirPath: lastDirPathRef.current,
        });
        if (nextMd !== lastSerializedRef.current) {
          lastSerializedRef.current = nextMd;
          const pending = pendingEmittedRef.current;
          pending.push(nextMd);
          if (pending.length > MAX_PENDING_EMITTED) {
            pending.splice(0, pending.length - MAX_PENDING_EMITTED);
          }
          onChangeRef.current(lastTabIdRef.current, nextMd);
        }
      }, delay);
    },
  });
  editorInstanceRef.current = editor;

  const flushSyncNow = React.useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (!editor || editor.isDestroyed || !hasPendingSyncRef.current) return;
    hasPendingSyncRef.current = false;
    const bodyMd = editorHtmlToMarkdown(editor.getHTML());
    const nextMd = joinYamlFrontmatter(frontmatterRef.current, bodyMd);
    tabEditorStateCache.set(lastTabIdRef.current, {
      editor,
      state: editor.state,
      markdown: nextMd,
      frontmatter: frontmatterRef.current,
      dirPath: lastDirPathRef.current,
    });
    if (nextMd !== lastSerializedRef.current) {
      lastSerializedRef.current = nextMd;
      const pending = pendingEmittedRef.current;
      pending.push(nextMd);
      if (pending.length > MAX_PENDING_EMITTED) {
        pending.splice(0, pending.length - MAX_PENDING_EMITTED);
      }
      onChangeRef.current(lastTabIdRef.current, nextMd);
    }
  }, [editor]);

  // Register synchronous flusher and cache live EditorState on unmount
  useEffect(() => {
    if (!editor) return;
    setActiveRichEditorFlusher(flushSyncNow);
    const cached = tabEditorStateCache.get(tabId);
    if (
      cached &&
      cached.editor === editor &&
      cached.state.schema === editor.schema &&
      cached.markdown === value &&
      cached.dirPath === dirPath
    ) {
      frontmatterRef.current = cached.frontmatter;
      lastSerializedRef.current = cached.markdown;
      pendingEmittedRef.current = [];
      editor.view.updateState(cached.state);
      forceToolbarSync((v) => v + 1);
    }
    return () => {
      flushSyncNow();
      setActiveRichEditorFlusher(null);
      // Prune entries tied to this unmounting Editor instance so destroyed Editor/Schema objects are not retained.
      for (const [key, entry] of tabEditorStateCache) {
        if (entry.editor === editor) {
          tabEditorStateCache.delete(key);
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, flushSyncNow]);

  // Refresh placeholder decoration if UI language changes while editor is open
  useEffect(() => {
    if (!editor) return;
    editor.view.dispatch(editor.state.tr);
  }, [editor, language]);

  // Swap isolated per-tab EditorState on tab switch or rebuild fresh EditorState on external reload/dirPath change
  useEffect(() => {
    if (!editor) return;
    const prevTabId = lastTabIdRef.current;
    const prevDirPath = lastDirPathRef.current;

    let isOwnDirChangeContent = false;
    if (tabId === prevTabId) {
      // Drop acknowledged React round-trips from our own emissions (FIFO queue prevents fast typing +
      // Ctrl+S flush from misclassifying an earlier self-emission as an external reload).
      const pending = pendingEmittedRef.current;
      const matchIdx = pending.indexOf(value);
      const isSelfEcho = matchIdx !== -1;
      if (isSelfEcho) {
        pending.splice(0, matchIdx + 1);
      }

      if (dirPath === prevDirPath) {
        if (isSelfEcho || value === lastSerializedRef.current) {
          return;
        }
      } else {
        // In-place dirPath change (e.g. Save As)
        flushSyncNow();
        lastDirPathRef.current = dirPath;
        isOwnDirChangeContent =
          isSelfEcho || value === lastSerializedRef.current || pendingEmittedRef.current.length > 0;
        if (isOwnDirChangeContent && !docHasRelativeImages(editor.state.doc)) {
          // No relative image URLs need re-resolving: preserve live EditorState, undo stack, and caret!
          tabEditorStateCache.set(tabId, {
            editor,
            state: editor.state,
            markdown: lastSerializedRef.current,
            frontmatter: frontmatterRef.current,
            dirPath,
          });
          return;
        }
      }
    }

    // Flush any pending debounced edits & save outgoing tab's EditorState (preserving its undo/redo stack)
    if (tabId !== prevTabId) {
      setLinkOpen(false);
      flushSyncNow();
      tabEditorStateCache.set(prevTabId, {
        editor,
        state: editor.state,
        markdown: lastSerializedRef.current,
        frontmatter: frontmatterRef.current,
        dirPath: prevDirPath,
      });
      pendingEmittedRef.current = [];
    } else if (dirPath === prevDirPath && syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
      hasPendingSyncRef.current = false;
    }

    lastTabIdRef.current = tabId;
    lastDirPathRef.current = dirPath;

    // If incoming tab has a cached state from the SAME editor instance matching current content & dirPath,
    // restore its exact undo history. Never inject a state created on a previous schema/editor instance.
    const cached = tabEditorStateCache.get(tabId);
    if (
      tabId !== prevTabId &&
      cached &&
      cached.editor === editor &&
      cached.state.schema === editor.schema &&
      cached.markdown === value &&
      cached.dirPath === dirPath
    ) {
      frontmatterRef.current = cached.frontmatter;
      lastSerializedRef.current = cached.markdown;
      pendingEmittedRef.current = [];
      editor.view.updateState(cached.state);
      forceToolbarSync((v) => v + 1);
      return;
    }

    // Otherwise create a brand-new ProseMirror EditorState with an isolated fresh history stack.
    // On an in-place dirPath change (e.g. Save As) with just-flushed edits, rebuild from the flushed markdown.
    const effectiveValue =
      tabId === prevTabId && dirPath !== prevDirPath && isOwnDirChangeContent
        ? lastSerializedRef.current
        : value;
    const { frontmatter, body } = splitYamlFrontmatter(effectiveValue);
    frontmatterRef.current = frontmatter;
    lastSerializedRef.current = effectiveValue;
    if (tabId !== prevTabId || dirPath === prevDirPath) {
      pendingEmittedRef.current = [];
    }

    const prevSelection = editor.state.selection;
    const prevAnchor = prevSelection.anchor;
    const prevHead = prevSelection.head;

    const html = markdownToEditorHtml(body, dirPath);
    const dom = document.createElement('div');
    dom.innerHTML = html;
    const newDoc = ProseMirrorDOMParser.fromSchema(editor.schema).parse(dom);

    let preservedSelection: Selection | undefined;
    if (tabId === prevTabId) {
      const maxPos = newDoc.content.size;
      const clampedHead = Math.max(0, Math.min(prevHead, maxPos));
      const clampedAnchor = Math.max(0, Math.min(prevAnchor, maxPos));
      preservedSelection =
        clampedAnchor === clampedHead
          ? TextSelection.near(newDoc.resolve(clampedHead), -1)
          : TextSelection.between(newDoc.resolve(clampedAnchor), newDoc.resolve(clampedHead));
    }

    const freshState = EditorState.create({
      doc: newDoc,
      selection: preservedSelection,
      plugins: editor.state.plugins,
    });
    editor.view.updateState(freshState);
    tabEditorStateCache.set(tabId, {
      editor,
      state: freshState,
      markdown: effectiveValue,
      frontmatter,
      dirPath,
    });
    forceToolbarSync((v) => v + 1);
  }, [editor, tabId, value, dirPath, flushSyncNow]);

  // Refresh find highlights, match count, and scroll to active hit AFTER any tab-swap has updated editor.state.doc
  useEffect(() => {
    if (!editor) return;
    const matches = collectDocMatches(editor.state.doc, findQuery);
    onFindMatchCount?.(matches.length);
    editor.view.dispatch(
      editor.state.tr.setMeta(findHighlightKey, { query: findQuery, index: findIndex })
    );

    const scrollKey = findQuery ? `${tabId}\0${findQuery}\0${findIndex}` : '';
    const shouldScroll = Boolean(scrollKey && scrollKey !== lastFindScrollKeyRef.current);
    lastFindScrollKeyRef.current = scrollKey;

    if (shouldScroll && matches.length > 0 && !editor.isFocused && !editor.view.hasFocus()) {
      const activeIdx = Math.max(0, Math.min(findIndex, matches.length - 1));
      const hit = matches[activeIdx];
      requestAnimationFrame(() => {
        if (editor.isDestroyed) return;
        try {
          const domPos = editor.view.domAtPos(hit.from);
          const el =
            domPos.node instanceof HTMLElement ? domPos.node : domPos.node.parentElement;
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch {
          // ignore stale pos
        }
      });
    }
  }, [editor, findQuery, findIndex, value, tabId, dirPath, onFindMatchCount]);

  useEscapeLayer(linkOpen, () => setLinkOpen(false), ESCAPE_PRIORITY.PANEL);

  useEffect(() => {
    if (linkOpen) {
      requestAnimationFrame(() => linkInputRef.current?.focus());
    }
  }, [linkOpen]);

  const openLinkBar = () => {
    if (!editor) return;
    const prev = (editor.getAttributes('link').href as string | undefined) || '';
    setLinkUrl(prev);
    setLinkOpen(true);
  };

  const applyLink = () => {
    if (!editor) return;
    const raw = linkUrl.trim();
    const normalized = normalizeLinkHref(raw);
    if (!normalized) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else if (!SAFE_URI_REGEXP.test(normalized)) {
      setLinkOpen(false);
      return;
    } else if (editor.state.selection.empty && !editor.isActive('link')) {
      editor
        .chain()
        .focus()
        .command(({ tr, dispatch }) => {
          const linkMarkType = tr.doc.type.schema.marks.link;
          if (!linkMarkType) return false;
          const { from, to } = tr.selection;
          const $from = tr.doc.resolve(from);
          if (!$from.parent.type.allowsMarkType(linkMarkType)) {
            return false;
          }
          const label = raw || normalized;
          const linkMark = linkMarkType.create({ href: normalized });
          tr.replaceWith(from, to, tr.doc.type.schema.text(label, [linkMark]));
          tr.setSelection(TextSelection.create(tr.doc, from + label.length));
          tr.removeStoredMark(linkMarkType);
          if (dispatch) dispatch(tr.scrollIntoView());
          return true;
        })
        .run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    }
    setLinkOpen(false);
  };

  const inTable = Boolean(editor?.isActive('table'));

  return (
    <section className="editor-pane solo rich-editor-pane" aria-label={msg.editor.richAria}>
      <div className="editor-toolbar">
        <div className="editor-toolbar-group">
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => editor?.chain().focus().undo().run()}
            disabled={!editor?.can().undo()}
            title={msg.editor.undo}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => editor?.chain().focus().redo().run()}
            disabled={!editor?.can().redo()}
            title={msg.editor.redo}
          >
            <Redo2 size={14} />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('heading', { level: 1 }) ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
            title={msg.editor.h1}
          >
            <Heading1 size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('heading', { level: 2 }) ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            title={msg.editor.h2}
          >
            <Heading2 size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('heading', { level: 3 }) ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            title={msg.editor.h3}
          >
            <Heading3 size={14} />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('bold') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            title={msg.editor.bold}
          >
            <Bold size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('italic') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            title={msg.editor.italic}
          >
            <Italic size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('strike') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
            title={msg.editor.strike}
          >
            <Strikethrough size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('code') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleCode().run()}
            title={msg.editor.inlineCode}
          >
            <Code size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('link') || linkOpen ? 'active' : ''}`}
            onClick={openLinkBar}
            title={msg.editor.editLink}
          >
            <Link2 size={14} />
          </button>
          {onPickImages && (
            <button
              type="button"
              className="editor-tool-btn"
              data-action="insert-image"
              onClick={async () => {
                if (!editor || editor.isDestroyed) return;
                const originTabId = lastTabIdRef.current;
                const insertFrom = editor.state.selection.from;
                const insertTo = editor.state.selection.to;
                const saved = await onPickImages();
                if (saved.length === 0 || editor.isDestroyed || lastTabIdRef.current !== originTabId) return;
                insertImagesIntoProseMirror(
                  editor.view,
                  insertFrom,
                  saved,
                  insertTo
                );
              }}
              title={msg.editor.insertImage}
            >
              <ImagePlus size={14} />
            </button>
          )}

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('blockquote') ? 'active' : ''}`}
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertBlockquote', insertLabels)}
            title={`${msg.editor.blockquote} (${fmtShortcut('editor.insertBlockquote')})`}
          >
            <Quote size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            data-action="insert-callout"
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertCallout', insertLabels)}
            title={`${msg.editor.callout} (${fmtShortcut('editor.insertCallout')})`}
          >
            <Info size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('bulletList') ? 'active' : ''}`}
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertBulletList', insertLabels)}
            title={`${msg.editor.bulletList} (${fmtShortcut('editor.insertBulletList')})`}
          >
            <List size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('orderedList') ? 'active' : ''}`}
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertOrderedList', insertLabels)}
            title={`${msg.editor.orderedList} (${fmtShortcut('editor.insertOrderedList')})`}
          >
            <ListOrdered size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('taskList') ? 'active' : ''}`}
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertTaskList', insertLabels)}
            title={`${msg.editor.taskList} (${fmtShortcut('editor.insertTaskList')})`}
          >
            <CheckSquare size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('codeBlock') ? 'active' : ''}`}
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertCodeBlock', insertLabels)}
            title={`${msg.editor.codeBlock} (${fmtShortcut('editor.insertCodeBlock')})`}
          >
            <FileCode size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertDivider', insertLabels)}
            title={`${msg.editor.hr} (${fmtShortcut('editor.insertDivider')})`}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            data-action="insert-table"
            onClick={() => editor && applyRichInsertCommand(editor, 'editor.insertTable', insertLabels)}
            title={`${msg.editor.insertTable} (${fmtShortcut('editor.insertTable')})`}
          >
            <TableIcon size={14} />
          </button>

          {inTable && (
            <>
              <div className="toolbar-sep" />
              <button
                type="button"
                className="editor-tool-chip"
                onClick={() => editor?.chain().focus().addRowAfter().run()}
                title={msg.editor.addRowTitle}
              >
                {msg.editor.addRow}
              </button>
              <button
                type="button"
                className="editor-tool-chip"
                onClick={() => editor?.chain().focus().deleteRow().run()}
                title={msg.editor.deleteRowTitle}
              >
                {msg.editor.deleteRow}
              </button>
              <button
                type="button"
                className="editor-tool-chip"
                onClick={() => editor?.chain().focus().addColumnAfter().run()}
                title={msg.editor.addColTitle}
              >
                {msg.editor.addCol}
              </button>
              <button
                type="button"
                className="editor-tool-chip"
                onClick={() => editor?.chain().focus().deleteColumn().run()}
                title={msg.editor.deleteColTitle}
              >
                {msg.editor.deleteCol}
              </button>
              <button
                type="button"
                className="editor-tool-btn danger"
                onClick={() => editor?.chain().focus().deleteTable().run()}
                title={msg.editor.deleteTableTitle}
              >
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>

        <div className="editor-mode-switch" role="tablist" aria-label={msg.modes.editorModeAria}>
          <button
            type="button"
            data-editor-mode="live"
            className={`editor-mode-btn ${editorMode === 'live' ? 'active' : ''}`}
            onClick={() => onChangeEditorMode('live')}
            title={msg.modes.liveTitle}
          >
            {msg.modes.live}
          </button>
          <button
            type="button"
            data-editor-mode="wysiwyg"
            className={`editor-mode-btn ${editorMode === 'wysiwyg' ? 'active' : ''}`}
            onClick={() => onChangeEditorMode('wysiwyg')}
            title={msg.modes.visualTitle}
          >
            {msg.modes.visual}
          </button>
          <button
            type="button"
            data-editor-mode="source"
            className={`editor-mode-btn ${editorMode === 'source' ? 'active' : ''}`}
            onClick={() => onChangeEditorMode('source')}
            title={msg.modes.sourceTitle}
          >
            {msg.modes.source}
          </button>
        </div>
      </div>

      {linkOpen && (
        <div className="editor-link-bar">
          <input
            ref={linkInputRef}
            type="text"
            className="editor-link-input"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLink();
              }
            }}
            placeholder={msg.editor.linkUrlPlaceholder}
          />
          <button type="button" className="icon-btn primary" onClick={applyLink} title={msg.editor.applyLink}>
            <Check size={13} />
            <span>{msg.common.confirm}</span>
          </button>
          {editor?.isActive('link') && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                editor.chain().focus().extendMarkRange('link').unsetLink().run();
                setLinkOpen(false);
              }}
              title={msg.editor.removeLink}
            >
              <Unlink size={13} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => setLinkOpen(false)}
            title={msg.common.cancel}
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div className="rich-editor-scroll">
        <div
          className="preview-container"
          style={{ '--reading-size': `${fontSize}px` } as React.CSSProperties}
        >
          <EditorContent editor={editor} />
        </div>
      </div>
    </section>
  );
};

export default RichEditorPane;
