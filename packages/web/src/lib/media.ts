import { useSyncExternalStore } from 'react';

/** Matches the breakpoints in styles/app.css. */
export const PHONE = '(max-width: 699.98px)';
export const WIDE = '(min-width: 1100px)';
export function useMedia(query: string): boolean {
  return useSyncExternalStore((fn) => {
    const m = matchMedia(query);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, () => matchMedia(query).matches);
}
