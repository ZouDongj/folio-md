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

interface EditorPaneProps {
  language: Language;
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

  // In pure Source Edit mode (solo=true), provide full Ctrl+F match count & jump-to-selection
  const findMatches = useMemo(() => {
    if (!solo) return [] as Array<{ start: number; end: number }>;
    const q = findQuery.trim().toLowerCase();
    if (!q) return [] as Array<{ start: number; end: number }>;
    const lower = value.toLowerCase();
    const hits: Array<{ start: number; end: number }> = [];
    let pos = lower.indexOf(q);
    while (pos !== -1) {
      hits.push({ start: pos, end: pos + q.length });
      pos = lower.indexOf(q, pos + q.length);
    }
    return hits;
  }, [solo, value, findQuery]);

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
    const lineNum = value.slice(0, hit.start).split('\n').length - 1;
    const lineHeight = parseFloat(window.getComputedStyle(el).lineHeight) || 24;
    const targetTop = Math.max(0, lineNum * lineHeight - el.clientHeight * 0.4);
    el.scrollTop = targetTop;
  }, [solo, findMatches, findIndex, value]);

  const wrapSelection = (before: string, after = '', placeholder = '') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = value.slice(start, end) || placeholder;
    const next = value.slice(0, start) + before + selected + after + value.slice(end);
    onChange(next);

    requestAnimationFrame(() => {
      el.focus();
      const selStart = start + before.length;
      const selEnd = selStart + selected.length;
      el.setSelectionRange(selStart, selEnd);
    });
  };

  const prefixLine = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const next = value.slice(0, lineStart) + prefix + value.slice(lineStart);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = value.slice(0, start) + '  ' + value.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        el.setSelectionRange(start + 2, start + 2);
      });
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === 'b') {
        e.preventDefault();
        wrapSelection('**', '**', msg.editor.boldPlaceholder);
      } else if (k === 'i') {
        e.preventDefault();
        wrapSelection('*', '*', msg.editor.italicPlaceholder);
      } else if (k === 'k') {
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
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onScroll={handleScroll}
        placeholder={msg.editor.sourcePlaceholder}
      />
    </section>
  );
};
