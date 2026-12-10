import React, { useEffect, useMemo, useRef } from 'react';
import { Annotation, Compartment, EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import {
  Bold,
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
  Table as TableIcon,
  Undo2,
} from 'lucide-react';
import { applySourceInsertCommand, type EditorInsertLabels } from '../lib/editorCommands';
import {
  extractImageFilesFromDataTransfer,
  formatMarkdownImage,
  type EditorImageInput,
  type SavedEditorImage,
} from '../lib/editorImages';
import { registerTabCacheClear } from '../lib/editorCacheBridge';
import { getMessages } from '../lib/i18n';
import {
  createLivePreviewExtension,
  liveFindField,
  setLivePreviewConfig,
} from '../lib/livePreview/livePreviewExtension';
import { openLivePreviewLink } from '../lib/livePreview/widgets';
import {
  formatShortcutForDisplay,
  isEditorShortcutAction,
  isShortcutCaptureActive,
  matchShortcutEvent,
  resolveShortcutBindings,
  type EditorShortcutActionId,
  type ResolvedShortcutBindings,
} from '../lib/shortcuts';
import type { MediaLightboxItem } from './MediaLightbox';
import type {
  ContentWidth,
  EditorMode,
  Language,
  ThemeId,
} from '../types';
import '../styles/live-preview.css';

interface CachedLiveTabState {
  state: EditorState;
  scrollTop: number;
  markdown: string;
}

const liveTabStateCache = new Map<string, CachedLiveTabState>();
const MAX_CACHED_LIVE_TABS = 32;
const MAX_PENDING_EMITTED = 24;
const hostHooksCompartment = new Compartment();
const externalSyncAnnotation = Annotation.define<boolean>();

function saveLiveTabState(tabId: string, entry: CachedLiveTabState): void {
  liveTabStateCache.delete(tabId);
  liveTabStateCache.set(tabId, entry);
  if (liveTabStateCache.size > MAX_CACHED_LIVE_TABS) {
    const oldest = liveTabStateCache.keys().next().value;
    if (oldest !== undefined) liveTabStateCache.delete(oldest);
  }
}

export function clearLiveEditorTabState(tabId: string): void {
  liveTabStateCache.delete(tabId);
}

registerTabCacheClear(clearLiveEditorTabState);

const liveHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, fontWeight: '700', color: 'var(--text-heading)' },
  { tag: tags.strong, fontWeight: '650', color: 'var(--text-heading)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: 'var(--text-muted)' },
  { tag: tags.link, color: 'var(--accent)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--text-muted)' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono)', color: 'var(--code-inline-text, var(--text-heading))' },
  { tag: tags.quote, color: 'var(--text-secondary)' },
  { tag: tags.processingInstruction, color: 'var(--text-muted)' },
  { tag: tags.meta, color: 'var(--text-muted)' },
  { tag: tags.keyword, color: 'var(--hljs-keyword, var(--syn-keyword, var(--accent)))' },
  { tag: tags.string, color: 'var(--hljs-string, var(--syn-string, var(--text-primary)))' },
  { tag: tags.comment, color: 'var(--hljs-comment, var(--syn-comment, var(--text-muted)))', fontStyle: 'italic' },
  { tag: tags.number, color: 'var(--hljs-number, var(--syn-number, var(--accent)))' },
]);

export interface LiveCursorSnapshot {
  tabId: string;
  line: number;
  viewportOffsetY: number | null;
}

export interface LivePreviewPaneProps {
  language: Language;
  isMac?: boolean;
  shortcuts?: ResolvedShortcutBindings;
  tabId: string;
  value: string;
  dirPath: string | null;
  theme: ThemeId;
  fontSize: number;
  contentWidth: ContentWidth;
  editorMode: EditorMode;
  findQuery?: string;
  findIndex?: number;
  scrollToLineRequest?: { tabId?: string; line: number; token: number } | null;
  cursorSnapshotGetterRef?: React.MutableRefObject<(() => LiveCursorSnapshot | null) | null>;
  onConsumeScrollToLine?: (token: number) => void;
  onFindMatchCount?: (count: number) => void;
  onChangeEditorMode: (mode: EditorMode) => void;
  onChange: (tabId: string, next: string) => void;
  onSaveImages?: (inputs: EditorImageInput[]) => Promise<SavedEditorImage[]>;
  onPickImages?: () => Promise<SavedEditorImage[]>;
  onOpenLightbox?: (item: MediaLightboxItem) => void;
  onOpenRelativeLink?: (resolvedPath: string, hash?: string) => void;
  onClearDragOverlay?: () => void;
}

