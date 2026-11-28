import React from 'react';
import { getMessages } from '../lib/i18n';
import type { DocTab, Language } from '../types';

interface StatusBarProps {
  language: Language;
  tab: DocTab;
  isDirty: boolean;
  wordCount: number;
  charCount: number;
  readingMinutes: number;
  onRevealPath: (filePath: string) => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  language,
  tab,
  isDirty,
  wordCount,
  readingMinutes,
  onRevealPath,
}) => {
  const msg = getMessages(language);

  return (
    <footer className="quiet-footer">
      <div className="status-group">
        {tab.filePath ? (
          <span
            className="status-path"
            title={msg.status.revealTooltip(tab.filePath)}
            onClick={() => onRevealPath(tab.filePath!)}
          >
            <span className="status-dot-live" title={msg.status.liveWatchTooltip} />
            {tab.filePath}
          </span>
        ) : (
          <span>{tab.isWelcome ? msg.status.sampleDoc : msg.status.draft}</span>
        )}
        {isDirty && <span style={{ color: 'var(--accent)' }}>{msg.common.unsaved}</span>}
      </div>

      <div className="status-group">
        <span>{msg.status.wordCount(wordCount)}</span>
        <span>·</span>
        <span>{msg.status.readingTime(readingMinutes)}</span>
      </div>
    </footer>
  );
};
