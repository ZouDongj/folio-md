export const ESCAPE_PRIORITY = {
  FOCUS_MODE: 10,
  PANEL: 20,
  POPOVER: 30,
  MODAL: 40,
  LIGHTBOX: 50,
} as const;

export type EscapePriority = (typeof ESCAPE_PRIORITY)[keyof typeof ESCAPE_PRIORITY] | number;

/**
 * Returning `false` defers to native browser handling (for example an open `<select>`)
 * without preventing default and without cascading to lower-priority layers.
 */
export type EscapeHandler = (e: KeyboardEvent) => boolean | void;

interface EscapeEntry {
  id: number;
  priority: number;
  order: number;
  handler: EscapeHandler;
}

export interface EscapeStackController {
  register: (handler: EscapeHandler, priority?: number) => () => void;
  dispatch: (e: KeyboardEvent) => boolean;
  size: () => number;
  hasActive: () => boolean;
}

export function createEscapeStack(): EscapeStackController {
  const entries: EscapeEntry[] = [];
  let nextId = 1;
  let nextOrder = 1;

  const findTopEntry = (): EscapeEntry | null => {
    let top: EscapeEntry | null = null;
    for (const entry of entries) {
      if (
        !top ||
        entry.priority > top.priority ||
        (entry.priority === top.priority && entry.order > top.order)
      ) {
        top = entry;
      }
    }
    return top;
  };

  return {
    register(handler: EscapeHandler, priority: number = ESCAPE_PRIORITY.MODAL) {
      const id = nextId++;
      const entry: EscapeEntry = { id, priority, order: nextOrder++, handler };
      entries.push(entry);
      return () => {
        const idx = entries.findIndex((item) => item.id === id);
        if (idx !== -1) entries.splice(idx, 1);
      };
    },
    dispatch(e: KeyboardEvent): boolean {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) {
        return false;
      }
      const top = findTopEntry();
      if (!top) return false;
      const result = top.handler(e);
      if (result === false) {
        // Handler explicitly deferred to native control; still block lower layers from running.
        return true;
      }
      e.preventDefault();
      return true;
    },
    size: () => entries.length,
    hasActive: () => entries.length > 0,
  };
}

export const globalEscapeStack: EscapeStackController = createEscapeStack();

/**
 * Returns true when at least one UI Escape layer (modal, popover, FindBar, lightbox, focus mode)
 * is currently active on the global stack so editor keymaps can yield `Escape` to it.
 */
export function hasActiveEscapeLayer(): boolean {
  return globalEscapeStack.hasActive();
}
