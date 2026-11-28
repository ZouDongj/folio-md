import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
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
import { editorHtmlToMarkdown, markdownToEditorHtml } from '../lib/wysiwygMarkdown';
import type { EditorMode } from '../types';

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

export interface RichEditorPaneProps {
  tabId: string;
  value: string;
  dirPath: string | null;
  fontSize: number;
  editorMode: EditorMode;
  onChangeEditorMode: (mode: EditorMode) => void;
  onChange: (next: string) => void;
}

export const RichEditorPane: React.FC<RichEditorPaneProps> = ({
  tabId,
  value,
  dirPath,
  fontSize,
  editorMode,
  onChangeEditorMode,
  onChange,
}) => {
  const lastTabIdRef = useRef<string>(tabId);
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const linkInputRef = useRef<HTMLInputElement>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        link: {
          openOnClick: false,
          autolink: true,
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
        allowBase64: true,
      }),
      Placeholder.configure({
        placeholder: '以阅读排版直接写作，支持 # 标题、**加粗**、- 列表、``` 代码块…',
      }),
    ],
    content: markdownToEditorHtml(value, dirPath),
    editorProps: {
      attributes: {
        class: 'md-body rich-editor-prosemirror',
        spellcheck: 'false',
      },
    },
    onUpdate: ({ editor: ed }) => {
      const nextMd = editorHtmlToMarkdown(ed.getHTML());
      if (nextMd !== lastEmittedRef.current) {
        lastEmittedRef.current = nextMd;
        onChangeRef.current(nextMd);
      }
    },
  });

  // Sync external document updates or tab switches without firing false onUpdate / dirty state
  useEffect(() => {
    if (!editor) return;
    if (tabId === lastTabIdRef.current && value === lastEmittedRef.current) {
      return;
    }
    lastTabIdRef.current = tabId;
    lastEmittedRef.current = value;
    const html = markdownToEditorHtml(value, dirPath);
    editor.commands.setContent(html, { emitUpdate: false });
  }, [editor, tabId, value, dirPath]);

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
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      const normalized = /^(https?:|mailto:|#|\/)/i.test(trimmed) ? trimmed : `https://${trimmed}`;
      editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    }
    setLinkOpen(false);
  };

  const inTable = Boolean(editor?.isActive('table'));

  return (
    <section className="editor-pane solo rich-editor-pane" aria-label="Markdown 排版编辑器">
      <div className="editor-toolbar">
        <div className="editor-toolbar-group">
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => editor?.chain().focus().undo().run()}
            disabled={!editor?.can().undo()}
            title="撤销 (Ctrl+Z)"
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => editor?.chain().focus().redo().run()}
            disabled={!editor?.can().redo()}
            title="重做 (Ctrl+Y)"
          >
            <Redo2 size={14} />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('heading', { level: 1 }) ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
            title="一级标题"
          >
            <Heading1 size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('heading', { level: 2 }) ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            title="二级标题"
          >
            <Heading2 size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('heading', { level: 3 }) ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            title="三级标题"
          >
            <Heading3 size={14} />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('bold') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            title="粗体 (Ctrl+B)"
          >
            <Bold size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('italic') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            title="斜体 (Ctrl+I)"
          >
            <Italic size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('strike') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
            title="删除线"
          >
            <Strikethrough size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('code') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleCode().run()}
            title="行内代码"
          >
            <Code size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('link') || linkOpen ? 'active' : ''}`}
            onClick={openLinkBar}
            title="插入或编辑链接"
          >
            <Link2 size={14} />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('blockquote') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            title="引用块"
          >
            <Quote size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('bulletList') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            title="无序列表"
          >
            <List size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('orderedList') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            title="有序列表"
          >
            <ListOrdered size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('taskList') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleTaskList().run()}
            title="任务清单"
          >
            <CheckSquare size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editor?.isActive('codeBlock') ? 'active' : ''}`}
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
            title="代码块"
          >
            <FileCode size={14} />
          </button>
          <button
            type="button"
            className="editor-tool-btn"
            onClick={() => editor?.chain().focus().setHorizontalRule().run()}
            title="分隔线"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${inTable ? 'active' : ''}`}
            onClick={() =>
              editor
                ?.chain()
                .focus()
                .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                .run()
            }
            title="插入表格 (3×3)"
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
                title="在下方插入一行"
              >
                +行
              </button>
              <button
                type="button"
                className="editor-tool-chip"
                onClick={() => editor?.chain().focus().deleteRow().run()}
                title="删除当前行"
              >
                -行
              </button>
              <button
                type="button"
                className="editor-tool-chip"
                onClick={() => editor?.chain().focus().addColumnAfter().run()}
                title="在右侧插入一列"
              >
                +列
              </button>
              <button
                type="button"
                className="editor-tool-chip"
                onClick={() => editor?.chain().focus().deleteColumn().run()}
                title="删除当前列"
              >
                -列
              </button>
              <button
                type="button"
                className="editor-tool-btn danger"
                onClick={() => editor?.chain().focus().deleteTable().run()}
                title="删除整个表格"
              >
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>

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
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLink();
              } else if (e.key === 'Escape') {
                setLinkOpen(false);
              }
            }}
            placeholder="输入链接地址，例如 https://example.com"
          />
          <button type="button" className="icon-btn primary" onClick={applyLink} title="应用链接">
            <Check size={13} />
            <span>确定</span>
          </button>
          {editor?.isActive('link') && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                editor.chain().focus().extendMarkRange('link').unsetLink().run();
                setLinkOpen(false);
              }}
              title="移除链接"
            >
              <Unlink size={13} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => setLinkOpen(false)}
            title="取消"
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
