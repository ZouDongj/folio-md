import React from 'react';
import type { DocTab } from '../types';

interface StatusBarProps {
  tab: DocTab;
  isDirty: boolean;
  wordCount: number;
  charCount: number;
  readingMinutes: number;
  onRevealPath: (filePath: string) => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  tab,
  isDirty,
  wordCount,
  readingMinutes,
  onRevealPath,
}) => {
  return (
    <footer className="quiet-footer">
      <div className="status-group">
        {tab.filePath ? (
          <span
            className="status-path"
            title={`${tab.filePath}（点击在资源管理器中打开）`}
            onClick={() => onRevealPath(tab.filePath!)}
          >
            <span className="status-dot-live" title="已启用本地实时监听" />
            {tab.filePath}
          </span>
        ) : (
          <span>{tab.isWelcome ? '示例文档' : '草稿'}</span>
        )}
        {isDirty && <span style={{ color: 'var(--accent)' }}>未保存</span>}
      </div>

      <div className="status-group">
        <span>{wordCount.toLocaleString()} 字</span>
        <span>·</span>
        <span>约 {readingMinutes} 分钟</span>
      </div>
    </footer>
  );
};
