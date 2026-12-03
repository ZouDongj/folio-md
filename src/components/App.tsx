import React, { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Plus, X } from 'lucide-react';
import { getMessages, resolveInitialLanguage } from '../lib/i18n';
import { cssFontFamily } from '../lib/fonts';
import { clearAllTabEditorCaches, flushActiveRichEditor } from '../lib/editorCacheBridge';
import { renderMarkdown } from '../lib/markdown';
import { getWelcomeMarkdown } from '../lib/welcomeDoc';
import { TitleBar } from './TitleBar';
import { Sidebar } from './Sidebar';
import { OutlinePanel } from './OutlinePanel';
import { EditorPane, clearSourceEditorTabState } from './EditorPane';
import { PreviewPane } from './PreviewPane';
import { FindBar } from './FindBar';
import { StatusBar } from './StatusBar';
import type { AppSettings, DocTab, FileTreeNode, ThemeId, UpdateInfo, UpdateProgress } from '../types';

const RichEditorPane = lazy(() => import('./RichEditorPane'));

const SETTINGS_KEY = 'folio-md-settings-v2';
const UPDATE_CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const UPDATE_RETRY_COOLDOWN = 5 * 60 * 1000;

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'claude-light',
  fontStyle: 'editorial',
  customFontFamily: '',
  fontSize: 16,
  contentWidth: 'comfortable',
  language: 'en',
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
    if (!raw) {
      return { ...DEFAULT_SETTINGS, language: resolveInitialLanguage() };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      language: resolveInitialLanguage(parsed.language),
    };
  } catch {
    return { ...DEFAULT_SETTINGS, language: resolveInitialLanguage() };
  }
}

function makeId() {
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizePathKey(p: string | null | undefined): string {
  return p ? p.replace(/\\/g, '/').toLowerCase() : '';
}

const TEXT_DOC_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.mdown',
  '.mkd',
  '.mdx',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.csv',
  '.log',
  '.ini',
  '.conf',
]);

function toggleTaskAtLine(source: string, line: number): string {
  const lines = source.split('\n');
  if (!Object.hasOwn(lines, line)) return source;
  lines[line] = lines[line].replace(/\[([ xX])\]/, (_marker, state: string) =>
    state === ' ' ? '[x]' : '[ ]'
  );
  return lines.join('\n');
}

interface ToastItem {
  id: number;
  message: string;
  isError?: boolean;
}

function detectAppPlatform(): 'darwin' | 'win32' | 'linux' {
  if (typeof window !== 'undefined') {
    try {
      const override = new URLSearchParams(window.location.search).get('platform')?.toLowerCase();
      if (override === 'darwin' || override === 'mac' || override === 'macos') return 'darwin';
      if (override === 'win32' || override === 'win' || override === 'windows') return 'win32';
      if (override === 'linux') return 'linux';
    } catch {
      // ignore
    }
    const apiPlat = window.folioAPI?.platform;
    if (apiPlat === 'darwin' || apiPlat === 'win32' || apiPlat === 'linux') return apiPlat;
    if (/mac/i.test(navigator.platform || '')) return 'darwin';
  }
  return 'win32';
}

