import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bold,
  CheckSquare,
  Code,
  FileCode,
  GitBranch,
  Heading1,
  Heading2,
  ImagePlus,
  Info,
  Italic,
  Link2,
  Quote,
  Sigma,
  Table,
} from 'lucide-react';
import { applySourceInsertCommand, type EditorInsertLabels } from '../lib/editorCommands';
import {
  extractImageFilesFromDataTransfer,
  formatMarkdownImage,
  type EditorImageInput,
  type SavedEditorImage,
} from '../lib/editorImages';
import { getMessages } from '../lib/i18n';
import {
  formatShortcutForDisplay,
  isEditorShortcutAction,
  isShortcutCaptureActive,
  matchShortcutEvent,
  resolveShortcutBindings,
  type EditorShortcutActionId,
  type ResolvedShortcutBindings,
} from '../lib/shortcuts';
import type { EditorMode, Language } from '../types';

interface SourceSnapshot {
  text: string;
  start: number;
  end: number;
}

interface SourceHistoryState {
  stack: SourceSnapshot[];
  index: number;
  lastPushAt: number;
  lastDelta: number;
}

const MAX_SOURCE_HISTORY = 120;
const sourceHistoryCache = new Map<string, SourceHistoryState>();

export function clearSourceEditorTabState(tabId: string): void {
  sourceHistoryCache.delete(tabId);
}

interface EditorPaneProps {
  language: Language;
  isMac?: boolean;
  shortcuts?: ResolvedShortcutBindings;
  tabId: string;
  value: string;
  solo: boolean;
  editorMode?: EditorMode;
  findQuery?: string;
  findIndex?: number;
  scrollToLineRequest?: { tabId?: string; line: number; token: number } | null;
  onConsumeScrollToLine?: (token: number) => void;
  onFindMatchCount?: (count: number) => void;
  onChangeEditorMode?: (mode: EditorMode) => void;
  onChange: (next: string) => void;
  onScrollRatio?: (ratio: number) => void;
  onSaveImages?: (inputs: EditorImageInput[]) => Promise<SavedEditorImage[]>;
  onPickImages?: () => Promise<SavedEditorImage[]>;
  onClearDragOverlay?: () => void;
}

/**
 * Measures the exact pixel Y-offset of `charOffset` inside a word-wrapped <textarea>
 * by rendering the prefix text inside an off-screen mirror element with identical metrics.
 */
function measureTextareaOffsetTop(el: HTMLTextAreaElement, charOffset: number): number {
  const cs = window.getComputedStyle(el);
  const mirror = document.createElement('div');
  mirror.style.position = 'fixed';
  mirror.style.top = '-99999px';
  mirror.style.left = '-99999px';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.wordWrap = 'break-word';
  mirror.style.overflowWrap = 'break-word';
  mirror.style.boxSizing = 'border-box';
  mirror.style.width = `${el.clientWidth}px`;
  mirror.style.fontFamily = cs.fontFamily;
  mirror.style.fontSize = cs.fontSize;
  mirror.style.fontWeight = cs.fontWeight;
  mirror.style.lineHeight = cs.lineHeight;
  mirror.style.letterSpacing = cs.letterSpacing;
  mirror.style.tabSize = cs.tabSize;
  mirror.style.paddingTop = cs.paddingTop;
  mirror.style.paddingRight = cs.paddingRight;
  mirror.style.paddingBottom = '0px';
  mirror.style.paddingLeft = cs.paddingLeft;

  const prefix = el.value.slice(0, charOffset);
  mirror.textContent = prefix;
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  try {
    return Math.max(0, marker.offsetTop - (parseFloat(cs.paddingTop) || 0));
  } finally {
    mirror.remove();
  }
}

