export type ThemeId = 'claude-light' | 'claude-dark' | 'sepia' | 'midnight';
export type FontStyle = 'editorial' | 'serif' | 'sans';
export type ViewMode = 'read' | 'split' | 'edit';
export type EditorMode = 'wysiwyg' | 'source';
export type ContentWidth = 'narrow' | 'comfortable' | 'wide' | 'full';
export type SidebarTab = 'files' | 'outline';
export type Language = 'zh-CN' | 'en';

export interface UpdateInfo {
  version: string;
  releaseUrl: string;
  assetName?: string;
  downloadUrl?: string;
  assetSize?: number;
  assetDigest?: string;
  canInstallInApp?: boolean;
}

export interface UpdateProgress {
  phase: 'downloading' | 'verifying' | 'ready' | 'error';
  version: string;
  downloaded?: number;
  total?: number;
  percent?: number;
  error?: string;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'folder' | 'file';
  ext?: string;
  children?: FileTreeNode[];
}

export interface TocItem {
  id: string;
  text: string;
  level: number;
  line?: number;
}

export type FileEncoding = 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be' | 'unknown';
export type LineEnding = '\n' | '\r\n';

export interface DocTab {
  id: string;
  title: string;
  filePath: string | null;
  dirPath: string | null;
  content: string;
  savedContent: string;
  mtimeMs?: number;
  sourceEncoding?: FileEncoding;
  lineEnding?: LineEnding;
  hasBom?: boolean;
  encodingBannerDismissed?: boolean;
  isWelcome?: boolean;
  externalConflict?: string | null;
  externalConflictMtimeMs?: number | null;
  externalConflictEncoding?: FileEncoding | null;
}

export interface RecentFile {
  path: string;
  name: string;
  openedAt: number;
}

export interface AppSettings {
  theme: ThemeId;
  fontStyle: FontStyle;
  fontSize: number; // 14 - 22
  contentWidth: ContentWidth;
  language: Language;
  showLeftSidebar: boolean;
  showRightOutline: boolean;
  leftSidebarTab: SidebarTab;
  viewMode: ViewMode;
  editorMode: EditorMode;
  focusMode: boolean;
  lastFolderPath: string | null;
  recentFiles: RecentFile[];
}

export interface FolioAPI {
  platform?: string;
  openFileDialog: () => Promise<string[] | null>;
  readFile: (filePath: string) => Promise<{
    ok: boolean;
    filePath?: string;
    name?: string;
    dir?: string;
    content?: string;
    encoding?: FileEncoding;
    lineEnding?: LineEnding;
    hasBom?: boolean;
    mtimeMs?: number;
    size?: number;
    error?: string;
  }>;
  writeFile: (
    filePath: string,
    content: string,
    options?: {
      lineEnding?: LineEnding;
      hasBom?: boolean;
      expectedMtimeMs?: number;
      expectedSavedContent?: string;
      expectedEncoding?: FileEncoding;
      expectedExists?: boolean;
      confirmedDiskContent?: string;
      confirmedDiskEncoding?: FileEncoding;
      force?: boolean;
    }
  ) => Promise<{
    ok: boolean;
    filePath?: string;
    mtimeMs?: number;
    conflict?: boolean;
    encodingChanged?: boolean;
    missingOnDisk?: boolean;
    diskContent?: string;
    diskEncoding?: FileEncoding;
    diskLineEnding?: LineEnding;
    diskHasBom?: boolean;
    diskMtimeMs?: number;
    error?: string;
  }>;
  saveAsDialog: (
    defaultName: string,
    content: string,
    options?: { lineEnding?: LineEnding; hasBom?: boolean }
  ) => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    name?: string;
    dir?: string;
    mtimeMs?: number;
    error?: string;
  }>;
  createFileInFolder: (
    folderPath: string,
    fileName: string,
    initialContent?: string
  ) => Promise<{ ok: boolean; filePath?: string; name?: string; content?: string; error?: string }>;
  revealInExplorer: (targetPath: string) => Promise<boolean>;

  openFolderDialog: () => Promise<{
    folderPath: string;
    name: string;
    tree: FileTreeNode[];
  } | null>;
  readFolderTree: (folderPath: string) => Promise<{
    ok: boolean;
    folderPath?: string;
    name?: string;
    tree?: FileTreeNode[];
    error?: string;
  }>;
  statPath: (targetPath: string) => Promise<{
    ok: boolean;
    isDirectory?: boolean;
    isFile?: boolean;
    ext?: string;
  }>;

  watchFile: (filePath: string | null) => Promise<boolean>;
  watchFolder: (folderPath: string | null) => Promise<boolean>;

  exportPdf: (
    html: string,
    defaultName: string
  ) => Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>;
  exportHtml: (
    html: string,
    defaultName: string
  ) => Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>;

  setThemeOverlay: (color: string, symbolColor: string) => Promise<void>;
  checkForUpdate: () => Promise<UpdateInfo | null | undefined>;
  downloadUpdate?: (update: UpdateInfo) => Promise<{ ok: boolean; installerPath?: string; error?: string }>;
  installUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  onUpdateProgress?: (cb: (progress: UpdateProgress) => void) => () => void;
  setLanguage?: (language: Language) => Promise<void>;
  confirmUnsavedClose?: (titles: string[]) => Promise<'save' | 'discard' | 'cancel'>;
  confirmOverwriteConflict?: (title: string) => Promise<boolean>;
  confirmEncodingSave?: (title: string, encoding: FileEncoding) => Promise<'utf8' | 'save-as' | 'cancel'>;
  confirmMissingFile?: (title: string) => Promise<boolean>;
  confirmClose?: () => Promise<void>;
  openExternal: (url: string) => Promise<boolean>;
  openLocalPath?: (targetPath: string) => Promise<boolean>;
  getInitialPath: () => Promise<string | null>;
  getPathForFile: (file: File) => string;

  onFileExternalChange: (
    cb: (payload: {
      filePath: string;
      content: string;
      encoding?: FileEncoding;
      lineEnding?: LineEnding;
      hasBom?: boolean;
      mtimeMs: number;
    }) => void
  ) => () => void;
  onFolderChanged: (
    cb: (payload: { folderPath: string; tree: FileTreeNode[] }) => void
  ) => () => void;
  onOpenPathFromOS: (cb: (targetPath: string) => void) => () => void;
  onRequestClose?: (cb: () => void) => () => void;
}

declare global {
  const __APP_VERSION__: string;
  interface Window {
    folioAPI?: FolioAPI;
  }
}
