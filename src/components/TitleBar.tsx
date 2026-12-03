import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { getMessages } from '../lib/i18n';
import type { AppSettings, ContentWidth, FontStyle, Language, ThemeId, ViewMode } from '../types';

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

const THEMES: { id: ThemeId; bg: string; accent: string }[] = [
  { id: 'claude-light', bg: '#FAF9F5', accent: '#C96442' },
  { id: 'claude-dark', bg: '#242422', accent: '#D97757' },
  { id: 'sepia', bg: '#F5EFE1', accent: '#B85838' },
  { id: 'midnight', bg: '#161615', accent: '#D97757' },
];

const FONTS: { id: FontStyle; previewFont: string }[] = [
  { id: 'editorial', previewFont: 'var(--preset-serif)' },
  { id: 'serif', previewFont: 'var(--preset-serif)' },
  { id: 'sans', previewFont: 'var(--preset-sans)' },
  { id: 'system', previewFont: 'system-ui' },
];

const WIDTHS: ContentWidth[] = ['narrow', 'comfortable', 'wide', 'full'];

const LANGUAGES: { id: Language; labelKey: 'langZh' | 'langEn' }[] = [
  { id: 'zh-CN', labelKey: 'langZh' },
  { id: 'en', labelKey: 'langEn' },
];

type LocalFontList =
  | { status: 'idle' | 'loading' | 'error' }
  | { status: 'ready'; families: string[]; focusSelect: boolean };

