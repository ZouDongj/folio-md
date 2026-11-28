import React, { useRef } from 'react';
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

import type { EditorMode } from '../types';

interface EditorPaneProps {
  value: string;
  solo: boolean;
  editorMode?: EditorMode;
  onChangeEditorMode?: (mode: EditorMode) => void;
  onChange: (next: string) => void;
  onScrollRatio?: (ratio: number) => void;
}

export const EditorPane: React.FC<EditorPaneProps> = ({
  value,
  solo,
  editorMode,
  onChangeEditorMode,
  onChange,
  onScrollRatio,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
        wrapSelection('**', '**', '加粗文字');
      } else if (k === 'i') {
        e.preventDefault();
        wrapSelection('*', '*', '斜体文字');
      } else if (k === 'k') {
        e.preventDefault();
        wrapSelection('[', '](https://)', '链接文字');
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
    <section className={`editor-pane ${solo ? 'solo' : ''}`} aria-label="Markdown 编辑器">
      <div className="editor-toolbar">
        <div className="editor-toolbar-group">
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => prefixLine('# ')}
            title="一级标题"
          >
            <Heading1 size={14} />
          </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => prefixLine('## ')}
          title="二级标题"
        >
          <Heading2 size={14} />
        </button>
        <div className="toolbar-sep" />
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => wrapSelection('**', '**', '加粗文字')}
          title="粗体 (Ctrl+B)"
        >
          <Bold size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => wrapSelection('*', '*', '斜体文字')}
          title="斜体 (Ctrl+I)"
        >
          <Italic size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => wrapSelection('`', '`', 'code')}
          title="行内代码"
        >
          <Code size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => wrapSelection('[', '](https://)', '链接描述')}
          title="插入链接 (Ctrl+K)"
        >
          <Link2 size={14} />
        </button>
        <div className="toolbar-sep" />
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => prefixLine('> ')}
          title="引用块"
        >
          <Quote size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => prefixLine('- [ ] ')}
          title="任务清单"
        >
          <CheckSquare size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => wrapSelection('\n```typescript\n', '\n```\n', '// 代码内容')}
          title="代码块"
        >
          <FileCode size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() =>
            wrapSelection(
              '\n| 列 1 | 列 2 | 列 3 |\n| :--- | :--- | :--- |\n| ',
              ' | 内容 | 内容 |\n',
              '内容'
            )
          }
          title="插入表格"
        >
          <Table size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() => wrapSelection('\n$$\n', '\n$$\n', 'E = mc^2')}
          title="插入 LaTeX 公式块"
        >
          <Sigma size={14} />
        </button>
        <button
          type="button"
          className="editor-tool-btn"
          onClick={() =>
            wrapSelection(
              '\n```mermaid\nflowchart LR\n    A[开始] --> B[处理] --> C[完成]\n```\n',
              ''
            )
          }
          title="插入 Mermaid 图表"
        >
          <GitBranch size={14} />
        </button>
        </div>

        {solo && onChangeEditorMode && (
          <div className="editor-mode-switch" role="tablist" aria-label="编辑方式">
            <button
              type="button"
              className={`editor-mode-btn ${editorMode === 'wysiwyg' ? 'active' : ''}`}
              onClick={() => onChangeEditorMode('wysiwyg')}
              title="所见即所得排版编辑"
            >
              排版
            </button>
            <button
              type="button"
              className={`editor-mode-btn ${editorMode === 'source' ? 'active' : ''}`}
              onClick={() => onChangeEditorMode('source')}
              title="原始 Markdown 源码编辑"
            >
              源码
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
        placeholder="开始用 Markdown 写作…"
      />
    </section>
  );
};
