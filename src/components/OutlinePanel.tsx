import React from 'react';
import type { TocItem } from '../types';

interface OutlinePanelProps {
  toc: TocItem[];
  activeHeadingId: string | null;
  onJumpToHeading: (id: string) => void;
}

export const OutlinePanel: React.FC<OutlinePanelProps> = ({
  toc,
  activeHeadingId,
  onJumpToHeading,
}) => {
  if (toc.length === 0) return null;

  return (
    <aside className="outline-rail" aria-label="目录大纲">
      <div className="outline-rail-title">目录</div>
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