function LocalFontPicker({
  settings, onUpdateSettings,
}: Pick<TitleBarProps, 'settings' | 'onUpdateSettings'>) {
  const [list, setList] = useState<LocalFontList>({ status: 'idle' });
  const loadButton = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const msg = getMessages(settings.language).appearance;
  const selected = settings.fontStyle === 'custom' ? settings.customFontFamily : '';

  useLayoutEffect(() => {
    if (list.status === 'ready' && list.focusSelect && navigator.userActivation.isActive) {
      selectRef.current?.showPicker();
    }
  }, [list]);

  async function loadFonts() {
    if (list.status === 'loading') return;
    const fontWindow: Window & {
      queryLocalFonts?: () => Promise<{ family: string }[]>;
    } = window;
    if (!fontWindow.queryLocalFonts) {
      setList({ status: 'error' });
      return;
    }
    setList({ status: 'loading' });
    try {
      const faces = await fontWindow.queryLocalFonts();
      const names = new Set(faces.map((face) => face.family).filter(Boolean));
      const collator = new Intl.Collator(settings.language);
      setList({
        status: 'ready',
        families: [...names].sort(collator.compare),
        focusSelect: document.activeElement === loadButton.current,
      });
    } catch {
      setList({ status: 'error' });
    }
  }

  if (list.status === 'ready' && list.families.length > 0) {
    return (
      <select
        id="local-font-family"
        ref={selectRef}
        className={`choice-btn local-font-control ${selected ? 'active' : ''}`}
        aria-label={msg.fonts.custom}
        autoFocus={list.focusSelect}
        value={selected}
        onChange={(e) => onUpdateSettings({ fontStyle: 'custom', customFontFamily: e.target.value })}
      >
        <option value="" disabled hidden>{msg.selectLocalFont}</option>
        {selected && !list.families.includes(selected) && (
          <option value={selected} disabled>{msg.missingLocalFont(selected)}</option>
        )}
        {list.families.map((family) => <option key={family} value={family}>{family}</option>)}
      </select>
    );
  }

  const statusText = list.status === 'error' ? msg.localFontsError
    : list.status === 'ready' ? msg.noLocalFonts : '';
  let buttonText = selected || msg.selectLocalFont;
  if (list.status === 'loading') buttonText = msg.loadingLocalFonts;
  if (statusText) buttonText = msg.retryLocalFonts;

  return (
    <>
      <button
        type="button"
        data-font-id="custom"
        ref={loadButton}
        className={`choice-btn local-font-control ${selected ? 'active' : ''}`}
        title={selected ? `${msg.fonts.custom} · ${selected}` : msg.selectLocalFont}
        aria-haspopup="listbox"
        aria-disabled={list.status === 'loading'}
        onClick={loadFonts}
      >
        <span>{buttonText}</span>
      </button>
      {statusText && <div className="local-font-status" role="status">{statusText}</div>}
    </>
  );
}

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
  const appearanceButton = useRef<HTMLButtonElement>(null);
  const msg = getMessages(settings.language);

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
            data-action="expand-sidebar"
            onClick={() =>
              settings.focusMode
                ? onToggleFocus()
                : onUpdateSettings({ showLeftSidebar: true })
            }
            title={msg.topbar.expandSidebar}
          >
            <PanelLeft size={15} strokeWidth={1.65} />
          </button>
        )}

        {showSingleDocTitle ? (
          <div className="doc-title-crumb" title={docTitle}>
            {isDirty && <span className="dirty-dot" title={msg.topbar.unsavedChanges} />}
            <strong>{docTitle.replace(/\.(md|markdown)$/i, '')}</strong>
          </div>
        ) : (
          <div className="doc-title-crumb" title={folderName || msg.common.openDocuments}>
            <span>{folderName || msg.common.documents}</span>
          </div>
        )}
      </div>

      <div className="topbar-center">
        <div className="mode-pill no-drag" role="tablist" aria-label={msg.modes.viewModeAria}>
          <button
            type="button"
            data-view-mode="read"
            className={`mode-pill-btn ${settings.viewMode === 'read' ? 'active' : ''}`}
            onClick={() => setMode('read')}
            title={msg.modes.readTitle}
          >
            {msg.modes.read}
          </button>
          <button
            type="button"
            data-view-mode="split"
            className={`mode-pill-btn ${settings.viewMode === 'split' ? 'active' : ''}`}
            onClick={() => setMode('split')}
            title={msg.modes.splitTitle}
          >
            {msg.modes.split}
          </button>
          <button
            type="button"
            data-view-mode="edit"
            className={`mode-pill-btn ${settings.viewMode === 'edit' ? 'active' : ''}`}
            onClick={() => setMode('edit')}
            title={msg.modes.editTitle}
          >
            {msg.modes.edit}
          </button>
        </div>
      </div>

      <div className="topbar-right no-drag" ref={menuRef}>
        {isDirty && (
          <button
            type="button"
            className="icon-btn primary"
            onClick={onSave}
            title={msg.topbar.saveCurrentTitle}
          >
            <Save size={13.5} strokeWidth={1.8} />
            <span>{msg.common.save}</span>
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          data-action="find"
          onClick={onToggleFind}
          title={msg.topbar.findTitle}
        >
          <Search size={14.5} strokeWidth={1.65} />
        </button>

        {/* Export Menu */}
        <div className="popover-anchor">
          <button
            type="button"
            data-action="export-menu"
            className={`icon-btn ${openMenu === 'export' ? 'active' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'export' ? null : 'export')}
            title={msg.topbar.exportTitle}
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
                <span>{msg.topbar.exportPdf}</span>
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
                <span>{msg.topbar.exportHtml}</span>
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
                <span>{msg.topbar.saveAsMd}</span>
                <span className="menu-item-hint">.md</span>
              </button>
            </div>
          )}
        </div>

        {/* Appearance Popover */}
        <div className="popover-anchor">
          <button
            type="button"
            data-action="appearance-menu"
            ref={appearanceButton}
            aria-expanded={openMenu === 'appearance'}
            className={`icon-btn ${openMenu === 'appearance' ? 'active' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'appearance' ? null : 'appearance')}
            title={msg.topbar.appearanceTitle}
          >
            <span className="aa-glyph">Aa</span>
          </button>
          {openMenu === 'appearance' && (
            <div
              className="popover-menu appearance-popover"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  if (e.currentTarget.querySelector('select:open')) return;
                  setOpenMenu(null);
                  appearanceButton.current?.focus();
                }
              }}
            >
              <div className="popover-section">
                <div className="popover-label">{msg.appearance.paperAndTheme}</div>
                <div className="theme-grid">
                  {THEMES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      data-theme-id={t.id}
                      className={`theme-swatch ${settings.theme === t.id ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ theme: t.id })}
                    >
                      <span
                        className="theme-dot"
                        style={{
                          background: `linear-gradient(135deg, ${t.bg} 62%, ${t.accent} 62%)`,
                        }}
                      />
                      <span>{msg.appearance.themes[t.id]}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">{msg.appearance.typographyFont}</div>
                <div className="choice-row">
                  {FONTS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      data-font-id={f.id}
                      aria-pressed={settings.fontStyle === f.id}
                      className={`choice-btn ${settings.fontStyle === f.id ? 'active' : ''}`}
                      style={{ fontFamily: f.previewFont }}
                      onClick={() => onUpdateSettings({ fontStyle: f.id })}
                    >
                      {msg.appearance.fonts[f.id]}
                    </button>
                  ))}
                </div>
                <LocalFontPicker settings={settings} onUpdateSettings={onUpdateSettings} />
              </div>

              <div className="popover-section">
                <div className="popover-label">{msg.appearance.fontSize}</div>
                <div className="font-size-control">
                  <button
                    type="button"
                    className="choice-btn"
                    onClick={() =>
                      onUpdateSettings({ fontSize: Math.max(13, settings.fontSize - 1) })
                    }
                    title={msg.appearance.decreaseFont}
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
                    title={msg.appearance.increaseFont}
                  >
                    <Plus size={13} />
                  </button>
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">{msg.appearance.readingWidth}</div>
                <div className="choice-row">
                  {WIDTHS.map((widthId) => (
                    <button
                      key={widthId}
                      type="button"
                      className={`choice-btn ${settings.contentWidth === widthId ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ contentWidth: widthId })}
                    >
                      {msg.appearance.widths[widthId]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">{msg.appearance.language}</div>
                <div className="choice-row">
                  {LANGUAGES.map((lang) => (
                    <button
                      key={lang.id}
                      type="button"
                      data-lang-id={lang.id}
                      className={`choice-btn ${settings.language === lang.id ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ language: lang.id })}
                    >
                      {msg.appearance[lang.labelKey]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          data-action="focus-mode"
          className={`icon-btn ${settings.focusMode ? 'active' : ''}`}
          onClick={onToggleFocus}
          title={settings.focusMode ? msg.topbar.exitFocus : msg.topbar.enterFocus}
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
            data-action="toggle-outline"
            className={`icon-btn ${settings.showRightOutline ? 'active' : ''}`}
            onClick={() => onUpdateSettings({ showRightOutline: !settings.showRightOutline })}
            title={msg.topbar.outlineTitle}
          >
            <AlignRight size={15} strokeWidth={1.65} />
          </button>
        )}
      </div>
    </header>
  );
};
