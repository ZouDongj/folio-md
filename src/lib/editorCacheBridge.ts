type ClearFn = (tabId: string) => void;
type FlushFn = () => string | null;

const tabClearHandlers = new Set<ClearFn>();
let activeRichFlusher: FlushFn | null = null;

export function registerTabCacheClear(fn: ClearFn): () => void {
  tabClearHandlers.add(fn);
  return () => {
    tabClearHandlers.delete(fn);
  };
}

export function clearAllTabEditorCaches(tabId: string): void {
  tabClearHandlers.forEach((fn) => fn(tabId));
}

export function setActiveRichEditorFlusher(fn: FlushFn | null): void {
  activeRichFlusher = fn;
}

export function flushActiveRichEditor(): string | null {
  return activeRichFlusher ? activeRichFlusher() : null;
}
