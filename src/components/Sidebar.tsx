import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { getMessages } from '../lib/i18n';
import type { FileTreeNode, Language, RecentFile, SidebarTab, TocItem } from '../types';

interface SidebarProps {
  language: Language;
  isMac?: boolean;
  activeTab: SidebarTab;
  onSelectTab: (tab: SidebarTab) => void;
  folderPath: string | null;
  folderName: string | null;
  tree: FileTreeNode[];
  activeFilePath: string | null;
  recentFiles: RecentFile[];
  toc: TocItem[];
  activeHeadingId: string | null;
  onOpenFile: () => void;
  onOpenFolder: () => void;
  onNewBlankTab: () => void;
  onRefreshFolder: () => void;
  onOpenFilePath: (filePath: string) => void;
  onRemoveRecentFile: (filePath: string) => void;
  onClearRecentFiles: () => void;
  onCreateFileInFolder: (fileName: string) => Promise<void>;
  onJumpToHeading: (id: string) => void;
  onCollapse: () => void;
}

function filterTree(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const result: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.type === 'file') {
      if (node.name.toLowerCase().includes(q)) result.push(node);
    } else if (node.children) {
      const filteredChildren = filterTree(node.children, q);
      if (filteredChildren.length > 0 || node.name.toLowerCase().includes(q)) {
        result.push({
          ...node,
          children: filteredChildren.length > 0 ? filteredChildren : node.children,
        });
      }
    }
  }
  return result;
}