export const App: React.FC = () => {
  const appPlatform = useMemo(detectAppPlatform, []);
  const isMac = appPlatform === 'darwin';
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const msg = useMemo(() => getMessages(settings.language), [settings.language]);
  const [tabs, setTabState] = useState<DocTab[]>(() => {
    const initialLang = settings.language;
    const initialMsg = getMessages(initialLang);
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
    const welcomeContent = getWelcomeMarkdown(initialLang);
    return [
      {
        id: 'welcome-tab',
        title: initialMsg.common.welcomeTitle,
        filePath: null,
        dirPath: null,
        content: welcomeContent,
        savedContent: welcomeContent,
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
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [editorScrollRequest, setEditorScrollRequest] = useState<{ line: number; token: number } | null>(null);
  const [previewScrollRequest, setPreviewScrollRequest] = useState<{ id: string; token: number; instant?: boolean } | null>(null);

  useEffect(() => {
    const api = window.folioAPI;
    if (!api) return;

    let disposed = false;
    let inFlight = false;
    let lastAttemptAt = 0;
    let lastCheckFailed = false;
    const refreshUpdate = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      lastAttemptAt = Date.now();
      try {
        const update = await api.checkForUpdate().catch(() => undefined);
        if (disposed) return;
        if (update === undefined) {
          lastCheckFailed = true;
        } else {
          lastCheckFailed = false;
          setAvailableUpdate(update);
        }
      } finally {
        inFlight = false;
      }
    };
    const maybeRetryUpdate = () => {
      if (disposed || inFlight) return;
      const elapsed = Date.now() - lastAttemptAt;
      if (lastCheckFailed ? elapsed >= UPDATE_RETRY_COOLDOWN : elapsed >= UPDATE_CHECK_INTERVAL) {
        void refreshUpdate();
      }
    };
    const handleOnline = () => {
      if (lastCheckFailed) void refreshUpdate();
    };
    const startupCheck = window.setTimeout(refreshUpdate, 0);
    const scheduledCheck = window.setInterval(refreshUpdate, UPDATE_CHECK_INTERVAL);
    window.addEventListener('focus', maybeRetryUpdate);
    window.addEventListener('online', handleOnline);
    const unsubProgress = api.onUpdateProgress?.((progress) => {
      if (!disposed) setUpdateProgress(progress);
    });

    return () => {
      disposed = true;
      window.clearTimeout(startupCheck);
      window.clearInterval(scheduledCheck);
      window.removeEventListener('focus', maybeRetryUpdate);
      window.removeEventListener('online', handleOnline);
      unsubProgress?.();
    };
  }, []);

  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewArticleRef = useRef<HTMLElement>(null);
  const dragCounterRef = useRef(0);
  const tabsRef = useRef<DocTab[]>(tabs);
  const setTabs = useCallback((update: (current: DocTab[]) => DocTab[]) => {
    const next = update(tabsRef.current);
    tabsRef.current = next;
    setTabState(next);
  }, []);
  const previousTabsRef = useRef(tabs);
  useEffect(() => {
    const openIds = new Set(tabs.map((tab) => tab.id));
    for (const { id: tabId } of previousTabsRef.current) {
      if (!openIds.has(tabId)) {
        clearAllTabEditorCaches(tabId);
        clearSourceEditorTabState(tabId);
      }
    }
    previousTabsRef.current = tabs;
  }, [tabs]);
  const saveQueue = useRef(Promise.resolve());
  const closingInProgressRef = useRef(false);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[0],
    [tabs, activeTabId]
  );

  const isDirty = activeTab.content !== activeTab.savedContent;

  const deferredContent = useDeferredValue(activeTab.content);
  const rendered = useMemo(
    () => renderMarkdown(deferredContent, activeTab.dirPath, settings.language),
    [deferredContent, activeTab.dirPath, settings.language]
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
      const targetKey = normalizePathKey(filePath);
      const filtered = prev.recentFiles.filter((r) => normalizePathKey(r.path) !== targetKey);
      const nextRecent = [{ path: filePath, name, openedAt: Date.now() }, ...filtered].slice(0, 12);
      const next = { ...prev, recentFiles: nextRecent };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleRemoveRecentFile = useCallback((filePath: string) => {
    setSettings((prev) => {
      const targetKey = normalizePathKey(filePath);
      const nextRecent = prev.recentFiles.filter((r) => normalizePathKey(r.path) !== targetKey);
      if (nextRecent.length === prev.recentFiles.length) return prev;
      const next = { ...prev, recentFiles: nextRecent };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleClearRecentFiles = useCallback(() => {
    setSettings((prev) => {
      if (prev.recentFiles.length === 0) return prev;
      const next = { ...prev, recentFiles: [] };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    root.setAttribute('data-width', settings.contentWidth);
    root.setAttribute('data-platform', appPlatform);
    root.lang = settings.language;

    const overlay = THEME_OVERLAY_COLORS[settings.theme];
    window.folioAPI?.setThemeOverlay(overlay.color, overlay.symbol);
    window.folioAPI?.setLanguage?.(settings.language);
  }, [settings.theme, settings.contentWidth, settings.language, appPlatform]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.font = settings.fontStyle;
    if (settings.fontStyle === 'custom' && settings.customFontFamily) {
      root.style.setProperty('--custom-font-family', cssFontFamily(settings.customFontFamily));
    } else {
      root.style.removeProperty('--custom-font-family');
    }
  }, [settings.fontStyle, settings.customFontFamily]);

  // Keep unmodified welcome guide synced with active UI language
  useEffect(() => {
    const welcomeContent = getWelcomeMarkdown(settings.language);
    const welcomeTitle = getMessages(settings.language).common.welcomeTitle;
    setTabs((prev) =>
      prev.map((t) => {
        if (t.isWelcome && t.content !== '' && t.content === t.savedContent) {
          if (t.content === welcomeContent && t.title === welcomeTitle) return t;
          return { ...t, title: welcomeTitle, content: welcomeContent, savedContent: welcomeContent };
        }
        return t;
      })
    );
  }, [settings.language]);

  useEffect(() => {
    document.title = `${isDirty ? '● ' : ''}${activeTab.title} — Folio`;
  }, [activeTab.title, isDirty]);

  useEffect(() => {
    const filePath = activeTab.filePath;
    window.folioAPI?.watchFile(filePath);
    if (!filePath || !window.folioAPI) return;

    // Re-check disk content & encoding whenever a previously backgrounded tab becomes active
    let cancelled = false;
    const targetTabId = activeTab.id;
    window.folioAPI.readFile(filePath).then((res) => {
      if (cancelled || !res.ok || res.content === undefined) return;
      const current = tabsRef.current.find((tab) => tab.id === targetTabId);
      if (
        !current || current.filePath !== filePath ||
        current.savedContent !== activeTab.savedContent || current.mtimeMs !== activeTab.mtimeMs ||
        current.sourceEncoding !== activeTab.sourceEncoding || current.externalConflict !== activeTab.externalConflict
      ) return;
      if (res.content === current.savedContent && (!res.encoding || res.encoding === current.sourceEncoding)) return;
      flushActiveRichEditor();
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== targetTabId) return tab;
          const nextEncoding = res.encoding ?? tab.sourceEncoding;
          const nextLineEnding = res.lineEnding ?? tab.lineEnding;
          const nextHasBom = res.hasBom ?? tab.hasBom;
          const encodingChanged = Boolean(res.encoding && res.encoding !== tab.sourceEncoding);
          const contentChanged = res.content !== tab.savedContent;
          const tabDirty = tab.content !== tab.savedContent;
          if (!tabDirty) {
            return {
              ...tab,
              content: res.content!,
              savedContent: res.content!,
              mtimeMs: res.mtimeMs ?? tab.mtimeMs,
              sourceEncoding: nextEncoding,
              lineEnding: nextLineEnding,
              hasBom: nextHasBom,
              encodingBannerDismissed:
                encodingChanged && nextEncoding !== 'utf-8' ? false : tab.encodingBannerDismissed,
              externalConflict: null,
              externalConflictMtimeMs: null,
              externalConflictEncoding: null,
            };
          }

          return {
            ...tab,
            sourceEncoding:
              !contentChanged && encodingChanged ? nextEncoding : tab.sourceEncoding,
            encodingBannerDismissed:
              !contentChanged && encodingChanged && nextEncoding !== 'utf-8'
                ? false
                : tab.encodingBannerDismissed,
            externalConflict: contentChanged ? res.content! : tab.externalConflict,
            externalConflictMtimeMs: contentChanged
              ? (res.mtimeMs ?? tab.externalConflictMtimeMs)
              : tab.externalConflictMtimeMs,
            externalConflictEncoding: contentChanged ? (nextEncoding ?? null) : tab.externalConflictEncoding,
          };
        })
      );
    });

    return () => {
      cancelled = true;
    };
  }, [activeTab.id, activeTab.filePath]);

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
      const targetKey = normalizePathKey(filePath);
      const existing = tabsRef.current.find(
        (t) => t.filePath && normalizePathKey(t.filePath) === targetKey
      );
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }

      if (!window.folioAPI) return;
      const res = await window.folioAPI.readFile(filePath);
      if (!res.ok || res.content === undefined || !res.filePath) {
        pushToast(res.error || msg.toasts.cannotOpenFile, true);
        return;
      }

      const newTab: DocTab = {
        id: makeId(),
        title: res.name || msg.common.untitledMd,
        filePath: res.filePath,
        dirPath: res.dir || null,
        content: res.content,
        savedContent: res.content,
        mtimeMs: res.mtimeMs,
        sourceEncoding: res.encoding || 'utf-8',
        lineEnding: res.lineEnding || '\n',
        hasBom: Boolean(res.hasBom),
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
    [tabs, recordRecentFile, pushToast, msg]
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (!window.folioAPI) return;

      // 1. Prioritize opening the target file or folder passed from OS (double-click / Open With / CLI)
      const initPath = await window.folioAPI.getInitialPath();
      let openedExplicitFolder = false;
      if (mounted && initPath) {
        const st = await window.folioAPI.statPath(initPath);
        if (mounted && st.ok && st.isDirectory) {
          openedExplicitFolder = true;
          await loadFolder(initPath);
        } else if (mounted && st.ok && st.isFile) {
          await openFilePath(initPath);
        }
      }

      // Hydrate the welcome guide only if no file replaced the initial placeholder tab
      if (mounted) {
        const welcomeContent = getWelcomeMarkdown(settings.language);
        const welcomeTitle = getMessages(settings.language).common.welcomeTitle;
        setTabs((prev) =>
          prev.length === 1 && prev[0].isWelcome && prev[0].content === ''
            ? [
                {
                  ...prev[0],
                  title: welcomeTitle,
                  content: welcomeContent,
                  savedContent: welcomeContent,
                },
              ]
            : prev
        );
      }

      // 2. Restore last folder tree only when no explicit startup folder was requested
      if (mounted && !openedExplicitFolder && settings.lastFolderPath && settings.lastFolderPath !== initPath) {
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

    const unsubFile = window.folioAPI.onFileExternalChange(
      ({ filePath, content, encoding, lineEnding, hasBom, mtimeMs }) => {
        const targetKey = normalizePathKey(filePath);
        const diskChanged = tabsRef.current.some((tab) =>
          normalizePathKey(tab.filePath) === targetKey &&
          (content !== tab.savedContent || (encoding && encoding !== tab.sourceEncoding))
        );
        if (diskChanged) flushActiveRichEditor();
        setTabs((prev) =>
          prev.map((tab) => {
            if (!tab.filePath || normalizePathKey(tab.filePath) !== targetKey) return tab;
            const nextEncoding = encoding ?? tab.sourceEncoding;
            const nextLineEnding = lineEnding ?? tab.lineEnding;
            const nextHasBom = hasBom ?? tab.hasBom;
            const encodingChanged = Boolean(encoding && encoding !== tab.sourceEncoding);
            if (tab.content === content && !encodingChanged) return tab;
            const tabDirty = tab.content !== tab.savedContent;
            if (!tabDirty) {
              return {
                ...tab,
                content,
                savedContent: content,
                mtimeMs,
                sourceEncoding: nextEncoding,
                lineEnding: nextLineEnding,
                hasBom: nextHasBom,
                encodingBannerDismissed: encodingChanged && nextEncoding !== 'utf-8' ? false : tab.encodingBannerDismissed,
                externalConflict: null,
                externalConflictMtimeMs: null,
                externalConflictEncoding: null,
              };
            }
            return {
              ...tab,
              externalConflict: content,
              externalConflictMtimeMs: mtimeMs,
              externalConflictEncoding: nextEncoding ?? null,
            };
          })
        );
      }
    );

    const unsubFolder = window.folioAPI.onFolderChanged(({ folderPath: changedPath, tree }) => {
      setFolderPath((curr) => {
        if (curr && normalizePathKey(curr) === normalizePathKey(changedPath)) {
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
      pushToast(msg.toasts.folderRefreshed);
    }
  }, [folderPath, loadFolder, pushToast, msg]);

  const handleCreateFileInFolder = useCallback(
    async (fileName: string) => {
      if (!folderPath || !window.folioAPI) return;
      const res = await window.folioAPI.createFileInFolder(folderPath, fileName);
      if (!res.ok || !res.filePath) {
        pushToast(res.error || msg.toasts.createFailed, true);
        return;
      }
      await loadFolder(folderPath);
      await openFilePath(res.filePath);
      updateSettings({ viewMode: 'split' });
      pushToast(msg.toasts.createdFile(res.name || fileName));
    },
    [folderPath, loadFolder, openFilePath, updateSettings, pushToast, msg]
  );

  const handleNewBlankTab = useCallback(() => {
    const newTab: DocTab = {
      id: makeId(),
      title: msg.common.untitledMd,
      filePath: null,
      dirPath: folderPath,
      content: `# ${msg.common.untitled}\n\n`,
      savedContent: '',
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
    if (settings.viewMode === 'read') {
      updateSettings({ viewMode: 'split' });
    }
  }, [folderPath, settings.viewMode, updateSettings, msg]);

  const handleCloseTab = useCallback(
    (tabId: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      flushActiveRichEditor();
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      if (target.content !== target.savedContent) {
        const ok = window.confirm(msg.toasts.confirmCloseUnsaved(target.title));
        if (!ok) return;
      }

      setTabs((prev) => {
        if (prev.length <= 1) {
          const welcomeContent = getWelcomeMarkdown(settings.language);
          const fallback: DocTab = {
            id: makeId(),
            title: msg.common.welcomeTitle,
            filePath: null,
            dirPath: null,
            content: welcomeContent,
            savedContent: welcomeContent,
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
    [activeTabId, settings.language, msg, setTabs]
  );

  const changeTabContent = useCallback(
    (tabId: string, nextContent: string) => {
      setTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, content: nextContent } : t))
      );
    },
    [setTabs]
  );
  const handleContentChange = useCallback(
    (content: string) => changeTabContent(activeTab.id, content),
    [activeTab.id, changeTabContent]
  );

  const confirmOverwrite = useCallback(
    async (title: string): Promise<boolean> => {
      if (window.folioAPI?.confirmOverwriteConflict) {
        return window.folioAPI.confirmOverwriteConflict(title);
      }
      return window.confirm(msg.conflict.confirmOverwrite(title));
    },
    [msg]
  );

  const saveTabAs = useCallback(
    async (targetTab: DocTab): Promise<boolean> => {
      if (!window.folioAPI) return false;
      const defaultName = targetTab.title.endsWith('.md')
        ? targetTab.title
        : `${targetTab.title}.md`;
      const res = await window.folioAPI.saveAsDialog(defaultName);
      if (res.canceled) return false;
      if (!res.ok || !res.filePath) {
        pushToast(res.error || msg.toasts.saveFailed, true);
        return false;
      }

      const savedKey = normalizePathKey(res.filePath);
      const isDestination = (t: DocTab) =>
        t.id !== targetTab.id && normalizePathKey(t.filePath) === savedKey;
      flushActiveRichEditor();
      if (!tabsRef.current.some((t) => t.id === targetTab.id)) return false;
      const destination = tabsRef.current.find(isDestination);
      if (destination && destination.content !== destination.savedContent) {
        pushToast(msg.toasts.saveAsTargetDirty(destination.title), true);
        return false;
      }
      const written = await window.folioAPI.writeFile(res.filePath, targetTab.content, {
        lineEnding: targetTab.lineEnding,
        hasBom: targetTab.hasBom,
      });
      if (!written.ok) {
        pushToast(written.error || msg.toasts.saveFailed, true);
        return false;
      }
      flushActiveRichEditor();
      setTabs((prev) => {
        const other = prev.find(isDestination);
        if (other && (other.content !== other.savedContent || !prev.some((t) => t.id === targetTab.id))) {
          // Keep the destination's live draft if it changed while the write was pending.
          const observedOwnWrite = other.externalConflict === targetTab.content &&
            (!other.externalConflictEncoding || other.externalConflictEncoding === 'utf-8');
          return prev.map((t) => t.id === other.id ? {
            ...t,
            content: t.content === t.savedContent ? targetTab.content : t.content,
            savedContent: targetTab.content,
            mtimeMs: written.mtimeMs,
            sourceEncoding: 'utf-8',
            lineEnding: targetTab.lineEnding,
            hasBom: targetTab.hasBom,
            ...(observedOwnWrite && {
              externalConflict: null,
              externalConflictMtimeMs: null,
              externalConflictEncoding: null,
            }),
          } : t);
        }
        if (other) setActiveTabId((id) => id === other.id ? targetTab.id : id);
        return prev
          .filter((t) => !isDestination(t))
          .map((t) =>
            t.id === targetTab.id
              ? {
                  ...t,
                  title: res.name || t.title,
                  filePath: res.filePath!,
                  dirPath: res.dir || null,
                  savedContent: targetTab.content,
                  mtimeMs: written.mtimeMs,
                  sourceEncoding: 'utf-8',
                  encodingBannerDismissed: false,
                  isWelcome: false,
                  externalConflict: null,
                  externalConflictMtimeMs: null,
                  externalConflictEncoding: null,
                }
              : t
          );
      });
      recordRecentFile(res.filePath, res.name || defaultName);
      pushToast(msg.toasts.savedFile(res.name || defaultName));
      return true;
    },
    [setTabs, recordRecentFile, pushToast, msg]
  );

  const saveTab = useCallback(
    async (snapshot: DocTab): Promise<boolean> => {
      if (!window.folioAPI) return false;
      if (!snapshot.filePath) return saveTabAs(snapshot);

      // Never rewrite an unchanged file on disk (protects legacy/GBK files and avoids needless disk writes)
      if (
        snapshot.content === snapshot.savedContent &&
        (snapshot.externalConflict === null || snapshot.externalConflict === undefined)
      ) {
        return true;
      }

      const promptEncodingDecision = async (enc: DocTab['sourceEncoding']): Promise<'utf8' | 'save-as' | 'cancel'> => {
        const encodingLabel = enc || 'unknown';
        if (window.folioAPI?.confirmEncodingSave) {
          return window.folioAPI.confirmEncodingSave(snapshot.title, encodingLabel);
        }
        return window.confirm(msg.encoding.confirmConvert(snapshot.title, encodingLabel))
          ? 'utf8'
          : 'cancel';
      };

      // If this file was decoded from a legacy non-UTF-8 encoding (e.g. GBK/UTF-16), confirm before converting to UTF-8
      let encodingConfirmed = false;
      if (snapshot.sourceEncoding && snapshot.sourceEncoding !== 'utf-8') {
        const encChoice = await promptEncodingDecision(snapshot.sourceEncoding);
        if (encChoice === 'cancel') return false;
        if (encChoice === 'save-as') {
          return saveTabAs(snapshot);
        }
        encodingConfirmed = true;
      }

      let forceWrite = false;
      let confirmedDiskContent: string | undefined;
      let confirmedDiskEncoding: DocTab['sourceEncoding'];

      if (snapshot.externalConflict !== null && snapshot.externalConflict !== undefined) {
        const ok = await confirmOverwrite(snapshot.title);
        if (!ok) return false;
        forceWrite = true;
        confirmedDiskContent = snapshot.externalConflict;
        confirmedDiskEncoding = snapshot.externalConflictEncoding ?? undefined;
      }

      const writePayload = () =>
        window.folioAPI!.writeFile(snapshot.filePath!, snapshot.content, {
          lineEnding: snapshot.lineEnding || '\n',
          hasBom: Boolean(snapshot.hasBom),
          expectedMtimeMs: snapshot.mtimeMs,
          expectedSavedContent: snapshot.savedContent,
          expectedEncoding: encodingConfirmed ? undefined : snapshot.sourceEncoding,
          expectedExists: true,
          confirmedDiskContent,
          confirmedDiskEncoding,
          force: forceWrite,
        });

      let res = await writePayload();

      // Handle disk-level guards (deleted/renamed externally, background encoding change, or secondary conflict)
      for (let attempt = 0; attempt < 3 && !res.ok; attempt++) {
        if (res.missingOnDisk) {
          const recreate = window.folioAPI.confirmMissingFile
            ? await window.folioAPI.confirmMissingFile(snapshot.title)
            : window.confirm(msg.conflict.confirmOverwrite(snapshot.title));
          if (!recreate) return false;
          forceWrite = true;
          confirmedDiskContent = undefined;
          confirmedDiskEncoding = undefined;
          res = await writePayload();
          continue;
        }

        if (res.encodingChanged && res.diskEncoding) {
          const detectedEnc = res.diskEncoding;
          setTabs((prev) =>
            prev.map((t) =>
              t.id === snapshot.id
                ? {
                    ...t,
                    sourceEncoding: detectedEnc,
                    encodingBannerDismissed: false,
                  }
                : t
            )
          );
          const encChoice = await promptEncodingDecision(detectedEnc);
          if (encChoice === 'cancel') return false;
          if (encChoice === 'save-as') {
            return saveTabAs(snapshot);
          }
          encodingConfirmed = true;
          res = await writePayload();
          continue;
        }

        if (res.conflict) {
          setTabs((prev) =>
            prev.map((t) =>
              t.id === snapshot.id
                ? {
                    ...t,
                    externalConflict: res.diskContent ?? t.externalConflict,
                    externalConflictMtimeMs: res.diskMtimeMs ?? t.externalConflictMtimeMs,
                    externalConflictEncoding: res.diskEncoding ?? t.externalConflictEncoding,
                  }
                : t
            )
          );
          const ok = await confirmOverwrite(snapshot.title);
          if (!ok) return false;
          forceWrite = true;
          confirmedDiskContent = res.diskContent;
          confirmedDiskEncoding = res.diskEncoding;
          res = await writePayload();
          continue;
        }

        break;
      }

      if (!res.ok) {
        pushToast(res.error || msg.toasts.saveFailed, true);
        return false;
      }
      setTabs((prev) =>
        prev.map((t) =>
          t.id === snapshot.id
            ? {
                ...t,
                savedContent: snapshot.content,
                mtimeMs: res.mtimeMs,
                sourceEncoding: 'utf-8',
                encodingBannerDismissed: false,
                externalConflict: null,
                externalConflictMtimeMs: null,
                externalConflictEncoding: null,
              }
            : t
        )
      );
      pushToast(msg.toasts.savedFile(snapshot.title));
      return true;
    },
    [setTabs, saveTabAs, confirmOverwrite, pushToast, msg]
  );

  const requestSave = useCallback((tabId: string, saveAs = false) => {
    const result = saveQueue.current.then(async () => {
      flushActiveRichEditor();
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return false;
      return saveAs ? saveTabAs(tab) : saveTab(tab);
    }).catch((error: unknown) => {
      pushToast(error instanceof Error ? error.message : msg.toasts.saveFailed, true);
      return false;
    });
    saveQueue.current = result.then(() => {});
    return result;
  }, [saveTab, saveTabAs, pushToast, msg]);

  const handleSaveAs = useCallback(() => requestSave(activeTab.id, true), [requestSave, activeTab.id]);
  const handleSave = useCallback(() => requestSave(activeTab.id), [requestSave, activeTab.id]);

  const getDirtyTabs = useCallback(() => {
    flushActiveRichEditor();
    return tabsRef.current.filter((t) => t.content !== t.savedContent);
  }, []);

  const confirmEditsBeforeExit = useCallback(async () => {
    await saveQueue.current;
    const dirty = getDirtyTabs();
    if (!dirty.length) return true;
    const choice = window.folioAPI?.confirmUnsavedClose
      ? await window.folioAPI.confirmUnsavedClose(dirty.map((t) => t.title))
      : window.confirm(msg.toasts.confirmCloseUnsaved(dirty[0].title)) ? 'discard' : 'cancel';
    if (choice !== 'save') return choice === 'discard';
    for (const tab of dirty) {
      if (!await requestSave(tab.id)) return false;
    }
    return getDirtyTabs().length === 0;
  }, [getDirtyTabs, requestSave, msg]);

  // Guard main window close against losing unsaved changes
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (window.folioAPI?.onRequestClose) return; // Handled via native Electron close dialog
      const hasDirty = getDirtyTabs().length > 0;
      if (hasDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    const unsubClose = window.folioAPI?.onRequestClose?.(async () => {
      if (closingInProgressRef.current) return;
      closingInProgressRef.current = true;
      try {
        if (await confirmEditsBeforeExit()) {
          await window.folioAPI?.confirmClose?.();
        }
      } finally {
        closingInProgressRef.current = false;
      }
    });

    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      unsubClose?.();
    };
  }, [getDirtyTabs, confirmEditsBeforeExit]);

  const handleExportPdf = useCallback(async () => {
    if (!window.folioAPI || isExporting) return;
    setIsExporting(true);
    try {
      const { buildStandaloneHtml } = await import('../lib/exportHtml');
      const baseName = activeTab.title.replace(/\.(md|markdown|mdx|txt)$/i, '');
      const freshHtml = previewArticleRef.current
        ? rendered.html
        : renderMarkdown(activeTab.content, activeTab.dirPath, settings.language).html;
      const html = await buildStandaloneHtml(
        previewArticleRef.current,
        freshHtml,
        baseName,
        settings,
        true
      );
      const res = await window.folioAPI.exportPdf(html, baseName);
      if (res.canceled) return;
      if (res.ok) pushToast(msg.toasts.pdfExported);
      else pushToast(res.error || msg.toasts.pdfExportFailed, true);
    } finally {
      setIsExporting(false);
    }
  }, [activeTab.title, activeTab.content, activeTab.dirPath, rendered.html, settings, isExporting, pushToast, msg]);

  const handleExportHtml = useCallback(async () => {
    if (!window.folioAPI || isExporting) return;
    setIsExporting(true);
    try {
      const { buildStandaloneHtml } = await import('../lib/exportHtml');
      const baseName = activeTab.title.replace(/\.(md|markdown|mdx|txt)$/i, '');
      const freshHtml = previewArticleRef.current
        ? rendered.html
        : renderMarkdown(activeTab.content, activeTab.dirPath, settings.language).html;
      const html = await buildStandaloneHtml(
        previewArticleRef.current,
        freshHtml,
        baseName,
        settings,
        false
      );
      const res = await window.folioAPI.exportHtml(html, baseName);
      if (res.canceled) return;
      if (res.ok) pushToast(msg.toasts.htmlExported);
      else pushToast(res.error || msg.toasts.htmlExportFailed, true);
    } finally {
      setIsExporting(false);
    }
  }, [activeTab.title, activeTab.content, activeTab.dirPath, rendered.html, settings, isExporting, pushToast, msg]);

  const handleDownloadUpdate = useCallback(async () => {
    if (!availableUpdate || !window.folioAPI) return;
    if (!availableUpdate.canInstallInApp || !window.folioAPI.downloadUpdate) {
      window.folioAPI.openExternal(availableUpdate.releaseUrl);
      return;
    }
    setUpdateProgress({
      phase: 'downloading',
      version: availableUpdate.version,
      percent: 0,
    });
    const res = await window.folioAPI.downloadUpdate(availableUpdate);
    if (!res.ok) {
      setUpdateProgress(null);
      pushToast(
        res.error ? `${msg.status.updateDownloadFailed}: ${res.error}` : msg.status.updateDownloadFailed,
        true
      );
    }
  }, [availableUpdate, pushToast, msg]);

  const handleInstallUpdate = useCallback(async () => {
    if (!window.folioAPI?.installUpdate) return;
    if (!await confirmEditsBeforeExit()) return;

    const res = await window.folioAPI.installUpdate();
    if (!res.ok && availableUpdate) {
      setUpdateProgress(null);
      pushToast(res.error || msg.status.updateDownloadFailed, true);
      window.folioAPI.openExternal(availableUpdate.releaseUrl);
    }
  }, [confirmEditsBeforeExit, availableUpdate, pushToast, msg]);

  const handleJumpToHeading = useCallback(
    (id: string) => {
      const tocItem = rendered.toc.find((t) => t.id === id);
      const targetLine = tocItem?.line;
      const token = Date.now() + Math.random();

      if (settings.viewMode === 'edit') {
        updateSettings({ viewMode: 'split' });
        if (typeof targetLine === 'number') {
          setEditorScrollRequest({ line: targetLine, token });
        }
        setPreviewScrollRequest({ id, token, instant: true });
      } else if (settings.viewMode === 'split') {
        if (typeof targetLine === 'number') {
          setEditorScrollRequest({ line: targetLine, token });
        }
        setPreviewScrollRequest({ id, token, instant: false });
      } else {
        setPreviewScrollRequest({ id, token, instant: false });
      }
      setActiveHeadingId(id);
    },
    [rendered.toc, settings.viewMode, updateSettings]
  );

  const handleFindMatchCount = useCallback((c: number) => {
    setFindMatchCount(c);
    setFindIndex((curr) => (c > 0 ? Math.min(curr, c - 1) : 0));
  }, []);

  const handleOpenRelativeLink = useCallback(
    async (resolvedPath: string, hash?: string) => {
      if (!window.folioAPI) return;
      const st = await window.folioAPI.statPath(resolvedPath);
      if (st.ok && st.isDirectory) {
        await loadFolder(resolvedPath);
        return;
      }
      if (st.ok && st.isFile) {
        const ext = (st.ext || '').toLowerCase();
        if (!TEXT_DOC_EXTENSIONS.has(ext)) {
          const opened = await window.folioAPI.openLocalPath?.(resolvedPath);
          if (!opened) {
            pushToast(msg.toasts.cannotOpenFile, true);
          }
          return;
        }
        await openFilePath(resolvedPath);
        if (hash) {
          setTimeout(() => {
            try {
              const targetId = decodeURIComponent(hash);
              const dest = previewArticleRef.current?.querySelector(
                `[id="${CSS.escape(targetId)}"]`
              );
              dest?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } catch {
              // ignore invalid hash
            }
          }, 120);
        }
      } else {
        pushToast(msg.toasts.cannotOpenFile, true);
      }
    },
    [loadFolder, openFilePath, pushToast, msg]
  );

  const handleToggleTask = useCallback(
    (line: number) => {
      if (activeTab.content !== deferredContent) return;
      handleContentChange(toggleTaskAtLine(activeTab.content, line));
    },
    [activeTab.content, deferredContent, handleContentChange]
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
      className={`app-shell ${settings.focusMode ? 'focus-mode' : ''} ${!showSidebar ? 'sidebar-collapsed' : ''}`}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {showSidebar && (
        <Sidebar
          language={settings.language}
          isMac={isMac}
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
          onRemoveRecentFile={handleRemoveRecentFile}
          onClearRecentFiles={handleClearRecentFiles}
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
                  {tabDirty && <span className="dirty-dot" title={msg.common.unsaved} />}
                  <span className="doc-tab-title">
                    {tab.title.replace(/\.(md|markdown)$/i, '')}
                  </span>
                  <button
                    type="button"
                    className="tab-close"
                    onClick={(e) => handleCloseTab(tab.id, e)}
                    title={msg.common.closeTabTitle}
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
              title={msg.sidebar.newDocTitle}
            >
              <Plus size={13.5} />
            </button>
          </div>
        )}

        {activeTab.externalConflict !== null && activeTab.externalConflict !== undefined && (
          <div className="conflict-banner">
            <span>{msg.conflict.message}</span>
            <div className="conflict-actions">
              <button
                type="button"
                className="icon-btn primary"
                onClick={() => {
                  const latest = activeTab.externalConflict!;
                  const latestMtime = activeTab.externalConflictMtimeMs ?? activeTab.mtimeMs;
                  const latestEncoding = activeTab.externalConflictEncoding ?? activeTab.sourceEncoding;
                  setTabs((prev) =>
                    prev.map((t) =>
                      t.id === activeTab.id
                        ? {
                            ...t,
                            content: latest,
                            savedContent: latest,
                            mtimeMs: latestMtime,
                            sourceEncoding: latestEncoding,
                            encodingBannerDismissed:
                              latestEncoding && latestEncoding !== 'utf-8' ? false : t.encodingBannerDismissed,
                            externalConflict: null,
                            externalConflictMtimeMs: null,
                            externalConflictEncoding: null,
                          }
                        : t
                    )
                  );
                  pushToast(msg.conflict.reloaded);
                }}
              >
                {msg.conflict.reload}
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
                {msg.conflict.keepLocal}
              </button>
            </div>
          </div>
        )}

        {activeTab.sourceEncoding &&
          activeTab.sourceEncoding !== 'utf-8' &&
          !activeTab.encodingBannerDismissed && (
            <div className="conflict-banner encoding-banner">
              <span>
                {activeTab.sourceEncoding === 'gb18030'
                  ? msg.encoding.bannerGb18030
                  : msg.encoding.bannerUnknown}
              </span>
              <div className="conflict-actions">
                <button type="button" className="icon-btn primary" onClick={handleSaveAs}>
                  {msg.encoding.saveAsUtf8}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setTabs((prev) =>
                      prev.map((t) =>
                        t.id === activeTab.id ? { ...t, encodingBannerDismissed: true } : t
                      )
                    );
                  }}
                >
                  {msg.encoding.dismiss}
                </button>
              </div>
            </div>
          )}

        <div className="stage-body">
          {findOpen && (
            <FindBar
              language={settings.language}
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
                    <div className="rich-editor-loading">{msg.editor.loadingRichEditor}</div>
                  }
                >
                  <RichEditorPane
                    language={settings.language}
                    tabId={activeTab.id}
                    value={activeTab.content}
                    dirPath={activeTab.dirPath}
                    fontSize={settings.fontSize}
                    editorMode={settings.editorMode}
                    findQuery={findQuery}
                    findIndex={findIndex}
                    onFindMatchCount={handleFindMatchCount}
                    onChangeEditorMode={(mode) => updateSettings({ editorMode: mode })}
                    onChange={changeTabContent}
                  />
                </Suspense>
              ) : (
                <EditorPane
                  key={activeTab.id}
                  tabId={activeTab.id}
                  language={settings.language}
                  value={activeTab.content}
                  solo={settings.viewMode === 'edit'}
                  editorMode={settings.editorMode}
                  findQuery={settings.viewMode === 'edit' ? findQuery : ''}
                  findIndex={findIndex}
                  scrollToLineRequest={editorScrollRequest}
                  onFindMatchCount={settings.viewMode === 'edit' ? handleFindMatchCount : undefined}
                  onChangeEditorMode={(mode) => updateSettings({ editorMode: mode })}
                  onChange={handleContentChange}
                  onScrollRatio={settings.viewMode === 'split' ? handleEditorScrollSync : undefined}
                />
              ))}

            {showPreview && (
              <PreviewPane
                language={settings.language}
                html={rendered.html}
                dirPath={activeTab.dirPath}
                toc={rendered.toc}
                theme={settings.theme}
                fontSize={settings.fontSize}
                fontStyle={settings.fontStyle}
                customFontFamily={settings.customFontFamily}
                contentWidth={settings.contentWidth}
                findQuery={findQuery}
                findIndex={findIndex}
                scrollToHeadingRequest={previewScrollRequest}
                onFindMatchCount={handleFindMatchCount}
                onActiveHeadingChange={setActiveHeadingId}
                onScrolledChange={setIsScrolled}
                onToggleTask={handleToggleTask}
                onOpenRelativeLink={handleOpenRelativeLink}
                scrollContainerRef={previewScrollRef}
                articleRef={previewArticleRef}
              />
            )}
          </div>

          {showOutlineRail && (
            <OutlinePanel
              language={settings.language}
              toc={rendered.toc}
              activeHeadingId={activeHeadingId}
              onJumpToHeading={handleJumpToHeading}
            />
          )}
        </div>

        <StatusBar
          language={settings.language}
          availableUpdate={availableUpdate}
          updateProgress={updateProgress}
          onDownloadUpdate={handleDownloadUpdate}
          onInstallUpdate={handleInstallUpdate}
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
            <div className="drop-card-title">{msg.drop.title}</div>
            <div className="drop-card-sub">{msg.drop.subtitle}</div>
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
