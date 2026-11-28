import React, { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Plus, X } from 'lucide-react';
import { renderMarkdown } from '../lib/markdown';
import { WELCOME_MARKDOWN } from '../lib/welcomeDoc';
import { TitleBar } from './TitleBar';
import { Sidebar } from './Sidebar';
import { OutlinePanel } from './OutlinePanel';
import { EditorPane } from './EditorPane';
import { PreviewPane } from './PreviewPane';
import { FindBar } from './FindBar';
import { StatusBar } from './StatusBar';
import type { AppSettings, DocTab, FileTreeNode, ThemeId } from '../types';

const RichEditorPane = lazy(() => import('./RichEditorPane'));

const SETTINGS_KEY = 'folio-md-settings-v2';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'claude-light',
  fontStyle: 'editorial',
  fontSize: 16,
  contentWidth: 'comfortable',
  showLeftSidebar: true,
  showRightOutline: true,
  leftSidebarTab: 'files',
  viewMode: 'read',
  editorMode: 'wysiwyg',
  focusMode: false,
  lastFolderPath: null,
  recentFiles: [],
};

const THEME_OVERLAY_COLORS: Record<ThemeId, { color: string; symbol: string }> = {
  'claude-light': { color: '#FAF9F5', symbol: '#3D3929' },
  'claude-dark': { color: '#242422', symbol: '#D8D4CA' },
  sepia: { color: '#F5EFE1', symbol: '#393026' },
  midnight: { color: '#161615', symbol: '#D8D4CA' },
};

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function makeId() {
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function toggleNthTaskInMarkdown(source: string, targetIndex: number): string {
  const lines = source.split('\n');
  let inFence = false;
  let taskIdx = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = lines[i].match(/^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\]\s+.*)$/);
    if (match) {
      if (taskIdx === targetIndex) {
        const nextMark = match[2] === ' ' ? 'x' : ' ';
        lines[i] = `${match[1]}${nextMark}${match[3]}`;
        break;
      }
      taskIdx++;
    }
  }
  return lines.join('\n');
}

