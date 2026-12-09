import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../lib/escapeStack';
import { getMessages } from '../lib/i18n';
import {
  SHORTCUT_ACTIONS,
  acceleratorFromEvent,
  acquireShortcutCaptureLock,
  findShortcutConflict,
  formatShortcutForDisplay,
  resolveShortcutBindings,
  type ShortcutActionId,
  type ShortcutCategory,
} from '../lib/shortcuts';
import type { Language } from '../types';

interface ShortcutSettingsPanelProps {
  language: Language;
  isMac: boolean;
  overrides?: Record<string, string>;
  onChangeOverrides: (next: Record<string, string>) => void;
}

const CATEGORY_ORDER: readonly ShortcutCategory[] = ['view', 'navigation', 'file', 'editor'];

export const ShortcutSettingsPanel: React.FC<ShortcutSettingsPanelProps> = ({
  language,
  isMac,
  overrides,
  onChangeOverrides,
}) => {
  const msg = getMessages(language);
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; isError: boolean } | null>(null);
  const suppressReArmRef = useRef<ShortcutActionId | null>(null);
  const suppressTimerRef = useRef<number | null>(null);
  const suppressMouseUpRef = useRef<(() => void) | null>(null);

  const clearSuppressHooks = useCallback(() => {
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    if (suppressMouseUpRef.current) {
      window.removeEventListener('mouseup', suppressMouseUpRef.current, true);
      suppressMouseUpRef.current = null;
    }
  }, []);

  useEffect(() => {
    const clearStaleSuppress = () => {
      suppressReArmRef.current = null;
      clearSuppressHooks();
    };
    window.addEventListener('blur', clearStaleSuppress);
    window.addEventListener('pointercancel', clearStaleSuppress, true);
    return () => {
      window.removeEventListener('blur', clearStaleSuppress);
      window.removeEventListener('pointercancel', clearStaleSuppress, true);
      clearSuppressHooks();
    };
  }, [clearSuppressHooks]);

  const bindings = useMemo(() => resolveShortcutBindings(overrides), [overrides]);
  const hasAnyCustom = useMemo(
    () => SHORTCUT_ACTIONS.some((action) => bindings[action.id] !== action.defaultAccel),
    [bindings]
  );

  const bindingsRef = useRef(bindings);
  bindingsRef.current = bindings;
  const overridesRef = useRef(overrides || {});
  overridesRef.current = overrides || {};
  const onChangeRef = useRef(onChangeOverrides);
  onChangeRef.current = onChangeOverrides;
  const msgRef = useRef(msg);
  msgRef.current = msg;

  const getActionLabel = useCallback(
    (id: ShortcutActionId): string => msgRef.current.shortcuts.actions[id] || id,
    []
  );

  // Register above POPOVER so Escape always cancels recording without closing Settings,
  // even when a keydown targets `window` directly.
  useEscapeLayer(
    Boolean(recordingId),
    () => {
      setRecordingId(null);
      setFeedback(null);
    },
    ESCAPE_PRIORITY.MODAL
  );

  // Capture-phase recording listeners:
  // - Any mousedown anywhere cancels an armed capture so listeners can never leak on click-away.
  // - Escape cancels recording without closing the Settings popover.
  // - Window blur cancels recording cleanly.
  useEffect(() => {
    if (!recordingId) return;
    const releaseCaptureLock = acquireShortcutCaptureLock();

    const cancelCapture = () => {
      setRecordingId(null);
      setFeedback(null);
    };

    const onCaptureMouseDown = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-shortcut-action]') : null;
      if (target?.getAttribute('data-shortcut-action') === recordingId) {
        const armedId = recordingId;
        suppressReArmRef.current = armedId;
        clearSuppressHooks();
        const onMouseUp = () => {
          suppressMouseUpRef.current = null;
          // Clear after any click dispatched by this release (also handles drag-off release).
          suppressTimerRef.current = window.setTimeout(() => {
            suppressTimerRef.current = null;
            if (suppressReArmRef.current === armedId) {
              suppressReArmRef.current = null;
            }
          }, 0);
        };
        suppressMouseUpRef.current = onMouseUp;
        window.addEventListener('mouseup', onMouseUp, { capture: true, once: true });
      } else {
        suppressReArmRef.current = null;
        clearSuppressHooks();
      }
      setRecordingId(null);
      setFeedback(null);
    };

    const onCaptureKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      if (e.key === 'Escape') {
        setRecordingId(null);
        setFeedback(null);
        return;
      }

      const captured = acceleratorFromEvent(e, isMac);
      if (!captured.ok) {
        if (captured.reason === 'modifier-only') return;
        const sc = msgRef.current.shortcuts;
        if (captured.reason === 'reserved') {
          setFeedback({ message: sc.errorReserved, isError: true });
        } else if (captured.reason === 'missing-modifier') {
          setFeedback({ message: sc.errorNeedsModifier, isError: true });
        } else {
          setFeedback({ message: sc.errorUnsupported, isError: true });
        }
        return;
      }

      const currentBindings = bindingsRef.current;
      const conflictId = findShortcutConflict(recordingId, captured.accel, currentBindings);
      if (conflictId) {
        setFeedback({
          message: msgRef.current.shortcuts.errorConflict(
            getActionLabel(conflictId),
            formatShortcutForDisplay(captured.accel, isMac)
          ),
          isError: true,
        });
        return;
      }

      const def = SHORTCUT_ACTIONS.find((a) => a.id === recordingId);
      const nextOverrides = { ...overridesRef.current };
      if (def && captured.accel === def.defaultAccel) {
        delete nextOverrides[recordingId];
      } else {
        nextOverrides[recordingId] = captured.accel;
      }
      onChangeRef.current(nextOverrides);
      setFeedback(null);
      setRecordingId(null);
    };

    window.addEventListener('keydown', onCaptureKeyDown, true);
    window.addEventListener('mousedown', onCaptureMouseDown, true);
    window.addEventListener('blur', cancelCapture);
    return () => {
      releaseCaptureLock();
      window.removeEventListener('keydown', onCaptureKeyDown, true);
      window.removeEventListener('mousedown', onCaptureMouseDown, true);
      window.removeEventListener('blur', cancelCapture);
    };
  }, [recordingId, isMac, getActionLabel, clearSuppressHooks]);

  const handleRowClick = (id: ShortcutActionId) => {
    if (suppressReArmRef.current === id) {
      suppressReArmRef.current = null;
      return;
    }
    suppressReArmRef.current = null;
    setFeedback(null);
    setRecordingId(id);
  };

  const handleResetSingle = (id: ShortcutActionId, defaultAccel: string) => {
    const conflictId = findShortcutConflict(id, defaultAccel, bindings);
    if (conflictId) {
      setFeedback({
        message: msg.shortcuts.errorConflict(
          getActionLabel(conflictId),
          formatShortcutForDisplay(defaultAccel, isMac)
        ),
        isError: true,
      });
      return;
    }
    const next = { ...(overrides || {}) };
    delete next[id];
    onChangeOverrides(next);
    setFeedback(null);
    if (recordingId === id) setRecordingId(null);
  };

  const handleResetAll = () => {
    setRecordingId(null);
    setFeedback(null);
    onChangeOverrides({});
  };

  return (
    <div className="popover-section">
      <div className="popover-label popover-label-row">
        <span>{msg.appearance.shortcutsTitle}</span>
        {hasAnyCustom && (
          <button
            type="button"
            className="shortcut-reset-all-btn"
            data-action="reset-all-shortcuts"
            onClick={handleResetAll}
          >
            <RotateCcw size={11} strokeWidth={1.8} />
            <span>{msg.shortcuts.resetAll}</span>
          </button>
        )}
      </div>

      {feedback && (
        <div
          className={`shortcut-feedback ${feedback.isError ? 'is-error' : ''}`}
          role="status"
          data-shortcut-feedback="true"
        >
          {feedback.message}
        </div>
      )}

      <div className="settings-shortcuts-list">
        {CATEGORY_ORDER.map((category) => {
          const groupActions = SHORTCUT_ACTIONS.filter((a) => a.category === category);
          if (groupActions.length === 0) return null;
          return (
            <div key={category} className="shortcut-group">
              <div className="shortcut-group-title">{msg.shortcuts.categories[category]}</div>
              {groupActions.map((action) => {
                const currentAccel = bindings[action.id];
                const isCustom = currentAccel !== action.defaultAccel;
                const isRecording = recordingId === action.id;
                const formattedAccel = formatShortcutForDisplay(currentAccel, isMac);
                return (
                  <div key={action.id} className="settings-shortcut-row">
                    <span className="shortcut-row-label" title={msg.shortcuts.actions[action.id]}>
                      {msg.shortcuts.actions[action.id]}
                    </span>
                    <div className="shortcut-row-controls">
                      <button
                        type="button"
                        className={`shortcut-key-btn ${isRecording ? 'recording' : ''} ${isCustom ? 'customized' : ''}`}
                        data-shortcut-action={action.id}
                        data-shortcut-recording={isRecording ? 'true' : undefined}
                        onClick={() => handleRowClick(action.id)}
                        title={
                          isRecording
                            ? msg.shortcuts.recordingHint
                            : `${formattedAccel} — ${msg.shortcuts.clickToRebind}`
                        }
                      >
                        <span className="shortcut-key-label">
                          {isRecording ? msg.shortcuts.recordingHint : formattedAccel}
                        </span>
                      </button>
                      {isCustom && (
                        <button
                          type="button"
                          className="shortcut-reset-btn"
                          data-shortcut-reset={action.id}
                          onClick={() => handleResetSingle(action.id, action.defaultAccel)}
                          title={msg.shortcuts.resetSingle}
                          aria-label={msg.shortcuts.resetSingle}
                        >
                          <RotateCcw size={11} strokeWidth={1.8} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
};
