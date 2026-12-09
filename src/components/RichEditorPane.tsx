import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, Extension, Node as EditorNode, useEditor } from '@tiptap/react';
import { DOMParser as ProseMirrorDOMParser } from '@tiptap/pm/model';
import { EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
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
import { applyRichInsertCommand } from '../lib/richEditorCommands';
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

function insertImagesIntoProseMirror(
  view: EditorView,
  insertAt: number,
  saved: SavedEditorImage[],
  replaceTo?: number
): void {
  if (saved.length === 0 || view.isDestroyed) return;
  const imageType = view.state.schema.nodes.image;
  if (!imageType) return;
  const docSize = view.state.doc.content.size;
  const from = Math.max(0, Math.min(insertAt, docSize));
  const to = replaceTo !== undefined ? Math.max(from, Math.min(replaceTo, docSize)) : from;
  const nodes = saved.map((img) =>
    imageType.create({
      src: toFolioFileUrl(img.absolutePath),
      alt: img.alt,
      origSrc: img.relativePath,
    })
  );
  const tr =
    to > from
      ? view.state.tr.replaceWith(from, to, nodes)
      : view.state.tr.insert(from, nodes);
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
 * Finds all case-insensitive phrase matches across formatting boundaries (e.g. `alpha **beta**`)
 * by concatenating each textblock's inline text and mapping character offsets to exact ProseMirror positions.
 */
function collectDocMatches(
  doc: Parameters<typeof DecorationSet.create>[0],
  rawQuery: string
): Array<{ from: number; to: number }> {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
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
      } else {
        // Non-text inline leaf (e.g. hardBreak or inline image) acts as a boundary separator
        blockText += '\u0000';
        posMap.push(offset);
      }
      offset += child.nodeSize;
    });

    const lower = blockText.toLowerCase();
    let idx = lower.indexOf(q);
    while (idx !== -1) {
      const from = posMap[idx];
      const to = posMap[idx + q.length - 1] + 1;
      if (from !== undefined && to !== undefined && to > from) {
        matches.push({ from, to });
      }
      idx = lower.indexOf(q, idx + q.length);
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
  const lastEmittedRef = useRef<string>(value);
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
        link: {
          openOnClick: false,
          autolink: true,
          isAllowedUri: (url) => SAFE_URI_REGEXP.test(url),
          HTMLAttributes: {
            rel: 'noopener noreferrer',
          },
        },
      }),
      Table.configure({
        resizable: false,
      }),
      TableRow,
      FolioTableHeader,
      FolioTableCell,
      TaskList,
      TaskItem.configure({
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
        const insertAt = view.state.selection.from;
        void saveFn(imageFiles.map((file) => ({ file }))).then((saved) => {
          if (lastTabIdRef.current !== originTabId) return;
          insertImagesIntoProseMirror(view, insertAt, saved);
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
        const nextMd = frontmatterRef.current ? `${frontmatterRef.current}${bodyMd}` : bodyMd;
        tabEditorStateCache.set(lastTabIdRef.current, {
          editor: ed,
          state: ed.state,
          markdown: nextMd,
          frontmatter: frontmatterRef.current,
          dirPath: lastDirPathRef.current,
        });
        if (nextMd !== lastEmittedRef.current) {
          lastEmittedRef.current = nextMd;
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
    const nextMd = frontmatterRef.current ? `${frontmatterRef.current}${bodyMd}` : bodyMd;
    tabEditorStateCache.set(lastTabIdRef.current, {
      editor,
      state: editor.state,
      markdown: nextMd,
      frontmatter: frontmatterRef.current,
      dirPath: lastDirPathRef.current,
    });
    if (nextMd !== lastEmittedRef.current) {
      lastEmittedRef.current = nextMd;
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
      lastEmittedRef.current = cached.markdown;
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
    if (tabId === prevTabId && value === lastEmittedRef.current && dirPath === prevDirPath) {
      return;
    }

    // Flush any pending debounced edits & save outgoing tab's EditorState (preserving its undo/redo stack)
    if (tabId !== prevTabId) {
      setLinkOpen(false);
      flushSyncNow();
      tabEditorStateCache.set(prevTabId, {
        editor,
        state: editor.state,
        markdown: lastEmittedRef.current,
        frontmatter: frontmatterRef.current,
        dirPath: prevDirPath,
      });
    } else if (dirPath !== prevDirPath) {
      flushSyncNow();
    } else if (syncTimerRef.current !== null) {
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
      lastEmittedRef.current = cached.markdown;
      editor.view.updateState(cached.state);
      forceToolbarSync((v) => v + 1);
      return;
    }

    // Otherwise create a brand-new ProseMirror EditorState with an isolated fresh history stack.
    // On an in-place dirPath change (e.g. Save As) with just-flushed edits, rebuild from the flushed markdown.
    const effectiveValue =
      tabId === prevTabId && dirPath !== prevDirPath && value !== lastEmittedRef.current
        ? lastEmittedRef.current
        : value;
    const { frontmatter, body } = splitYamlFrontmatter(effectiveValue);
    frontmatterRef.current = frontmatter;
    lastEmittedRef.current = effectiveValue;

    const html = markdownToEditorHtml(body, dirPath);
    const dom = document.createElement('div');
    dom.innerHTML = html;
    const newDoc = ProseMirrorDOMParser.fromSchema(editor.schema).parse(dom);
    const freshState = EditorState.create({
      doc: newDoc,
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

    if (shouldScroll && matches.length > 0) {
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
    const normalized = normalizeLinkHref(linkUrl);
    if (!normalized) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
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
                const saved = await onPickImages();
                if (saved.length === 0 || editor.isDestroyed || lastTabIdRef.current !== originTabId) return;
                insertImagesIntoProseMirror(
                  editor.view,
                  editor.state.selection.from,
                  saved,
                  editor.state.selection.to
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
            className={`editor-tool-btn ${inTable ? 'active' : ''}`}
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
