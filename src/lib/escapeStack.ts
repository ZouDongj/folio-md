import { useEffect, useRef } from 'react';
import {
  ESCAPE_PRIORITY,
  createEscapeStack,
  globalEscapeStack,
  hasActiveEscapeLayer,
  type EscapeHandler,
  type EscapePriority,
} from './escapeStackCore';

export { ESCAPE_PRIORITY, createEscapeStack, hasActiveEscapeLayer };
export type { EscapeHandler, EscapePriority, EscapeStackController } from './escapeStackCore';

let windowListenerAttached = false;

function onWindowKeyDown(e: KeyboardEvent) {
  globalEscapeStack.dispatch(e);
}

function syncWindowListener() {
  if (typeof window === 'undefined') return;
  const count = globalEscapeStack.size();
  if (count > 0 && !windowListenerAttached) {
    window.addEventListener('keydown', onWindowKeyDown);
    windowListenerAttached = true;
  } else if (count === 0 && windowListenerAttached) {
    window.removeEventListener('keydown', onWindowKeyDown);
    windowListenerAttached = false;
  }
}

/**
 * Registers a LIFO, priority-tiered Escape handler while `active` is true.
 * Only the top-most active layer handles each Escape keypress.
 */
export function useEscapeLayer(
  active: boolean,
  onEscape: EscapeHandler,
  priority: EscapePriority = ESCAPE_PRIORITY.MODAL
): void {
  const handlerRef = useRef<EscapeHandler>(onEscape);
  handlerRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    const unregister = globalEscapeStack.register((e) => handlerRef.current(e), priority);
    syncWindowListener();
    return () => {
      unregister();
      syncWindowListener();
    };
  }, [active, priority]);
}
