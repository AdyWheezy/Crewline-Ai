import { useSyncExternalStore } from 'react';

/** One timer for every relative time on the page. Each one redraws only when its own words change. */
const fns = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
const tick = (): void => { for (const f of new Set(fns)) f(); };
function subscribe(fn: () => void): () => void {
  fns.add(fn);
  timer ??= setInterval(() => { if (!document.hidden) tick(); }, 5000);
  if (fns.size === 1) document.addEventListener('visibilitychange', tick);
  return () => {
    fns.delete(fn);
    if (!fns.size) { clearInterval(timer); timer = undefined; document.removeEventListener('visibilitychange', tick); }
  };
}
/** Works something out from the time now. The result has to be a string, a number or a boolean. */
export const useNow = <T extends string | number | boolean | null>(read: (now: number) => T): T => useSyncExternalStore(subscribe, () => read(Date.now()));
