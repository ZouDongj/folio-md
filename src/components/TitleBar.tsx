import React, { useEffect, useRef, useState } from 'react';
import {
  AlignRight,
  Download,
  FileCode2,
  FileDown,
  Maximize2,
  Minimize2,
  Minus,
  PanelLeft,
  Plus,
  Save,
  Search,
} from 'lucide-react';
import type { AppSettings, ContentWidth, FontStyle, ThemeId, ViewMode } from '../types';

interface TitleBarProps {
  settings: AppSettings;
  docTitle: string;
  folderName: string | null;
  showSingleDocTitle: boolean;
  isDirty: boolean;
  isScrolled: boolean;
  isExporting: boolean;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onSave: () => void;
  onSaveAs: () => void;
  onExportPdf: () => void;
  onExportHtml: () => void;
  onToggleFind: () => void;
  onToggleFocus: () => void;
}

const THEMES: { id: ThemeId; label: string; bg: string; accent: string }[] = [
  { id: 'claude-light', label: '暖白纸张', bg: '#FAF9F5', accent: '#C96442' },
  { id: 'claude-dark', label: '深炭夜色', bg: '#242422', accent: '#D97757' },
  { id: 'sepia', label: '羊皮古纸', bg: '#F5EFE1', accent: '#B85838' },
  { id: 'midnight', label: '石墨墨黑', bg: '#161615', accent: '#D97757' },
];

const FONTS: { id: FontStyle; label: string; previewFont: string }[] = [
  { id: 'editorial', label: '混排', previewFont: 'var(--font-serif)' },
  { id: 'serif', label: '衬线', previewFont: 'var(--font-serif)' },
  { id: 'sans', label: '无衬线', previewFont: 'var(--font-sans)' },
];

const WIDTHS: { id: ContentWidth; label: string }[] = [
  { id: 'narrow', label: '紧凑' },
  { id: 'comfortable', label: '舒适' },
  { id: 'wide', label: '宽幅' },
  { id: 'full', label: '全宽' },
];

