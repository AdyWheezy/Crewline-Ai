import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useNow } from '../../lib/clock.ts';
import { useSince } from '../../state/away.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { nowLists, type NowLists } from '../../state/select.ts';
import type { App } from '../../state/store.ts';
import { changesBetween, sameLists } from './compare.ts';

/** What goes on the Now screen, as ids. Stays the same object until an id is added, removed or moved. */
export function useNowLists(): NowLists {
  const projectId = usePrefs((p) => p.projectId), since = useSince(), minute = useNow((now) => Math.floor(now / 60_000));
  const pick = useMemo(() => {
    let last: NowLists | null = null, tables: unknown[] = [];
    return (s: App): NowLists => {
      const read = [s.data.decision, s.data.job, s.data.task, s.data.project, s.me?.id, s.edition];
      if (last && read.every((t, i) => t === tables[i])) return last;
      tables = read;
      const known = projectId && s.data.project[projectId] ? projectId : null;
      const next = nowLists(s.data, { projectId: known, meId: s.me?.id ?? null, team: s.edition === 'team', since, now: Math.max(Date.now(), minute * 60_000) });
      return (last = last && sameLists(last, next) ? last : next);
    };
  }, [projectId, since, minute]);
  return useApp(pick);
}

const IDLE = 20_000;
/**
 * Rows never move under the pointer or the keyboard. While someone is on the list its order is held still, and `waiting`
 * says how much has changed. It catches up when they leave, ask for it, or haven't done anything there for a while.
 */
export function useHeldStill(next: NowLists, list: RefObject<HTMLElement | null>): { shown: NowLists; waiting: number; catchUp: () => void } {
  const [shown, setShown] = useState(next);
  const latest = useRef(next), held = useRef(false);
  latest.current = next;
  const catchUp = useCallback(() => setShown(latest.current), []);

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let over = false, timer: ReturnType<typeof setTimeout> | undefined;
    const free = (): void => { clearTimeout(timer); held.current = false; catchUp(); };
    const hold = (): void => { held.current = true; clearTimeout(timer); timer = setTimeout(free, IDLE); };
    const left = (): void => { if (!over && !el.contains(document.activeElement)) free(); };
    const on = new AbortController(), { signal } = on;
    el.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { over = true; hold(); } }, { signal });
    el.addEventListener('pointerleave', () => { over = false; left(); }, { signal });
    el.addEventListener('focusin', hold, { signal });
    el.addEventListener('keydown', hold, { signal });
    el.addEventListener('focusout', () => setTimeout(left, 0), { signal });
    return () => { on.abort(); clearTimeout(timer); };
  }, [list, catchUp]);
  useEffect(() => { if (!held.current) setShown(next); }, [next]);
  useKeepFocus(list, shown);
  return { shown, waiting: shown === next || !held.current ? 0 : changesBetween(shown, next), catchUp };
}

/** When the row that had the focus goes away, the one that took its place gets it. */
function useKeepFocus(list: RefObject<HTMLElement | null>, shown: NowLists): void {
  const at = useRef<{ row: Element; n: number } | null>(null);
  useLayoutEffect(() => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])], was = at.current;
    if (was && !was.row.isConnected && document.activeElement === document.body) rows[Math.min(was.n, rows.length - 1)]?.focus({ preventScroll: true });
    const note = (): void => { const n = rows.findIndex((r) => r.closest('li')?.contains(document.activeElement)); at.current = n < 0 ? null : { row: rows[n]!, n }; };
    note();
    const el = list.current;
    el?.addEventListener('focusin', note);
    return () => el?.removeEventListener('focusin', note);
  }, [list, shown]);
}
