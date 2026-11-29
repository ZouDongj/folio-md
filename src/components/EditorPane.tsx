import React, { useEffect, useMemo, useRef } from 'react';
import {
  Bold,
  CheckSquare,
  Code,
  FileCode,
  GitBranch,
  Heading1,
  Heading2,
  Italic,
  Link2,
  Quote,
  Sigma,
  Table,
} from 'lucide-react';
import { getMessages } from '../lib/i18n';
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
}

const MAX_SOURCE_HISTORY = 120;
const sourceHistoryCache = new Map<string, SourceHistoryState>();

export function clearSourceEditorTabState(tabId: string): void {
  sourceHistoryCache.delete(tabId);
}

interface EditorPaneProps {
  language: Language;
  tabId: string;
  value: string;
  solo: boolean;
  editorMode?: EditorMode;
  findQuery?: string;
  findIndex?: number;
  onFindMatchCount?: (count: number) => void;
  onChangeEditorMode?: (mode: EditorMode) => void;
  onChange: (next: string) => void;
  onScrollRatio?: (ratio: number) => void;
}

export const EditorPane: React.FC<EditorPaneProps> = ({
  language,
  tabId,
  value,
  solo,
  editorMode,
  findQuery = '',
  findIndex = 0,
  onFindMatchCount,
  onChangeEditorMode,
  onChange,
  onScrollRatio,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const msg = getMessages(language);
  // Always work on LF-normalized text so textarea selectionStart/selectionEnd never drift on CRLF files
  const normalizedValue = useMemo(() => value.replace(/\r\n/g, '\n'), [value]);

  const getOrInitHistory = (currentText: string): SourceHistoryState => {
    let entry = sourceHistoryCache.get(tabId);
    if (!entry) {
      entry = {
        stack: [{ text: currentText, start: currentText.length, end: currentText.length }],
        index: 0,
        lastPushAt: 0,
      };
      sourceHistoryCache.set(tabId, entry);
    } else if (entry.stack[entry.index]?.text !== currentText) {
      // External reload or edit from WYSIWYG changed content — push new baseline
      const nextStack = entry.stack.slice(0, entry.index + 1);
      nextStack.push({ text: currentText, start: currentText.length, end: currentText.length });
      if (nextStack.length > MAX_SOURCE_HISTORY) nextStack.shift();
      entry.stack = nextStack;
      entry.index = nextStack.length - 1;
      entry.lastPushAt = 0;
    }
    return entry;
  };

  const commitChange = (nextText: string, selStart: number, selEnd: number, forceBoundary = false) => {
    const entry = getOrInitHistory(normalizedValue);
    const now = Date.now();
    const shouldCoalesce =
      !forceBoundary &&
      entry.index > 0 &&
      now - entry.lastPushAt < 500 &&
      Math.abs(nextText.length - entry.stack[entry.index].text.length) === 1;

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
    onChange(nextText);
  };

  const applyUndoRedo = (direction: -1 | 1): boolean => {
    const entry = getOrInitHistory(normalizedValue);
    const nextIdx = entry.index + direction;
    if (nextIdx < 0 || nextIdx >= entry.stack.length) return false;
    entry.index = nextIdx;
    entry.lastPushAt = 0;
    const snap = entry.stack[nextIdx];
    onChange(snap.text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(snap.start, snap.end);
      }
    });
    return true;
  };

  useEffect(() => {
    getOrInitHistory(normalizedValue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, normalizedValue]);

  // In pure Source Edit mode (solo=true), provide full Ctrl+F match count & jump-to-selection
  const findMatches = useMemo(() => {
    if (!solo) return [] as Array<{ start: number; end: number }>;
    const q = findQuery.trim().toLowerCase();
    if (!q) return [] as Array<{ start: number; end: number }>;
    const lower = normalizedValue.toLowerCase();
    const hits: Array<{ start: number; end: number }> = [];
    let pos = lower.indexOf(q);
    while (pos !== -1) {
      hits.push({ start: pos, end: pos + q.length });
      pos = lower.indexOf(q, pos + q.length);
    }
    return hits;
  }, [solo, normalizedValue, findQuery]);

  useEffect(() => {
    if (!solo || !onFindMatchCount) return;
    onFindMatchCount(findMatches.length);
  }, [solo, findMatches.length, onFindMatchCount]);

  useEffect(() => {
    if (!solo || findMatches.length === 0) return;
    const el = textareaRef.current;
    if (!el) return;
    const idx = Math.max(0, Math.min(findIndex, findMatches.length - 1));
    const hit = findMatches[idx];
    el.setSelectionRange(hit.start, hit.end);

    // Scroll matched line roughly to vertical center without stealing focus from FindBar
    const lineNum = normalizedValue.slice(0, hit.start).split('\n').length - 1;
    const lineHeight = parseFloat(window.getComputedStyle(el).lineHeight) || 24;
    const targetTop = Math.max(0, lineNum * lineHeight - el.clientHeight * 0.4);
    el.scrollTop = targetTop;
  }, [solo, findMatches, findIndex, normalizedValue]);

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
    commitChange(next, selStart, selEnd, true);

    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(selStart, selEnd);
    });
  };

  const prefixLine = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const current = el.value;
    const start = el.selectionStart;
    const lineStart = current.lastIndexOf('\n', start - 1) + 1;
    const next = current.slice(0, lineStart) + prefix + current.slice(lineStart);
    const nextPos = start + prefix.length;
    commitChange(next, nextPos, nextPos, true);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextPos, nextPos);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (e.key === 'Tab') {
      e.preventDefault();
      const current = el.value;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = current.slice(0, start) + '  ' + current.slice(end);
      commitChange(next, start + 2, start + 2, true);
      requestAnimationFrame(() => {
        el.setSelectionRange(start + 2, start + 2);
      });
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey) {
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

  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (!onScrollRatio) return;
    const el = e.currentTarget;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll > 0) {
      onScrollRatio(el.scrollTop / maxScroll);
    }
  };

  return (
    <section className={`editor-pane ${solo ? 'solo' : ''}`} aria-label={msg.editor.sourceAria}>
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
          <div className="toolbar-sep" />
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => prefixLine('> ')}
            title={msg.editor.blockquote}
          >
            <Quote size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => prefixLine('- [ ] ')}
            title={msg.editor.taskList}
          >
            <CheckSquare size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => wrapSelection('\n```typescript\n', '\n```\n', msg.editor.codePlaceholder)}
            title={msg.editor.codeBlock}
          >
            <FileCode size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() =>
              wrapSelection(
                `\n| ${msg.editor.tableCol1} | ${msg.editor.tableCol2} | ${msg.editor.tableCol3} |\n| :--- | :--- | :--- |\n| `,
                ` | ${msg.editor.tableCell} | ${msg.editor.tableCell} |\n`,
                msg.editor.tableCell
              )
            }
            title={msg.editor.insertTable}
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
        onChange={(e) => commitChange(e.target.value, e.target.selectionStart, e.target.selectionEnd)}
        onKeyDown={handleKeyDown}
        onScroll={handleScroll}
        placeholder={msg.editor.sourcePlaceholder}
      />
    </section>
  );
};