export const EditorPane: React.FC<EditorPaneProps> = ({
  language,
  isMac = false,
  shortcuts,
  tabId,
  value,
  solo,
  editorMode,
  findQuery = '',
  findIndex = 0,
  scrollToLineRequest = null,
  onConsumeScrollToLine,
  onFindMatchCount,
  onChangeEditorMode,
  onChange,
  onScrollRatio,
  onSaveImages,
  onPickImages,
  onClearDragOverlay,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingSelectionRef = useRef<{ start: number; end: number; focus?: boolean } | null>(null);
  const [selectionReqTick, setSelectionReqTick] = useState(0);
  const scheduleSelection = (start: number, end: number, focus = false) => {
    pendingSelectionRef.current = { start, end, focus };
    setSelectionReqTick((t) => t + 1);
  };
  const suppressScrollSyncUntilRef = useRef<number>(0);
  const lastHandledScrollTokenRef = useRef<number>(0);
  const isComposingRef = useRef<boolean>(false);
  const activeTabIdRef = useRef<string>(tabId);
  activeTabIdRef.current = tabId;
  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const msg = getMessages(language);
  // Always work on LF-normalized text so textarea selectionStart/selectionEnd never drift on CRLF files
  const normalizedValue = useMemo(() => value.replace(/\r\n/g, '\n'), [value]);
  const normalizedValueRef = useRef<string>(normalizedValue);
  normalizedValueRef.current = normalizedValue;

  const getOrInitHistory = (currentText: string): SourceHistoryState => {
    let entry = sourceHistoryCache.get(tabId);
    if (!entry) {
      entry = {
        stack: [{ text: currentText, start: 0, end: 0 }],
        index: 0,
        lastPushAt: 0,
        lastDelta: 0,
      };
      sourceHistoryCache.set(tabId, entry);
    } else if (entry.stack[entry.index]?.text !== currentText) {
      // External reload or edit from WYSIWYG changed content — push new baseline
      const nextStack = entry.stack.slice(0, entry.index + 1);
      const cursor = Math.min(textareaRef.current?.selectionStart ?? 0, currentText.length);
      nextStack.push({ text: currentText, start: cursor, end: cursor });
      if (nextStack.length > MAX_SOURCE_HISTORY) nextStack.shift();
      entry.stack = nextStack;
      entry.index = nextStack.length - 1;
      entry.lastPushAt = 0;
      entry.lastDelta = 0;
    }
    return entry;
  };

  const commitChange = (nextText: string, selStart: number, selEnd: number, forceBoundary = false) => {
    const entry = getOrInitHistory(normalizedValueRef.current);
    const now = Date.now();
    const prevSnap = entry.stack[entry.index];
    const delta = nextText.length - prevSnap.text.length;
    const isAdjacentSingleEdit =
      selStart === selEnd &&
      prevSnap.start === prevSnap.end &&
      ((delta === 1 && entry.lastDelta === 1 && selStart === prevSnap.start + 1) ||
        (delta === -1 && entry.lastDelta === -1 && selStart === prevSnap.start - 1));
    const shouldCoalesce =
      !forceBoundary &&
      entry.index > 0 &&
      now - entry.lastPushAt < 500 &&
      isAdjacentSingleEdit;

    if (shouldCoalesce) {
      entry.stack[entry.index] = { text: nextText, start: selStart, end: selEnd };
    } else {
      const nextStack = entry.stack.slice(0, entry.index + 1);
      nextStack.push({ text: nextText, start: selStart, end: selEnd });
      if (nextStack.length > MAX_SOURCE_HISTORY) nextStack.shift();
      entry.stack = nextStack;
      entry.index = nextStack.length - 1;
    }
    entry.lastPushAt = now;
    entry.lastDelta = forceBoundary ? 0 : delta;
    onChange(nextText);
  };

  const commitCompositionEnd = (nextText: string, selStart: number, selEnd: number) => {
    let entry = sourceHistoryCache.get(tabId);
    if (!entry) {
      entry = {
        stack: [{ text: nextText, start: selStart, end: selEnd }],
        index: 0,
        lastPushAt: 0,
        lastDelta: 0,
      };
      sourceHistoryCache.set(tabId, entry);
    } else if (entry.stack[entry.index]?.text !== nextText) {
      const nextStack = entry.stack.slice(0, entry.index + 1);
      nextStack.push({ text: nextText, start: selStart, end: selEnd });
      if (nextStack.length > MAX_SOURCE_HISTORY) nextStack.shift();
      entry.stack = nextStack;
      entry.index = nextStack.length - 1;
      entry.lastPushAt = 0;
      entry.lastDelta = 0;
    }
    if (nextText !== normalizedValue) {
      onChange(nextText);
    }
  };

  const applyUndoRedo = (direction: -1 | 1): boolean => {
    const entry = getOrInitHistory(normalizedValue);
    const nextIdx = entry.index + direction;
    if (nextIdx < 0 || nextIdx >= entry.stack.length) return false;
    entry.index = nextIdx;
    entry.lastPushAt = 0;
    entry.lastDelta = 0;
    const snap = entry.stack[nextIdx];
    scheduleSelection(snap.start, snap.end, true);
    onChange(snap.text);
    return true;
  };

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current;
    if (!pending) return;
    pendingSelectionRef.current = null;
    const el = textareaRef.current;
    if (!el) return;
    if (pending.focus) el.focus();
    const len = el.value.length;
    const start = Math.max(0, Math.min(pending.start, len));
    const end = Math.max(start, Math.min(pending.end, len));
    el.setSelectionRange(start, end);
  }, [normalizedValue, selectionReqTick]);

  useEffect(() => {
    isComposingRef.current = false;
    pendingSelectionRef.current = null;
  }, [tabId]);

  useEffect(() => {
    if (isComposingRef.current) return;
    getOrInitHistory(normalizedValue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, normalizedValue]);

  // In pure Source Edit mode (solo=true), provide full Ctrl+F match count & jump-to-selection.
  // Use an escaped case-insensitive RegExp directly on normalizedValue so Unicode length-expanding
  // characters (e.g. Turkish U+0130) never shift or drop match offsets.
  const findMatches = useMemo(() => {
    if (!solo) return [] as Array<{ start: number; end: number }>;
    const q = findQuery.trim();
    if (!q) return [] as Array<{ start: number; end: number }>;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    const hits: Array<{ start: number; end: number }> = [];
    let match: RegExpExecArray | null;
    while ((match = re.exec(normalizedValue)) !== null) {
      if (match[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      hits.push({ start: match.index, end: match.index + match[0].length });
    }
    return hits;
  }, [solo, normalizedValue, findQuery]);

  const findMatchesRef = useRef(findMatches);
  findMatchesRef.current = findMatches;

  useEffect(() => {
    if (!solo || !onFindMatchCount) return;
    onFindMatchCount(findMatches.length);
  }, [solo, findMatches.length, onFindMatchCount]);

  // Only jump selection/scroll when the active query, index, tab, or solo mode changes —
  // never while the user is actively focused and typing in the textarea (including when findIndex clamps).
  useEffect(() => {
    const matches = findMatchesRef.current;
    if (!solo || matches.length === 0 || isComposingRef.current) return;
    const el = textareaRef.current;
    if (!el || document.activeElement === el) return;
    const idx = Math.max(0, Math.min(findIndex, matches.length - 1));
    const hit = matches[idx];
    el.setSelectionRange(hit.start, hit.end);

    const offsetTop = measureTextareaOffsetTop(el, hit.start);
    el.scrollTop = Math.max(0, offsetTop - el.clientHeight * 0.4);
  }, [solo, tabId, findQuery, findIndex]);

  const wrapSelection = (before: string, after = '', placeholder = '') => {
    const el = textareaRef.current;
    if (!el) return;
    const current = el.value;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = current.slice(start, end) || placeholder;
    const next = current.slice(0, start) + before + selected + after + current.slice(end);
    const selStart = start + before.length;
    const selEnd = selStart + selected.length;
    scheduleSelection(selStart, selEnd, true);
    commitChange(next, selStart, selEnd, true);
  };

  const lineStartOf = (text: string, offset: number): number =>
    offset <= 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1;

  const prefixLine = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const current = el.value;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const blockStart = lineStartOf(current, start);
    const effectiveEnd = end > start && current[end - 1] === '\n' ? end - 1 : end;
    const blockEndRaw = current.indexOf('\n', effectiveEnd);
    const blockEnd = blockEndRaw === -1 ? current.length : blockEndRaw;
    const lines = current.slice(blockStart, blockEnd).split('\n');
    const updated = lines.map((line) => prefix + line).join('\n');
    const next = current.slice(0, blockStart) + updated + current.slice(blockEnd);
    const nextStart = start + prefix.length;
    const nextEnd = end === start ? nextStart : end + prefix.length * lines.length;
    scheduleSelection(nextStart, nextEnd, true);
    commitChange(next, nextStart, nextEnd, true);
  };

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

  const fmtShortcut = (id: EditorShortcutActionId) =>
    formatShortcutForDisplay(resolvedShortcuts[id], isMac);

  const runInsertCommand = (commandId: EditorShortcutActionId) => {
    const el = textareaRef.current;
    if (!el) return;
    const result = applySourceInsertCommand(
      el.value,
      el.selectionStart,
      el.selectionEnd,
      commandId,
      insertLabels
    );
    scheduleSelection(result.selectionStart, result.selectionEnd, true);
    commitChange(result.text, result.selectionStart, result.selectionEnd, true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      isComposingRef.current ||
      e.keyCode === 229 ||
      isShortcutCaptureActive()
    ) {
      return;
    }

    const editorAction = matchShortcutEvent(e.nativeEvent, resolvedShortcuts, isMac, true, 'editor');
    if (editorAction && isEditorShortcutAction(editorAction)) {
      e.preventDefault();
      e.stopPropagation();
      runInsertCommand(editorAction);
      return;
    }

    const el = e.currentTarget;
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const current = el.value;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const selected = current.slice(start, end);
      const lineStart = lineStartOf(current, start);
      const beforeSelectionOnLine = current.slice(lineStart, start);
      const isBlockMode =
        e.shiftKey ||
        (start !== end && (selected.includes('\n') || /^[ \t]*$/.test(beforeSelectionOnLine)));

      if (!isBlockMode) {
        const next = current.slice(0, start) + '  ' + current.slice(end);
        scheduleSelection(start + 2, start + 2);
        commitChange(next, start + 2, start + 2, true);
        return;
      }

      const effectiveEnd = end > start && current[end - 1] === '\n' ? end - 1 : end;
      const blockEndRaw = current.indexOf('\n', effectiveEnd);
      const blockEnd = blockEndRaw === -1 ? current.length : blockEndRaw;
      const lines = current.slice(lineStart, blockEnd).split('\n');

      if (!e.shiftKey) {
        const indented = lines.map((line) => '  ' + line).join('\n');
        const next = current.slice(0, lineStart) + indented + current.slice(blockEnd);
        const nextStart = start + 2;
        const nextEnd = end + 2 * lines.length;
        scheduleSelection(nextStart, nextEnd);
        commitChange(next, nextStart, nextEnd, true);
      } else {
        let removedFirst = 0;
        let totalRemoved = 0;
        const outdented = lines.map((line, idx) => {
          const match = line.match(/^(?:\t| {1,2})/);
          if (!match) return line;
          const removed = match[0].length;
          if (idx === 0) removedFirst = removed;
          totalRemoved += removed;
          return line.slice(removed);
        });
        if (totalRemoved === 0) return;
        const next = current.slice(0, lineStart) + outdented.join('\n') + current.slice(blockEnd);
        const nextStart = Math.max(lineStart, start - removedFirst);
        // Track the start offset of the last affected line so outdenting a selection that ends
        // inside the last line's leading whitespace never pulls selectionEnd backward across `\n`.
        let newLastLineStart = lineStart;
        for (let i = 0; i < outdented.length - 1; i++) {
          newLastLineStart += outdented[i].length + 1;
        }
        const shiftedEnd = Math.min(next.length, end - totalRemoved);
        const nextEnd =
          end === start
            ? nextStart
            : end > blockEnd
              ? Math.max(nextStart, shiftedEnd)
              : Math.max(nextStart, newLastLineStart, shiftedEnd);
        scheduleSelection(nextStart, nextEnd);
        commitChange(next, nextStart, nextEnd, true);
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        applyUndoRedo(-1);
      } else if ((k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey)) {
        e.preventDefault();
        applyUndoRedo(1);
      } else if (!e.shiftKey && k === 'b') {
        e.preventDefault();
        wrapSelection('**', '**', msg.editor.boldPlaceholder);
      } else if (!e.shiftKey && k === 'i') {
        e.preventDefault();
        wrapSelection('*', '*', msg.editor.italicPlaceholder);
      } else if (!e.shiftKey && k === 'k') {
        e.preventDefault();
        wrapSelection('[', '](https://)', msg.editor.linkPlaceholder);
      }
    }
  };

  // Jump & scroll smoothly to an exact Markdown source line when clicking an outline heading
  useEffect(() => {
    if (!scrollToLineRequest) return;
    if (scrollToLineRequest.tabId && scrollToLineRequest.tabId !== tabId) return;
    if (scrollToLineRequest.token === lastHandledScrollTokenRef.current) return;
    const el = textareaRef.current;
    if (!el) return;

    lastHandledScrollTokenRef.current = scrollToLineRequest.token;
    const targetLine = Math.max(0, scrollToLineRequest.line);
    const lines = normalizedValue.split('\n');
    let charOffset = 0;
    for (let i = 0; i < Math.min(targetLine, lines.length); i++) {
      charOffset += lines[i].length + 1;
    }
    charOffset = Math.min(charOffset, normalizedValue.length);

    const applyJump = () => {
      const ta = textareaRef.current;
      if (!ta) return;
      const offsetTop = measureTextareaOffsetTop(ta, charOffset);
      // Suppress reverse scroll-sync bounce so programmatic outline jump doesn't fight preview scrollIntoView
      suppressScrollSyncUntilRef.current = Date.now() + 320;
      ta.setSelectionRange(charOffset, charOffset);
      ta.scrollTop = Math.max(0, offsetTop - 20);
    };

    applyJump();
    const rafId = requestAnimationFrame(() => {
      applyJump();
      onConsumeScrollToLine?.(scrollToLineRequest.token);
    });
    return () => cancelAnimationFrame(rafId);
  }, [scrollToLineRequest, normalizedValue, tabId, onConsumeScrollToLine]);

  const insertMarkdownImages = (
    images: SavedEditorImage[],
    selStart?: number,
    selEnd?: number
  ) => {
    if (images.length === 0) return;
    const el = textareaRef.current;
    const current = el ? el.value : normalizedValue;
    const start = Math.max(
      0,
      Math.min(selStart ?? el?.selectionStart ?? current.length, current.length)
    );
    const end = Math.max(
      start,
      Math.min(selEnd ?? el?.selectionEnd ?? start, current.length)
    );
    const snippet = images.map((img) => formatMarkdownImage(img.relativePath, img.alt)).join('\n');
    const next = current.slice(0, start) + snippet + current.slice(end);
    const nextPos = start + snippet.length;
    scheduleSelection(nextPos, nextPos, true);
    commitChange(next, nextPos, nextPos, true);
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onSaveImages) return;
    const imageFiles = extractImageFilesFromDataTransfer(e.clipboardData);
    if (imageFiles.length === 0) return;
    e.preventDefault();
    const originTabId = activeTabIdRef.current;
    const start = e.currentTarget.selectionStart;
    const end = e.currentTarget.selectionEnd;
    const saved = await onSaveImages(imageFiles.map((file) => ({ file })));
    if (!mountedRef.current || activeTabIdRef.current !== originTabId) return;
    insertMarkdownImages(saved, start, end);
  };

  const handleEditorDrop = async (e: React.DragEvent<HTMLElement>) => {
    if (!onSaveImages) return;
    const totalFiles = e.dataTransfer?.files?.length || 0;
    if (totalFiles === 0) return;
    const imageFiles = extractImageFilesFromDataTransfer(e.dataTransfer);
    if (imageFiles.length === 0 || imageFiles.length !== totalFiles) return;
    e.preventDefault();
    e.stopPropagation();
    onClearDragOverlay?.();
    const originTabId = activeTabIdRef.current;
    const ta = textareaRef.current;
    const start = ta?.selectionStart;
    const end = ta?.selectionEnd;
    const saved = await onSaveImages(imageFiles.map((file) => ({ file })));
    if (!mountedRef.current || activeTabIdRef.current !== originTabId) return;
    insertMarkdownImages(saved, start, end);
  };

  const handlePickImageClick = async () => {
    if (!onPickImages) return;
    const originTabId = activeTabIdRef.current;
    const ta = textareaRef.current;
    const start = ta?.selectionStart;
    const end = ta?.selectionEnd;
    const saved = await onPickImages();
    if (!mountedRef.current || activeTabIdRef.current !== originTabId) return;
    insertMarkdownImages(saved, start, end);
  };

  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (!onScrollRatio) return;
    if (Date.now() < suppressScrollSyncUntilRef.current) return;
    const el = e.currentTarget;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll > 0) {
      onScrollRatio(el.scrollTop / maxScroll);
    }
  };

  return (
    <section
      className={`editor-pane ${solo ? 'solo' : ''}`}
      aria-label={msg.editor.sourceAria}
      onDrop={handleEditorDrop}
    >
      <div className="editor-toolbar">
        <div className="editor-toolbar-group">
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => prefixLine('# ')}
            title={msg.editor.h1}
          >
            <Heading1 size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => prefixLine('## ')}
            title={msg.editor.h2}
          >
            <Heading2 size={14} />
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
            onClick={() => runInsertCommand('editor.insertTable')}
            title={`${msg.editor.insertTable} (${fmtShortcut('editor.insertTable')})`}
          >
            <Table size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => wrapSelection('\n$$\n', '\n$$\n', 'E = mc^2')}
            title={msg.editor.insertMath}
          >
            <Sigma size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() =>
              wrapSelection(
                `\n\`\`\`mermaid\nflowchart LR\n    A[${msg.editor.mermaidStart}] --> B[${msg.editor.mermaidProcess}] --> C[${msg.editor.mermaidDone}]\n\`\`\`\n`,
                ''
              )
            }
            title={msg.editor.insertMermaid}
          >
            <GitBranch size={14} />
          </button>
        </div>

        {solo && onChangeEditorMode && (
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
        )}
      </div>

      <textarea
        ref={textareaRef}
        className="editor-textarea"
        spellCheck={false}
        value={normalizedValue}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          isComposingRef.current = false;
          commitCompositionEnd(e.currentTarget.value, e.currentTarget.selectionStart, e.currentTarget.selectionEnd);
        }}
        onChange={(e) => {
          if (isComposingRef.current) {
            onChange(e.target.value);
            return;
          }
          commitChange(e.target.value, e.target.selectionStart, e.target.selectionEnd);
        }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onScroll={handleScroll}
        onMouseDown={() => {
          pendingSelectionRef.current = null;
        }}
        onSelect={() => {
          pendingSelectionRef.current = null;
        }}
        onBlur={() => {
          pendingSelectionRef.current = null;
        }}
        placeholder={msg.editor.sourcePlaceholder}
      />
    </section>
  );
};
