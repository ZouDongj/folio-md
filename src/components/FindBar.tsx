import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';

interface FindBarProps {
  query: string;
  matchCount: number;
  currentIndex: number;
  onChangeQuery: (q: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export const FindBar: React.FC<FindBarProps> = ({
  query,
  matchCount,
  currentIndex,
  onChangeQuery,
  onNext,
  onPrev,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div className="find-bar" role="search">
      <Search size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
      <input
        ref={inputRef}
        className="find-input"
        placeholder="在当前文档中查找…"
        value={query}
        onChange={(e) => onChangeQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onClose();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
      />
      <span className="find-count">
        {query.trim() ? (matchCount > 0 ? `${currentIndex + 1} / ${matchCount}` : '0 / 0') : ''}
      </span>
      <button
        type="button"
        className="icon-btn"
        style={{ height: 24, minWidth: 24, padding: 0 }}
        onClick={onPrev}
        disabled={matchCount === 0}
        title="上一个 (Shift+Enter)"
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        style={{ height: 24, minWidth: 24, padding: 0 }}
        onClick={onNext}
        disabled={matchCount === 0}
        title="下一个 (Enter)"
      >
        <ChevronDown size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        style={{ height: 24, minWidth: 24, padding: 0 }}
        onClick={onClose}
        title="关闭 (Esc)"
      >
        <X size={14} />
      </button>
    </div>
  );
};
