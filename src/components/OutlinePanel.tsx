import React from 'react';
import { getMessages } from '../lib/i18n';
import type { Language, TocItem } from '../types';

interface OutlinePanelProps {
  language: Language;
  toc: TocItem[];
  activeHeadingId: string | null;
  onJumpToHeading: (id: string) => void;
}

export const OutlinePanel: React.FC<OutlinePanelProps> = ({
  language,
  toc,
  activeHeadingId,
  onJumpToHeading,
}) => {
  if (toc.length === 0) return null;
  const msg = getMessages(language);

  return (
    <aside className="outline-rail" aria-label={msg.outline.ariaLabel}>
      <div className="outline-rail-title">{msg.outline.title}</div>
      <div className="outline-rail-list">
        {toc.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`toc-item ${activeHeadingId === item.id ? 'active' : ''}`}
            style={{ paddingLeft: `${12 + Math.max(0, item.level - 1) * 10}px` }}
            onClick={() => onJumpToHeading(item.id)}
            title={item.text}
          >
            {item.text}
          </button>
        ))}
      </div>
    </aside>
  );
};