function normalizeLf(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

function computeMinimalChange(prev: string, next: string) {
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start += 1;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return { from: start, to: prevEnd, insert: next.slice(start, nextEnd) };
}

export const LivePreviewPane: React.FC<LivePreviewPaneProps> = ({
  language,
  isMac = false,
  shortcuts,
  tabId,
  value,
  dirPath,
  theme,
  fontSize,
  contentWidth,
  editorMode,
  findQuery = '',
  findIndex = 0,
  scrollToLineRequest = null,
  cursorSnapshotGetterRef,
  onConsumeScrollToLine,
  onFindMatchCount,
  onChangeEditorMode,
  onChange,
  onSaveImages,
  onPickImages,
  onOpenLightbox,
  onOpenRelativeLink,
  onClearDragOverlay,
}) => {
  const msg = getMessages(language);
  const resolvedShortcuts = useMemo(
    () => shortcuts || resolveShortcutBindings(),
    [shortcuts]
  );
  const insertLabels = useMemo<EditorInsertLabels>(
    () => ({
      codePlaceholder: msg.editor.codePlaceholder,
      calloutPlaceholder: msg.editor.calloutPlaceholder,
      tableCol1: msg.editor.tableCol1,
      tableCol2: msg.editor.tableCol2,
      tableCol3: msg.editor.tableCol3,
      tableCell: msg.editor.tableCell,
    }),
    [msg]
  );

  const hostRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const mountedRef = useRef(true);
  const activeTabIdRef = useRef(tabId);
  activeTabIdRef.current = tabId;
  // Queue of emitted docs awaiting React state round-trip so concurrent renders never revert newer edits
  const pendingEmittedRef = useRef<string[]>([]);
  const deferredExternalValueRef = useRef<string | null>(null);
  const lastFindScrollKeyRef = useRef<string>('');
  const lastHandledScrollTokenRef = useRef<number>(0);

  const shortcutsRef = useRef(resolvedShortcuts);
  shortcutsRef.current = resolvedShortcuts;
  const isMacRef = useRef(isMac);
  isMacRef.current = isMac;
  const insertLabelsRef = useRef(insertLabels);
  insertLabelsRef.current = insertLabels;
  const msgRef = useRef(msg);
  msgRef.current = msg;
  const dirPathRef = useRef(dirPath);
  dirPathRef.current = dirPath;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveImagesRef = useRef(onSaveImages);
  onSaveImagesRef.current = onSaveImages;
  const onOpenLightboxRef = useRef(onOpenLightbox);
  onOpenLightboxRef.current = onOpenLightbox;
  const onOpenRelativeLinkRef = useRef(onOpenRelativeLink);
  onOpenRelativeLinkRef.current = onOpenRelativeLink;
  const onClearDragOverlayRef = useRef(onClearDragOverlay);
  onClearDragOverlayRef.current = onClearDragOverlay;
  const onFindMatchCountRef = useRef(onFindMatchCount);
  onFindMatchCountRef.current = onFindMatchCount;
  const onConsumeScrollToLineRef = useRef(onConsumeScrollToLine);
  onConsumeScrollToLineRef.current = onConsumeScrollToLine;

  const widgetCallbacks = useMemo(
    () => ({
      onOpenLightbox: (item: MediaLightboxItem) => onOpenLightboxRef.current?.(item),
      onOpenExternal: (url: string) => {
        window.folioAPI?.openExternal?.(url);
      },
      onOpenRelativeLink: (resolvedPath: string, hash?: string) =>
        onOpenRelativeLinkRef.current?.(resolvedPath, hash),
    }),
    []
  );

  const fmtShortcut = (id: EditorShortcutActionId) =>
    formatShortcutForDisplay(resolvedShortcuts[id], isMac);

  const runInsertCommand = (commandId: EditorShortcutActionId) => {
    const view = viewRef.current;
    if (!view) return;
    const prevDoc = view.state.doc.toString();
    const { from, to } = view.state.selection.main;
    const result = applySourceInsertCommand(
      prevDoc,
      from,
      to,
      commandId,
      insertLabelsRef.current
    );
    const change = computeMinimalChange(prevDoc, result.text);
    view.dispatch({
      changes: change,
      selection: { anchor: result.selectionStart, head: result.selectionEnd },
      scrollIntoView: true,
    });
    view.focus();
  };

  const wrapSelection = (before: string, after: string, placeholder: string) => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const selected = view.state.sliceDoc(from, to) || placeholder;
    const insert = `${before}${selected}${after}`;
    const selStart = from + before.length;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: selStart, head: selStart + selected.length },
      scrollIntoView: true,
    });
    view.focus();
  };

  const toggleHeadingLevel = (level: 1 | 2 | 3) => {
    const view = viewRef.current;
    if (!view) return;
    const { from } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    const desired = `${'#'.repeat(level)} `;
    const existing = line.text.match(/^(#{1,6}[ \t]+)/);
    let nextLine: string;
    if (existing && existing[1].trim() === '#'.repeat(level)) {
      nextLine = line.text.slice(existing[0].length);
    } else if (existing) {
      nextLine = desired + line.text.slice(existing[0].length);
    } else {
      nextLine = desired + line.text;
    }
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: nextLine },
      selection: { anchor: line.from + nextLine.length },
      scrollIntoView: true,
    });
    view.focus();
  };

  const insertSavedImages = (
    saved: SavedEditorImage[],
    insertFrom?: number,
    insertTo?: number
  ) => {
    const view = viewRef.current;
    if (!view || saved.length === 0) return;
    const docLen = view.state.doc.length;
    const sel = view.state.selection.main;
    const from = Math.max(0, Math.min(insertFrom ?? sel.from, docLen));
    const to = Math.max(from, Math.min(insertTo ?? insertFrom ?? sel.to, docLen));
    const snippet = saved.map((img) => formatMarkdownImage(img.relativePath, img.alt)).join('\n');
    const before = from > 0 ? view.state.sliceDoc(Math.max(0, from - 1), from) : '';
    const lead = from > 0 && before !== '\n' ? '\n' : '';
    const insert = `${lead}${snippet}\n`;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
    });
    view.focus();
  };

  const applyExternalDocumentSync = (view: EditorView, normalized: string) => {
    const currentDoc = view.state.doc.toString();
    if (normalized === currentDoc) return;
    const change = computeMinimalChange(currentDoc, normalized);
    const prevSel = view.state.selection.main;
    const clampedAnchor = Math.min(prevSel.anchor, normalized.length);
    const clampedHead = Math.min(prevSel.head, normalized.length);
    view.dispatch({
      changes: change,
      selection: { anchor: clampedAnchor, head: clampedHead },
      annotations: [
        externalSyncAnnotation.of(true),
        Transaction.addToHistory.of(false),
      ],
    });
  };

  const buildHostExtensions = () => [
    cmPlaceholder(msgRef.current.editor.richPlaceholder),
    // Run customizable WP3 editor shortcuts ahead of CM6 defaultKeymap so user bindings always win.
    Prec.high(
      EditorView.domEventHandlers({
        keydown: (event) => {
          if (
            event.defaultPrevented ||
            event.isComposing ||
            event.keyCode === 229 ||
            isShortcutCaptureActive()
          ) {
            return false;
          }
          const actionId = matchShortcutEvent(
            event,
            shortcutsRef.current,
            isMacRef.current,
            true,
            'editor'
          );
          if (actionId && isEditorShortcutAction(actionId)) {
            event.preventDefault();
            event.stopPropagation();
            runInsertCommand(actionId);
            return true;
          }
          return false;
        },
      })
    ),
    keymap.of([
      {
        key: 'Mod-b',
        run: () => {
          wrapSelection('**', '**', msgRef.current.editor.boldPlaceholder);
          return true;
        },
      },
      {
        key: 'Mod-i',
        run: () => {
          wrapSelection('*', '*', msgRef.current.editor.italicPlaceholder);
          return true;
        },
      },
      {
        key: 'Mod-k',
        run: () => {
          wrapSelection('[', '](https://)', msgRef.current.editor.linkPlaceholder);
          return true;
        },
      },
      {
        // Ensure Mod+Shift+Z triggers Redo consistently on Windows as well as macOS/Linux
        key: 'Mod-Shift-z',
        run: redo,
      },
      indentWithTab,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    EditorView.domEventHandlers({
      mousedown: (event) => {
        // Ctrl/Cmd+Click on inline link text opens external or relative link cleanly
        if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false;
        const target = event.target as HTMLElement | null;
        const linkEl = target?.closest<HTMLElement>('.cm-lp-link[data-lp-href]');
        if (!linkEl) return false;
        const href = linkEl.getAttribute('data-lp-href') || '';
        if (!openLivePreviewLink(href, dirPathRef.current, widgetCallbacks)) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
      compositionend: (_event, view) => {
        const pendingExternal = deferredExternalValueRef.current;
        if (pendingExternal !== null) {
          deferredExternalValueRef.current = null;
          window.queueMicrotask(() => {
            if (!mountedRef.current || viewRef.current !== view || view.composing) return;
            applyExternalDocumentSync(view, pendingExternal);
          });
        }
        return false;
      },
      paste: (event, view) => {
        const saveFn = onSaveImagesRef.current;
        if (!saveFn) return false;
        const imageFiles = extractImageFilesFromDataTransfer(event.clipboardData);
        if (imageFiles.length === 0) return false;
        event.preventDefault();
        const originTabId = activeTabIdRef.current;
        const { from, to } = view.state.selection.main;
        void saveFn(imageFiles.map((file) => ({ file })))
          .then((saved) => {
            if (!mountedRef.current || activeTabIdRef.current !== originTabId) return;
            insertSavedImages(saved, from, to);
          })
          .catch(() => {});
        return true;
      },
      drop: (event, view) => {
        const saveFn = onSaveImagesRef.current;
        if (!saveFn) return false;
        const totalFiles = event.dataTransfer?.files?.length || 0;
        if (totalFiles === 0) return false;
        const imageFiles = extractImageFilesFromDataTransfer(event.dataTransfer);
        if (imageFiles.length === 0 || imageFiles.length !== totalFiles) return false;
        event.preventDefault();
        event.stopPropagation();
        onClearDragOverlayRef.current?.();
        const originTabId = activeTabIdRef.current;
        const dropPos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        const insertAt = dropPos ?? view.state.selection.main.from;
        void saveFn(imageFiles.map((file) => ({ file })))
          .then((saved) => {
            if (!mountedRef.current || activeTabIdRef.current !== originTabId) return;
            insertSavedImages(saved, insertAt, insertAt);
          })
          .catch(() => {});
        return true;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const findState = update.state.field(liveFindField);
        onFindMatchCountRef.current?.(findState.matches.length);
        const isExternalOnly = update.transactions.every((tr) =>
          tr.annotation(externalSyncAnnotation)
        );
        if (isExternalOnly) return;
        const nextMd = update.state.doc.toString();
        const pending = pendingEmittedRef.current;
        pending.push(nextMd);
        if (pending.length > MAX_PENDING_EMITTED) {
          pending.splice(0, pending.length - MAX_PENDING_EMITTED);
        }
        onChangeRef.current(activeTabIdRef.current, nextMd);
      }
    }),
    EditorView.contentAttributes.of({
      'aria-label': msgRef.current.editor.liveAria,
      spellcheck: 'false',
    }),
  ];

  const createExtensions = () => [
    history(),
    markdown(),
    syntaxHighlighting(liveHighlightStyle),
    EditorView.lineWrapping,
    createLivePreviewExtension({
      dirPath,
      language,
      mermaidTheme: theme,
      findQuery,
      findIndex,
      callbacks: widgetCallbacks,
    }),
    hostHooksCompartment.of(buildHostExtensions()),
    EditorState.allowMultipleSelections.of(true),
  ];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Expose synchronous cursor line & visual viewport offset so switching Live Preview -> Read/Split
  // keeps the exact edited position in view without forcing React re-renders on every cursor move.
  useEffect(() => {
    if (!cursorSnapshotGetterRef) return;
    const getter = (): LiveCursorSnapshot | null => {
      const view = viewRef.current;
      if (!view) return null;
      const head = view.state.selection.main.head;
      const lineObj = view.state.doc.lineAt(head);
      const line = lineObj.number - 1;
      let viewportOffsetY: number | null = null;
      const scroller = scrollerRef.current;
      if (scroller) {
        const coords = view.coordsAtPos(head);
        if (coords) {
          const scrollerRect = scroller.getBoundingClientRect();
          const relY = coords.top - scrollerRect.top;
          if (relY >= 0 && relY <= scrollerRect.height - 20) {
            viewportOffsetY = Math.round(relY);
          }
        }
      }
      return { tabId: activeTabIdRef.current, line, viewportOffsetY };
    };
    cursorSnapshotGetterRef.current = getter;
    return () => {
      if (cursorSnapshotGetterRef.current === getter) {
        cursorSnapshotGetterRef.current = null;
      }
    };
  }, [cursorSnapshotGetterRef]);

  // Mount a fresh EditorView per tabId so CM6 InputState (mouseSelection, IME, scrollTarget)
  // never leaks across tabs, while preserving per-tab undo history & cursor via liveTabStateCache.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const normalized = normalizeLf(value);
    const cached = liveTabStateCache.get(tabId);
    const currentConfig = {
      dirPath,
      language,
      mermaidTheme: theme,
      findQuery,
      findIndex,
      callbacks: widgetCallbacks,
    };

    let initialState: EditorState;
    if (cached && cached.markdown === normalized) {
      // Rebind dynamic host closures & live config so cached states survive pane unmounts cleanly.
      initialState = cached.state.update({
        effects: [
          hostHooksCompartment.reconfigure(buildHostExtensions()),
          setLivePreviewConfig.of(currentConfig),
        ],
      }).state;
    } else {
      initialState = EditorState.create({
        doc: normalized,
        extensions: createExtensions(),
      });
    }

    const view = new EditorView({
      state: initialState,
      parent: host,
    });
    viewRef.current = view;
    pendingEmittedRef.current = [];
    deferredExternalValueRef.current = null;

    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = cached && cached.markdown === normalized ? cached.scrollTop : 0;
    }

    return () => {
      saveLiveTabState(tabId, {
        state: view.state,
        scrollTop: scrollerRef.current?.scrollTop ?? 0,
        markdown: view.state.doc.toString(),
      });
      view.destroy();
      if (viewRef.current === view) {
        viewRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  // Sync external document updates (disk reload, conflict reload, Welcome language switch)
  // without clobbering in-flight typing, active IME composition, or CM6 undo history.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const normalized = normalizeLf(value);

    // Drop acknowledged React round-trips from our own CM6 emissions
    const pending = pendingEmittedRef.current;
    const matchIdx = pending.indexOf(normalized);
    if (matchIdx !== -1) {
      pending.splice(0, matchIdx + 1);
      return;
    }
    if (normalized === view.state.doc.toString()) {
      return;
    }
    if (view.composing) {
      deferredExternalValueRef.current = normalized;
      return;
    }
    deferredExternalValueRef.current = null;
    applyExternalDocumentSync(view, normalized);
  }, [value]);

  // Rebind localized placeholder & aria-label when UI language changes on an open tab
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: hostHooksCompartment.reconfigure(buildHostExtensions()),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  // Keep config (dirPath, language, mermaidTheme, findQuery, findIndex) synced without recreating state
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setLivePreviewConfig.of({
        dirPath,
        language,
        mermaidTheme: theme,
        findQuery,
        findIndex,
        callbacks: widgetCallbacks,
      }),
    });
    const findState = view.state.field(liveFindField);
    onFindMatchCountRef.current?.(findState.matches.length);

    const scrollKey = findQuery.trim() ? `${tabId}\0${findQuery}\0${findIndex}` : '';
    if (scrollKey && scrollKey !== lastFindScrollKeyRef.current && findState.activeMatch) {
      lastFindScrollKeyRef.current = scrollKey;
      view.dispatch({
        effects: EditorView.scrollIntoView(findState.activeMatch.from, { y: 'center' }),
      });
    } else if (!scrollKey) {
      lastFindScrollKeyRef.current = '';
    }
  }, [dirPath, language, theme, findQuery, findIndex, tabId, widgetCallbacks]);

  // Jump directly to a Markdown source line (Outline / Folder search / PinBoard)
  useEffect(() => {
    if (!scrollToLineRequest) return;
    if (scrollToLineRequest.tabId && scrollToLineRequest.tabId !== tabId) return;
    if (scrollToLineRequest.token === lastHandledScrollTokenRef.current) return;
    const view = viewRef.current;
    if (!view) return;

    lastHandledScrollTokenRef.current = scrollToLineRequest.token;
    const lineNo = Math.max(1, Math.min(scrollToLineRequest.line + 1, view.state.doc.lines));
    const line = view.state.doc.line(lineNo);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 48 }),
    });
    view.focus();
    onConsumeScrollToLineRef.current?.(scrollToLineRequest.token);
  }, [scrollToLineRequest, tabId]);

  const handleUndo = () => {
    const view = viewRef.current;
    if (!view) return;
    undo(view);
    view.focus();
  };

  const handleRedo = () => {
    const view = viewRef.current;
    if (!view) return;
    redo(view);
    view.focus();
  };

  const handlePickImageClick = async () => {
    if (!onPickImages) return;
    const originTabId = activeTabIdRef.current;
    const insertAt = viewRef.current?.state.selection.main.from;
    const saved = await onPickImages();
    if (!mountedRef.current || activeTabIdRef.current !== originTabId) return;
    insertSavedImages(saved, insertAt);
  };

  return (
    <section
      className="editor-pane live-preview-pane"
      data-width={contentWidth}
      aria-label={msg.editor.liveAria}
    >
      <div className="editor-toolbar">
        <div className="editor-toolbar-group">
          <button
            type="button"
            className="editor-tool-btn"
            onClick={handleUndo}
            title={msg.editor.undo}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={handleRedo}
            title={msg.editor.redo}
          >
            <Redo2 size={14} />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => toggleHeadingLevel(1)}
            title={msg.editor.h1}
          >
            <Heading1 size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => toggleHeadingLevel(2)}
            title={msg.editor.h2}
          >
            <Heading2 size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => toggleHeadingLevel(3)}
            title={msg.editor.h3}
          >
            <Heading3 size={14} />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => wrapSelection('**', '**', msg.editor.boldPlaceholder)}
            title={msg.editor.bold}
          >
            <Bold size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => wrapSelection('*', '*', msg.editor.italicPlaceholder)}
            title={msg.editor.italic}
          >
            <Italic size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => wrapSelection('`', '`', 'code')}
            title={msg.editor.inlineCode}
          >
            <Code size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => wrapSelection('[', '](https://)', msg.editor.linkPlaceholder)}
            title={msg.editor.insertLink}
          >
            <Link2 size={14} />
          </button>
          {onPickImages && (
            <button
              type="button"
              className="editor-tool-btn"
              data-action="insert-image"
              onClick={handlePickImageClick}
              title={msg.editor.insertImage}
            >
              <ImagePlus size={14} />
            </button>
          )}

          <div className="toolbar-sep" />

          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => runInsertCommand('editor.insertBlockquote')}
            title={`${msg.editor.blockquote} (${fmtShortcut('editor.insertBlockquote')})`}
          >
            <Quote size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            data-action="insert-callout"
            onClick={() => runInsertCommand('editor.insertCallout')}
            title={`${msg.editor.callout} (${fmtShortcut('editor.insertCallout')})`}
          >
            <Info size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => runInsertCommand('editor.insertBulletList')}
            title={`${msg.editor.bulletList} (${fmtShortcut('editor.insertBulletList')})`}
          >
            <List size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => runInsertCommand('editor.insertOrderedList')}
            title={`${msg.editor.orderedList} (${fmtShortcut('editor.insertOrderedList')})`}
          >
            <ListOrdered size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => runInsertCommand('editor.insertTaskList')}
            title={`${msg.editor.taskList} (${fmtShortcut('editor.insertTaskList')})`}
          >
            <CheckSquare size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => runInsertCommand('editor.insertCodeBlock')}
            title={`${msg.editor.codeBlock} (${fmtShortcut('editor.insertCodeBlock')})`}
          >
            <FileCode size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => runInsertCommand('editor.insertDivider')}
            title={`${msg.editor.hr} (${fmtShortcut('editor.insertDivider')})`}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => runInsertCommand('editor.insertTable')}
            title={`${msg.editor.insertTable} (${fmtShortcut('editor.insertTable')})`}
          >
            <TableIcon size={14} />
          </button>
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

      <div
        ref={scrollerRef}
        className="live-preview-scroll"
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const scroller = scrollerRef.current;
          const host = hostRef.current;
          const view = viewRef.current;
          if (!scroller || !host || !view) return;
          if (e.target !== scroller && e.target !== containerRef.current) return;
          // Ignore clicks on the vertical scrollbar track
          const scrollerRect = scroller.getBoundingClientRect();
          if (e.clientX >= scrollerRect.left + scroller.clientWidth) return;

          e.preventDefault();
          const hostRect = host.getBoundingClientRect();
          if (e.clientY > hostRect.bottom) {
            view.dispatch({ selection: { anchor: view.state.doc.length } });
            view.focus();
            return;
          }
          const clampedX = Math.max(hostRect.left + 2, Math.min(e.clientX, hostRect.right - 2));
          const pos = view.posAtCoords({ x: clampedX, y: e.clientY });
          if (pos !== null) {
            view.dispatch({ selection: { anchor: pos } });
          }
          view.focus();
        }}
      >
        <div
          ref={containerRef}
          className="preview-container live-preview-container"
          style={{ '--reading-size': `${fontSize}px` } as React.CSSProperties}
        >
          <div ref={hostRef} className="live-editor-cm" />
        </div>
      </div>
    </section>
  );
};

export default LivePreviewPane;
