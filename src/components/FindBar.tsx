import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../lib/escapeStack';
import { getMessages } from '../lib/i18n';
import type { Language } from '../types';

interface FindBarProps {
  language: Language;
  query: string;
  matchCount: number;
  currentIndex: number;
  focusToken?: number;
  onChangeQuery: (q: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export const FindBar: React.FC<FindBarProps> = ({
  language,
  query,
  matchCount,
  currentIndex,
  focusToken = 0,
  onChangeQuery,
  onNext,
  onPrev,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const msg = getMessages(language);

  useEscapeLayer(true, onClose, ESCAPE_PRIORITY.PANEL);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  return (
    <div className="find-bar" role="search">
      <Search size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
      <input
        ref={inputRef}
        className="find-input"
        placeholder={msg.find.placeholder}
        value={query}
        onChange={(e) => onChangeQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter') {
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
        title={msg.find.prevTitle}
      >
        <ChevronUp size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        style={{ height: 24, minWidth: 24, padding: 0 }}
        onClick={onNext}
        disabled={matchCount === 0}
        title={msg.find.nextTitle}
      >
        <ChevronDown size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        style={{ height: 24, minWidth: 24, padding: 0 }}
        onClick={onClose}
        title={msg.find.closeTitle}
      >
        <X size={14} />
      </button>
    </div>
  );
};