export const TitleBar: React.FC<TitleBarProps> = ({
  settings,
  docTitle,
  folderName,
  showSingleDocTitle,
  isDirty,
  isScrolled,
  isExporting,
  onUpdateSettings,
  onSave,
  onSaveAs,
  onExportPdf,
  onExportHtml,
  onToggleFind,
  onToggleFocus,
}) => {
  const [openMenu, setOpenMenu] = useState<'appearance' | 'export' | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [openMenu]);

  const setMode = (mode: ViewMode) => onUpdateSettings({ viewMode: mode });
  const sidebarHidden = !settings.showLeftSidebar || settings.focusMode;

  return (
    <header className={`topbar ${isScrolled && showSingleDocTitle ? 'scrolled' : ''}`}>
      <div className="topbar-left">
        {sidebarHidden && (
          <button
            type="button"
            className="icon-btn no-drag"
            onClick={() =>
              settings.focusMode
                ? onToggleFocus()
                : onUpdateSettings({ showLeftSidebar: true })
            }
            title="展开侧边栏 (Ctrl+\)"
          >
            <PanelLeft size={15} strokeWidth={1.65} />
          </button>
        )}

        {showSingleDocTitle ? (
          <div className="doc-title-crumb" title={docTitle}>
            {isDirty && <span className="dirty-dot" title="有未保存更改" />}
            <strong>{docTitle.replace(/\.(md|markdown)$/i, '')}</strong>
          </div>
        ) : (
          <div className="doc-title-crumb" title={folderName || '已打开的文档'}>
            <span>{folderName || '文档'}</span>
          </div>
        )}
      </div>

      <div className="topbar-center">
        <div className="mode-pill no-drag" role="tablist" aria-label="视图模式">
          <button
            type="button"
            className={`mode-pill-btn ${settings.viewMode === 'read' ? 'active' : ''}`}
            onClick={() => setMode('read')}
            title="阅读模式 (Ctrl+E)"
          >
            阅读
          </button>
          <button
            type="button"
            className={`mode-pill-btn ${settings.viewMode === 'split' ? 'active' : ''}`}
            onClick={() => setMode('split')}
            title="分屏预览"
          >
            分屏
          </button>
          <button
            type="button"
            className={`mode-pill-btn ${settings.viewMode === 'edit' ? 'active' : ''}`}
            onClick={() => setMode('edit')}
            title="排版与源码编辑"
          >
            编辑
          </button>
        </div>
      </div>

      <div className="topbar-right no-drag" ref={menuRef}>
        {isDirty && (
          <button
            type="button"
            className="icon-btn primary"
            onClick={onSave}
            title="保存当前文档 (Ctrl+S)"
          >
            <Save size={13.5} strokeWidth={1.8} />
            <span>保存</span>
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          onClick={onToggleFind}
          title="查找 (Ctrl+F)"
        >
          <Search size={14.5} strokeWidth={1.65} />
        </button>

        {/* Export Menu */}
        <div className="popover-anchor">
          <button
            type="button"
            className={`icon-btn ${openMenu === 'export' ? 'active' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'export' ? null : 'export')}
            title="导出文档"
            disabled={isExporting}
          >
            <Download size={14.5} strokeWidth={1.65} />
          </button>
          {openMenu === 'export' && (
            <div className="popover-menu compact">
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setOpenMenu(null);
                  onExportPdf();
                }}
              >
                <FileDown size={14.5} strokeWidth={1.65} />
                <span>导出为 PDF</span>
                <span className="menu-item-hint">.pdf</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setOpenMenu(null);
                  onExportHtml();
                }}
              >
                <FileCode2 size={14.5} strokeWidth={1.65} />
                <span>导出独立 HTML</span>
                <span className="menu-item-hint">.html</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setOpenMenu(null);
                  onSaveAs();
                }}
              >
                <Save size={14.5} strokeWidth={1.65} />
                <span>另存为 Markdown</span>
                <span className="menu-item-hint">.md</span>
              </button>
            </div>
          )}
        </div>

        {/* Appearance Popover */}
        <div className="popover-anchor">
          <button
            type="button"
            className={`icon-btn ${openMenu === 'appearance' ? 'active' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'appearance' ? null : 'appearance')}
            title="外观与排版设置"
          >
            <span className="aa-glyph">Aa</span>
          </button>
          {openMenu === 'appearance' && (
            <div className="popover-menu">
              <div className="popover-section">
                <div className="popover-label">纸张与主题</div>
                <div className="theme-grid">
                  {THEMES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`theme-swatch ${settings.theme === t.id ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ theme: t.id })}
                    >
                      <span
                        className="theme-dot"
                        style={{
                          background: `linear-gradient(135deg, ${t.bg} 62%, ${t.accent} 62%)`,
                        }}
                      />
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">排版字体</div>
                <div className="choice-row">
                  {FONTS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      className={`choice-btn ${settings.fontStyle === f.id ? 'active' : ''}`}
                      style={{ fontFamily: f.previewFont }}
                      onClick={() => onUpdateSettings({ fontStyle: f.id })}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">正文字号</div>
                <div className="font-size-control">
                  <button
                    type="button"
                    className="choice-btn"
                    onClick={() =>
                      onUpdateSettings({ fontSize: Math.max(13, settings.fontSize - 1) })
                    }
                    title="减小字号"
                  >
                    <Minus size={13} />
                  </button>
                  <span className="font-size-value">{settings.fontSize}px</span>
                  <button
                    type="button"
                    className="choice-btn"
                    onClick={() =>
                      onUpdateSettings({ fontSize: Math.min(23, settings.fontSize + 1) })
                    }
                    title="增大字号"
                  >
                    <Plus size={13} />
                  </button>
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">版心宽度</div>
                <div className="choice-row">
                  {WIDTHS.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      className={`choice-btn ${settings.contentWidth === w.id ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ contentWidth: w.id })}
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          className={`icon-btn ${settings.focusMode ? 'active' : ''}`}
          onClick={onToggleFocus}
          title={settings.focusMode ? '退出专注模式 (Ctrl+Shift+F)' : '专注阅读模式 (Ctrl+Shift+F)'}
        >
          {settings.focusMode ? (
            <Minimize2 size={14} strokeWidth={1.65} />
          ) : (
            <Maximize2 size={14} strokeWidth={1.65} />
          )}
        </button>

        {!settings.focusMode && settings.viewMode !== 'edit' && (
          <button
            type="button"
            className={`icon-btn ${settings.showRightOutline ? 'active' : ''}`}
            onClick={() => onUpdateSettings({ showRightOutline: !settings.showRightOutline })}
            title="目录大纲"
          >
            <AlignRight size={15} strokeWidth={1.65} />
          </button>
        )}
      </div>
    </header>
  );
};