export const Sidebar: React.FC<SidebarProps> = ({
  language,
  isMac = false,
  activeTab,
  onSelectTab,
  folderPath,
  folderName,
  tree,
  activeFilePath,
  recentFiles,
  toc,
  activeHeadingId,
  onOpenFile,
  onOpenFolder,
  onNewBlankTab,
  onRefreshFolder,
  onOpenFilePath,
  onRemoveRecentFile,
  onClearRecentFiles,
  onCreateFileInFolder,
  onJumpToHeading,
  onCollapse,
}) => {
  const [filterText, setFilterText] = useState('');
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const msg = getMessages(language);

  const filteredTree = useMemo(() => filterTree(tree, filterText), [tree, filterText]);

  const duplicateRecentNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of recentFiles) {
      const display = item.name.replace(/\.(md|markdown)$/i, '').toLowerCase();
      counts.set(display, (counts.get(display) || 0) + 1);
    }
    const dups = new Set<string>();
    for (const [name, count] of counts) {
      if (count > 1) dups.add(name);
    }
    return dups;
  }, [recentFiles]);

  const getParentFolderHint = (filePath: string): string => {
    const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : '';
  };

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFileName.trim()) {
      setCreatingFile(false);
      return;
    }
    await onCreateFileInFolder(newFileName.trim());
    setNewFileName('');
    setCreatingFile(false);
  };

  const renderNodes = (nodes: FileTreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      if (node.type === 'folder') {
        const isCollapsed = !filterText.trim() && collapsedDirs.has(node.path);
        return (
          <div key={node.path}>
            <button
              type="button"
              className="tree-row"
              style={{ paddingLeft: `${8 + depth * 13}px` }}
              onClick={() => toggleDir(node.path)}
              title={node.path}
            >
              {isCollapsed ? (
                <ChevronRight size={12.5} strokeWidth={1.7} />
              ) : (
                <ChevronDown size={12.5} strokeWidth={1.7} />
              )}
              {isCollapsed ? (
                <Folder size={13.5} strokeWidth={1.6} style={{ flexShrink: 0, opacity: 0.72 }} />
              ) : (
                <FolderOpen size={13.5} strokeWidth={1.6} style={{ flexShrink: 0, opacity: 0.9 }} />
              )}
              <span className="tree-row-name">{node.name}</span>
            </button>
            {!isCollapsed && node.children && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const isActive =
        activeFilePath &&
        node.path.replace(/\\/g, '/').toLowerCase() ===
          activeFilePath.replace(/\\/g, '/').toLowerCase();
      return (
        <button
          key={node.path}
          type="button"
          className={`tree-row ${isActive ? 'active' : ''}`}
          style={{ paddingLeft: `${22 + depth * 13}px` }}
          onClick={() => onOpenFilePath(node.path)}
          title={node.path}
        >
          <FileText size={13} strokeWidth={1.6} style={{ flexShrink: 0, opacity: isActive ? 0.9 : 0.55 }} />
          <span className="tree-row-name">{node.name.replace(/\.(md|markdown)$/i, '')}</span>
        </button>
      );
    });
  };

  return (
    <aside className="sidebar">
      {/* Full-height top bar inside sidebar (Claude Desktop style) */}
      <div className="sidebar-top">
        <div className="brand-wordmark">
          <span className="brand-monogram" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <rect x="2.25" y="1.75" width="11.5" height="12.5" rx="2.25" stroke="currentColor" strokeWidth="1.35" />
              <path d="M5.25 5.5H10.75M5.25 8.25H10.75M5.25 11H8.25" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
            </svg>
          </span>
          <span>Folio</span>
          <span className="brand-version">v{__APP_VERSION__}</span>
        </div>
        <div className="sidebar-top-actions no-drag">
          <button
            type="button"
            className="icon-btn"
            data-action="collapse-sidebar"
            style={{ height: 26, minWidth: 26, padding: 0 }}
            onClick={onCollapse}
            title={msg.topbar.collapseSidebar}
          >
            <PanelLeftClose size={14.5} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      {/* Quiet underline nav tabs */}
      <div className="sidebar-nav-tabs">
        <button
          type="button"
          className={`sidebar-nav-tab ${activeTab === 'files' ? 'active' : ''}`}
          onClick={() => onSelectTab('files')}
        >
          {msg.sidebar.files}
        </button>
        <button
          type="button"
          className={`sidebar-nav-tab ${activeTab === 'outline' ? 'active' : ''}`}
          onClick={() => onSelectTab('outline')}
        >
          {msg.sidebar.outline}
        </button>
      </div>

      {activeTab === 'files' ? (
        <>
          {folderPath && (
            <>
              <div className="sidebar-toolbar">
                <span className="folder-badge" title={folderPath}>
                  {folderName || folderPath}
                </span>
                <div className="sidebar-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ height: 24, minWidth: 24, padding: 0 }}
                    onClick={() => setCreatingFile((v) => !v)}
                    title={msg.sidebar.newFileInFolder}
                  >
                    <FilePlus2 size={13.5} strokeWidth={1.6} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ height: 24, minWidth: 24, padding: 0 }}
                    onClick={onRefreshFolder}
                    title={msg.common.refresh}
                  >
                    <RefreshCw size={12.5} strokeWidth={1.6} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ height: 24, minWidth: 24, padding: 0 }}
                    onClick={onOpenFolder}
                    title={msg.sidebar.switchFolder}
                  >
                    <FolderOpen size={13.5} strokeWidth={1.6} />
                  </button>
                </div>
              </div>

              {creatingFile && (
                <form className="new-file-box" onSubmit={handleCreateSubmit}>
                  <input
                    className="new-file-input"
                    autoFocus
                    placeholder={msg.sidebar.newFilePlaceholder}
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setCreatingFile(false);
                        setNewFileName('');
                      }
                    }}
                  />
                </form>
              )}

              <div className="sidebar-search">
                <div className="sidebar-search-wrap">
                  <Search size={12.5} strokeWidth={1.65} className="sidebar-search-icon" />
                  <input
                    className="sidebar-search-input"
                    placeholder={msg.sidebar.filterPlaceholder}
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                  />
                </div>
              </div>
            </>
          )}

          <div className="sidebar-body">
            {folderPath ? (
              filteredTree.length > 0 ? (
                renderNodes(filteredTree)
              ) : (
                <div className="sidebar-empty">
                  {filterText.trim() ? msg.sidebar.noMatchingDocs : msg.sidebar.noMarkdownInFolder}
                </div>
              )
            ) : (
              <div className="sidebar-empty">
                <div className="sidebar-empty-title">{msg.sidebar.noFolderOpen}</div>
                <div>{msg.sidebar.dropHint}</div>
                <div className="sidebar-empty-actions">
                  <button type="button" className="sidebar-action-btn" onClick={onOpenFolder}>
                    <FolderOpen size={13.5} strokeWidth={1.6} />
                    <span>{msg.sidebar.openFolder}</span>
                    <span className="shortcut-hint">{isMac ? '⌘⇧O' : 'Ctrl+Shift+O'}</span>
                  </button>
                  <button type="button" className="sidebar-action-btn" onClick={onOpenFile}>
                    <FileText size={13.5} strokeWidth={1.6} />
                    <span>{msg.sidebar.openDocument}</span>
                    <span className="shortcut-hint">{isMac ? '⌘O' : 'Ctrl+O'}</span>
                  </button>
                </div>
              </div>
            )}

            {recentFiles.length > 0 && (
              <div className="recent-section">
                <div className="sidebar-section-header">
                  <span className="sidebar-section-title">{msg.sidebar.recent}</span>
                  <button
                    type="button"
                    className="recent-clear-btn"
                    onClick={onClearRecentFiles}
                    title={msg.sidebar.clearRecent}
                  >
                    {msg.sidebar.clearRecent}
                  </button>
                </div>
                {recentFiles.map((item) => {
                  const isActive =
                    activeFilePath &&
                    item.path.replace(/\\/g, '/').toLowerCase() ===
                      activeFilePath.replace(/\\/g, '/').toLowerCase();
                  const displayName = item.name.replace(/\.(md|markdown)$/i, '');
                  const parentHint = duplicateRecentNames.has(displayName.toLowerCase())
                    ? getParentFolderHint(item.path)
                    : '';
                  return (
                    <div key={item.path} className={`recent-row ${isActive ? 'active' : ''}`}>
                      <button
                        type="button"
                        className={`tree-row recent-open-btn ${isActive ? 'active' : ''}`}
                        onClick={() => onOpenFilePath(item.path)}
                        title={item.path}
                      >
                        <Clock size={12.5} strokeWidth={1.6} style={{ flexShrink: 0, opacity: 0.55 }} />
                        <span className="tree-row-name">{displayName}</span>
                        {parentHint && <span className="recent-parent-hint">{parentHint}</span>}
                      </button>
                      <button
                        type="button"
                        className="recent-remove-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveRecentFile(item.path);
                        }}
                        title={msg.sidebar.removeRecentTitle}
                        aria-label={`${msg.sidebar.removeRecentTitle}: ${displayName}`}
                      >
                        <X size={11.5} strokeWidth={1.7} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="sidebar-body">
          {toc.length === 0 ? (
            <div className="toc-empty">{msg.sidebar.noOutline}</div>
          ) : (
            toc.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`toc-item ${activeHeadingId === item.id ? 'active' : ''}`}
                style={{ paddingLeft: `${8 + (item.level - 1) * 11}px` }}
                onClick={() => onJumpToHeading(item.id)}
                title={item.text}
              >
                {item.text}
              </button>
            ))
          )}
        </div>
      )}

      {/* Subtle pinned bottom bar for file/new triggers */}
      <div className="sidebar-footer">
        <button
          type="button"
          className="sidebar-footer-btn"
          onClick={onOpenFile}
          title={msg.sidebar.openFileTitle}
        >
          <FileText size={13} strokeWidth={1.6} />
          <span>{msg.sidebar.open}</span>
        </button>
        <button
          type="button"
          className="sidebar-footer-btn"
          onClick={onNewBlankTab}
          title={msg.sidebar.newDocTitle}
        >
          <Plus size={13.5} strokeWidth={1.6} />
          <span>{msg.sidebar.newBtn}</span>
        </button>
      </div>
    </aside>
  );
};