interface ToastItem {
  id: number;
  message: string;
  isError?: boolean;
}

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [tabs, setTabs] = useState<DocTab[]>(() => {
    if (typeof window !== 'undefined' && window.folioAPI) {
      // Avoid eagerly rendering the welcome doc + Mermaid diagram before checking if the OS launched a target .md file
      return [
        {
          id: 'welcome-tab',
          title: 'Folio',
          filePath: null,
          dirPath: null,
          content: '',
          savedContent: '',
          isWelcome: true,
        },
      ];
    }
    return [
      {
        id: 'welcome-tab',
        title: 'Folio 使用指南.md',
        filePath: null,
        dirPath: null,
        content: WELCOME_MARKDOWN,
        savedContent: WELCOME_MARKDOWN,
        isWelcome: true,
      },
    ];
  });
  const [activeTabId, setActiveTabId] = useState<string>('welcome-tab');

  // Folder explorer state
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [folderTree, setFolderTree] = useState<FileTreeNode[]>([]);

  // Scroll state, TOC, find bar, drag overlay, export status, toasts
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [isScrolled, setIsScrolled] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatchCount, setFindMatchCount] = useState(0);
  const [findIndex, setFindIndex] = useState(0);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewArticleRef = useRef<HTMLElement>(null);
  const dragCounterRef = useRef(0);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[0],
    [tabs, activeTabId]
  );

  const isDirty = activeTab.content !== activeTab.savedContent;

  const deferredContent = useDeferredValue(activeTab.content);
  const rendered = useMemo(
    () => renderMarkdown(deferredContent, activeTab.dirPath),
    [deferredContent, activeTab.dirPath]
  );

  const pushToast = useCallback((message: string, isError = false) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message, isError }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2800);
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const recordRecentFile = useCallback((filePath: string, name: string) => {
    setSettings((prev) => {
      const filtered = prev.recentFiles.filter(
        (r) => r.path.toLowerCase() !== filePath.toLowerCase()
      );
      const nextRecent = [{ path: filePath, name, openedAt: Date.now() }, ...filtered].slice(0, 12);
      const next = { ...prev, recentFiles: nextRecent };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    root.setAttribute('data-font', settings.fontStyle);
    root.setAttribute('data-width', settings.contentWidth);

    const overlay = THEME_OVERLAY_COLORS[settings.theme];
    window.folioAPI?.setThemeOverlay(overlay.color, overlay.symbol);
  }, [settings.theme, settings.fontStyle, settings.contentWidth]);

  useEffect(() => {
    document.title = `${isDirty ? '● ' : ''}${activeTab.title} — Folio`;
  }, [activeTab.title, isDirty]);

  useEffect(() => {
    window.folioAPI?.watchFile(activeTab.filePath);
  }, [activeTab.filePath]);

  const loadFolder = useCallback(
    async (targetFolderPath: string) => {
      if (!window.folioAPI) return;
      const res = await window.folioAPI.readFolderTree(targetFolderPath);
      if (res.ok && res.folderPath && res.tree) {
        setFolderPath(res.folderPath);
        setFolderName(res.name || res.folderPath);
        setFolderTree(res.tree);
        updateSettings({
          lastFolderPath: res.folderPath,
          showLeftSidebar: true,
          leftSidebarTab: 'files',
          focusMode: false,
        });
        window.folioAPI.watchFolder(res.folderPath);
      } else if (res.error) {
        pushToast(res.error, true);
      }
    },
    [updateSettings, pushToast]
  );

  const openFilePath = useCallback(
    async (filePath: string) => {
      const existing = tabs.find(
        (t) => t.filePath && t.filePath.toLowerCase() === filePath.toLowerCase()
      );
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }

      if (!window.folioAPI) return;
      const res = await window.folioAPI.readFile(filePath);
      if (!res.ok || res.content === undefined || !res.filePath) {
        pushToast(res.error || '无法打开该文件', true);
        return;
      }

      const newTab: DocTab = {
        id: makeId(),
        title: res.name || '未命名.md',
        filePath: res.filePath,
        dirPath: res.dir || null,
        content: res.content,
        savedContent: res.content,
        mtimeMs: res.mtimeMs,
      };

      setTabs((prev) => {
        if (prev.length === 1 && prev[0].isWelcome && prev[0].content === prev[0].savedContent) {
          return [newTab];
        }
        return [...prev, newTab];
      });
      setActiveTabId(newTab.id);
      setIsScrolled(false);
      recordRecentFile(res.filePath, newTab.title);
    },
    [tabs, recordRecentFile, pushToast]
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (!window.folioAPI) return;

      // 1. Prioritize opening the target file passed from OS (double-click / Open With) immediately
      const initPath = await window.folioAPI.getInitialPath();
      if (mounted && initPath) {
        const st = await window.folioAPI.statPath(initPath);
        if (mounted && st.ok && st.isDirectory) {
          loadFolder(initPath);
        } else if (mounted && st.ok && st.isFile) {
          await openFilePath(initPath);
        }
      }

      // Hydrate the welcome guide only if no file replaced the initial placeholder tab
      if (mounted) {
        setTabs((prev) =>
          prev.length === 1 && prev[0].isWelcome && prev[0].content === ''
            ? [
                {
                  ...prev[0],
                  title: 'Folio 使用指南.md',
                  content: WELCOME_MARKDOWN,
                  savedContent: WELCOME_MARKDOWN,
                },
              ]
            : prev
        );
      }

      // 2. Restore last folder tree asynchronously without blocking initial document render
      if (mounted && settings.lastFolderPath && settings.lastFolderPath !== initPath) {
        const res = await window.folioAPI.readFolderTree(settings.lastFolderPath);
        if (mounted && res.ok && res.folderPath && res.tree) {
          setFolderPath(res.folderPath);
          setFolderName(res.name || res.folderPath);
          setFolderTree(res.tree);
          window.folioAPI.watchFolder(res.folderPath);
        }
      }
    })();

    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!window.folioAPI) return;

    const unsubFile = window.folioAPI.onFileExternalChange(({ filePath, content, mtimeMs }) => {
      setTabs((prev) =>
        prev.map((tab) => {
          if (!tab.filePath || tab.filePath.toLowerCase() !== filePath.toLowerCase()) return tab;
          if (tab.content === content) return tab;
          const tabDirty = tab.content !== tab.savedContent;
          if (!tabDirty) {
            return { ...tab, content, savedContent: content, mtimeMs, externalConflict: null };
          }
          return { ...tab, externalConflict: content };
        })
      );
    });

    const unsubFolder = window.folioAPI.onFolderChanged(({ folderPath: changedPath, tree }) => {
      setFolderPath((curr) => {
        if (curr && curr.toLowerCase() === changedPath.toLowerCase()) {
          setFolderTree(tree);
        }
        return curr;
      });
    });

    const unsubOS = window.folioAPI.onOpenPathFromOS(async (targetPath) => {
      const st = await window.folioAPI?.statPath(targetPath);
      if (st?.ok && st.isDirectory) loadFolder(targetPath);
      else if (st?.ok && st.isFile) openFilePath(targetPath);
    });

    return () => {
      unsubFile();
      unsubFolder();
      unsubOS();
    };
  }, [loadFolder, openFilePath]);

  const handleOpenFileDialog = useCallback(async () => {
    if (!window.folioAPI) return;
    const paths = await window.folioAPI.openFileDialog();
    if (!paths) return;
    for (const p of paths) {
      await openFilePath(p);
    }
  }, [openFilePath]);

  const handleOpenFolderDialog = useCallback(async () => {
    if (!window.folioAPI) return;
    const res = await window.folioAPI.openFolderDialog();
    if (!res) return;
    setFolderPath(res.folderPath);
    setFolderName(res.name);
    setFolderTree(res.tree);
    updateSettings({
      lastFolderPath: res.folderPath,
      showLeftSidebar: true,
      leftSidebarTab: 'files',
      focusMode: false,
    });
    window.folioAPI.watchFolder(res.folderPath);
  }, [updateSettings]);

  const handleRefreshFolder = useCallback(async () => {
    if (folderPath) {
      await loadFolder(folderPath);
      pushToast('目录已刷新');
    }
  }, [folderPath, loadFolder, pushToast]);

  const handleCreateFileInFolder = useCallback(
    async (fileName: string) => {
      if (!folderPath || !window.folioAPI) return;
      const res = await window.folioAPI.createFileInFolder(folderPath, fileName);
      if (!res.ok || !res.filePath) {
        pushToast(res.error || '新建失败', true);
        return;
      }
      await loadFolder(folderPath);
      await openFilePath(res.filePath);
      updateSettings({ viewMode: 'split' });
      pushToast(`已创建 ${res.name}`);
    },
    [folderPath, loadFolder, openFilePath, updateSettings, pushToast]
  );

  const handleNewBlankTab = useCallback(() => {
    const newTab: DocTab = {
      id: makeId(),
      title: '未命名.md',
      filePath: null,
      dirPath: folderPath,
      content: '# 未命名\n\n',
      savedContent: '',
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
    if (settings.viewMode === 'read') {
      updateSettings({ viewMode: 'split' });
    }
  }, [folderPath, settings.viewMode, updateSettings]);

  const handleCloseTab = useCallback(
    (tabId: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const target = tabs.find((t) => t.id === tabId);
      if (target && target.content !== target.savedContent) {
        const ok = window.confirm(`「${target.title}」有未保存的更改，确定关闭？`);
        if (!ok) return;
      }

      setTabs((prev) => {
        if (prev.length <= 1) {
          const fallback: DocTab = {
            id: makeId(),
            title: 'Folio 使用指南.md',
            filePath: null,
            dirPath: null,
            content: WELCOME_MARKDOWN,
            savedContent: WELCOME_MARKDOWN,
            isWelcome: true,
          };
          setActiveTabId(fallback.id);
          return [fallback];
        }
        const idx = prev.findIndex((t) => t.id === tabId);
        const next = prev.filter((t) => t.id !== tabId);
        if (tabId === activeTabId) {
          const nextActive = next[Math.max(0, idx - 1)] || next[0];
          setActiveTabId(nextActive.id);
        }
        return next;
      });
    },
    [tabs, activeTabId]
  );

  const handleContentChange = useCallback(
    (nextContent: string) => {
      setTabs((prev) =>
        prev.map((t) => (t.id === activeTab.id ? { ...t, content: nextContent } : t))
      );
    },
    [activeTab.id]
  );

  const handleSaveAs = useCallback(async () => {
    if (!window.folioAPI) return;
    const defaultName = activeTab.title.endsWith('.md')
      ? activeTab.title
      : `${activeTab.title}.md`;
    const res = await window.folioAPI.saveAsDialog(defaultName, activeTab.content);
    if (res.canceled) return;
    if (!res.ok || !res.filePath) {
      pushToast(res.error || '保存失败', true);
      return;
    }

    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? {
              ...t,
              title: res.name || t.title,
              filePath: res.filePath!,
              dirPath: res.dir || null,
              savedContent: activeTab.content,
              mtimeMs: res.mtimeMs,
              isWelcome: false,
              externalConflict: null,
            }
          : t
      )
    );
    recordRecentFile(res.filePath, res.name || defaultName);
    pushToast(`已保存 ${res.name}`);
  }, [activeTab, recordRecentFile, pushToast]);

  const handleSave = useCallback(async () => {
    if (!window.folioAPI) return;
    if (!activeTab.filePath) {
      await handleSaveAs();
      return;
    }
    const res = await window.folioAPI.writeFile(activeTab.filePath, activeTab.content);
    if (!res.ok) {
      pushToast(res.error || '保存失败', true);
      return;
    }
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? { ...t, savedContent: activeTab.content, mtimeMs: res.mtimeMs, externalConflict: null }
          : t
      )
    );
    pushToast(`已保存 ${activeTab.title}`);
  }, [activeTab, handleSaveAs, pushToast]);

  const handleExportPdf = useCallback(async () => {
    if (!window.folioAPI || isExporting) return;
    setIsExporting(true);
    try {
      const { buildStandaloneHtml } = await import('../lib/exportHtml');
      const baseName = activeTab.title.replace(/\.(md|markdown|mdx|txt)$/i, '');
      const html = buildStandaloneHtml(
        previewArticleRef.current,
        rendered.html,
        baseName,
        settings,
        true
      );
      const res = await window.folioAPI.exportPdf(html, baseName);
      if (res.canceled) return;
      if (res.ok) pushToast('PDF 已导出');
      else pushToast(res.error || '导出 PDF 失败', true);
    } finally {
      setIsExporting(false);
    }
  }, [activeTab.title, rendered.html, settings, isExporting, pushToast]);

  const handleExportHtml = useCallback(async () => {
    if (!window.folioAPI || isExporting) return;
    setIsExporting(true);
    try {
      const { buildStandaloneHtml } = await import('../lib/exportHtml');
      const baseName = activeTab.title.replace(/\.(md|markdown|mdx|txt)$/i, '');
      const html = buildStandaloneHtml(
        previewArticleRef.current,
        rendered.html,
        baseName,
        settings,
        false
      );
      const res = await window.folioAPI.exportHtml(html, baseName);
      if (res.canceled) return;
      if (res.ok) pushToast('HTML 已导出');
      else pushToast(res.error || '导出 HTML 失败', true);
    } finally {
      setIsExporting(false);
    }
  }, [activeTab.title, rendered.html, settings, isExporting, pushToast]);

  const handleJumpToHeading = useCallback(
    (id: string) => {
      if (settings.viewMode === 'edit') {
        updateSettings({ viewMode: 'split' });
        setTimeout(() => {
          const el = previewArticleRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
          el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 60);
      } else {
        const el = previewArticleRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setActiveHeadingId(id);
    },
    [settings.viewMode, updateSettings]
  );

  const handleToggleTask = useCallback(
    (taskIndex: number) => {
      const nextContent = toggleNthTaskInMarkdown(activeTab.content, taskIndex);
      handleContentChange(nextContent);
    },
    [activeTab.content, handleContentChange]
  );

  const handleEditorScrollSync = useCallback((ratio: number) => {
    const preview = previewScrollRef.current;
    if (!preview) return;
    const maxScroll = preview.scrollHeight - preview.clientHeight;
    if (maxScroll > 0) {
      preview.scrollTop = ratio * maxScroll;
    }
  }, []);

  const toggleFocusMode = useCallback(() => {
    updateSettings({ focusMode: !settings.focusMode });
  }, [settings.focusMode, updateSettings]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && settings.focusMode && !findOpen) {
        updateSettings({ focusMode: false });
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 'o' && e.shiftKey) {
        e.preventDefault();
        handleOpenFolderDialog();
      } else if (key === 'o') {
        e.preventDefault();
        handleOpenFileDialog();
      } else if (key === 's' && e.shiftKey) {
        e.preventDefault();
        handleSaveAs();
      } else if (key === 's') {
        e.preventDefault();
        handleSave();
      } else if (key === 'n') {
        e.preventDefault();
        handleNewBlankTab();
      } else if (key === 'w') {
        e.preventDefault();
        handleCloseTab(activeTab.id);
      } else if (key === 'e') {
        e.preventDefault();
        const cycle =
          settings.viewMode === 'read' ? 'split' : settings.viewMode === 'split' ? 'edit' : 'read';
        updateSettings({ viewMode: cycle });
      } else if (key === '\\') {
        e.preventDefault();
        if (settings.focusMode) {
          updateSettings({ focusMode: false, showLeftSidebar: true });
        } else {
          updateSettings({ showLeftSidebar: !settings.showLeftSidebar });
        }
      } else if (key === 'f' && e.shiftKey) {
        e.preventDefault();
        toggleFocusMode();
      } else if (key === 'f') {
        e.preventDefault();
        setFindOpen(true);
      } else if (key === '=' || key === '+') {
        e.preventDefault();
        updateSettings({ fontSize: Math.min(23, settings.fontSize + 1) });
      } else if (key === '-') {
        e.preventDefault();
        updateSettings({ fontSize: Math.max(13, settings.fontSize - 1) });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTab.id,
    findOpen,
    settings.viewMode,
    settings.showLeftSidebar,
    settings.focusMode,
    settings.fontSize,
    handleOpenFileDialog,
    handleOpenFolderDialog,
    handleSave,
    handleSaveAs,
    handleNewBlankTab,
    handleCloseTab,
    toggleFocusMode,
    updateSettings,
  ]);

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDraggingOver(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingOver(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingOver(false);

    const files = Array.from(e.dataTransfer.files || []);
    if (files.length === 0 || !window.folioAPI) return;

    for (const f of files) {
      const filePath = window.folioAPI.getPathForFile(f);
      if (!filePath) continue;
      const st = await window.folioAPI.statPath(filePath);
      if (st.ok && st.isDirectory) {
        await loadFolder(filePath);
      } else if (st.ok && st.isFile) {
        await openFilePath(filePath);
      }
    }
  };

  const showPreview = settings.viewMode === 'read' || settings.viewMode === 'split';
  const showEditor = settings.viewMode === 'split' || settings.viewMode === 'edit';
  const showSidebar = settings.showLeftSidebar && !settings.focusMode;
  const showOutlineRail = settings.showRightOutline && !settings.focusMode && showPreview;
  const showTabBar = tabs.length > 1;

  return (
    <div
      className={`app-shell ${settings.focusMode ? 'focus-mode' : ''}`}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {showSidebar && (
        <Sidebar
          activeTab={settings.leftSidebarTab}
          onSelectTab={(tab) => updateSettings({ leftSidebarTab: tab })}
          folderPath={folderPath}
          folderName={folderName}
          tree={folderTree}
          activeFilePath={activeTab.filePath}
          recentFiles={settings.recentFiles}
          toc={rendered.toc}
          activeHeadingId={activeHeadingId}
          onOpenFile={handleOpenFileDialog}
          onOpenFolder={handleOpenFolderDialog}
          onNewBlankTab={handleNewBlankTab}
          onRefreshFolder={handleRefreshFolder}
          onOpenFilePath={openFilePath}
          onCreateFileInFolder={handleCreateFileInFolder}
          onJumpToHeading={handleJumpToHeading}
          onCollapse={() => updateSettings({ showLeftSidebar: false })}
        />
      )}

      <div className="stage">
        <TitleBar
          settings={settings}
          docTitle={activeTab.title}
          folderName={folderName}
          showSingleDocTitle={!showTabBar}
          isDirty={isDirty}
          isScrolled={isScrolled}
          isExporting={isExporting}
          onUpdateSettings={updateSettings}
          onSave={handleSave}
          onSaveAs={handleSaveAs}
          onExportPdf={handleExportPdf}
          onExportHtml={handleExportHtml}
          onToggleFind={() => setFindOpen((v) => !v)}
          onToggleFocus={toggleFocusMode}
        />

        {/* Multi-document tab strip — exact 36px height aligned with sidebar nav tabs */}
        {showTabBar && (
          <div className="tabbar">
            {tabs.map((tab) => {
              const tabDirty = tab.content !== tab.savedContent;
              const isActive = tab.id === activeTab.id;
              return (
                <div
                  key={tab.id}
                  className={`doc-tab ${isActive ? 'active' : ''}`}
                  onClick={() => setActiveTabId(tab.id)}
                  title={tab.filePath || tab.title}
                >
                  {tabDirty && <span className="dirty-dot" title="未保存" />}
                  <span className="doc-tab-title">
                    {tab.title.replace(/\.(md|markdown)$/i, '')}
                  </span>
                  <button
                    type="button"
                    className="tab-close"
                    onClick={(e) => handleCloseTab(tab.id, e)}
                    title="关闭 (Ctrl+W)"
                  >
                    <X size={11.5} />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="tab-add-btn"
              onClick={handleNewBlankTab}
              title="新建文档 (Ctrl+N)"
            >
              <Plus size={13.5} />
            </button>
          </div>
        )}

        {activeTab.externalConflict !== null && activeTab.externalConflict !== undefined && (
          <div className="conflict-banner">
            <span>磁盘文件已由外部程序更新。</span>
            <div className="conflict-actions">
              <button
                type="button"
                className="icon-btn primary"
                onClick={() => {
                  const latest = activeTab.externalConflict!;
                  setTabs((prev) =>
                    prev.map((t) =>
                      t.id === activeTab.id
                        ? { ...t, content: latest, savedContent: latest, externalConflict: null }
                        : t
                    )
                  );
                  pushToast('已重新加载');
                }}
              >
                重新加载
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  setTabs((prev) =>
                    prev.map((t) =>
                      t.id === activeTab.id ? { ...t, externalConflict: null } : t
                    )
                  );
                }}
              >
                保留本地
              </button>
            </div>
          </div>
        )}

        <div className="stage-body">
          {findOpen && (
            <FindBar
              query={findQuery}
              matchCount={findMatchCount}
              currentIndex={findIndex}
              onChangeQuery={(q) => {
                setFindQuery(q);
                setFindIndex(0);
              }}
              onNext={() =>
                setFindIndex((idx) => (findMatchCount > 0 ? (idx + 1) % findMatchCount : 0))
              }
              onPrev={() =>
                setFindIndex((idx) =>
                  findMatchCount > 0 ? (idx - 1 + findMatchCount) % findMatchCount : 0
                )
              }
              onClose={() => {
                setFindOpen(false);
                setFindQuery('');
              }}
            />
          )}

          <div className={`panes ${settings.viewMode}`}>
            {showEditor &&
              (settings.viewMode === 'edit' && settings.editorMode === 'wysiwyg' ? (
                <Suspense
                  fallback={
                    <div className="rich-editor-loading">正在加载排版编辑器…</div>
                  }
                >
                  <RichEditorPane
                    tabId={activeTab.id}
                    value={activeTab.content}
                    dirPath={activeTab.dirPath}
                    fontSize={settings.fontSize}
                    editorMode={settings.editorMode}
                    onChangeEditorMode={(mode) => updateSettings({ editorMode: mode })}
                    onChange={handleContentChange}
                  />
                </Suspense>
              ) : (
                <EditorPane
                  value={activeTab.content}
                  solo={settings.viewMode === 'edit'}
                  editorMode={settings.editorMode}
                  onChangeEditorMode={(mode) => updateSettings({ editorMode: mode })}
                  onChange={handleContentChange}
                  onScrollRatio={settings.viewMode === 'split' ? handleEditorScrollSync : undefined}
                />
              ))}

            {showPreview && (
              <PreviewPane
                html={rendered.html}
                toc={rendered.toc}
                theme={settings.theme}
                fontSize={settings.fontSize}
                fontStyle={settings.fontStyle}
                contentWidth={settings.contentWidth}
                findQuery={findQuery}
                findIndex={findIndex}
                onFindMatchCount={(c) => {
                  setFindMatchCount(c);
                  setFindIndex((curr) => (c > 0 ? Math.min(curr, c - 1) : 0));
                }}
                onActiveHeadingChange={setActiveHeadingId}
                onScrolledChange={setIsScrolled}
                onToggleTask={handleToggleTask}
                scrollContainerRef={previewScrollRef}
                articleRef={previewArticleRef}
              />
            )}
          </div>

          {showOutlineRail && (
            <OutlinePanel
              toc={rendered.toc}
              activeHeadingId={activeHeadingId}
              onJumpToHeading={handleJumpToHeading}
            />
          )}
        </div>

        <StatusBar
          tab={activeTab}
          isDirty={isDirty}
          wordCount={rendered.wordCount}
          charCount={rendered.charCount}
          readingMinutes={rendered.readingMinutes}
          onRevealPath={(p) => window.folioAPI?.revealInExplorer(p)}
        />
      </div>

      {isDraggingOver && (
        <div className="drop-overlay">
          <div className="drop-card">
            <FileUp size={28} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} />
            <div className="drop-card-title">松开以打开</div>
            <div className="drop-card-sub">支持单个 Markdown 文件或整个文件夹</div>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="toast-container">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.isError ? 'error' : ''}`}>
              {t.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default App;
