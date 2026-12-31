import type { Landing, State } from '@crewline/protocol';

const when = (l: Landing): string => l.landedAt ?? l.updatedAt;
/** What reached its project, or waits as a pull request. Newest first. */
export const mergedList = (s: State, projectId: string | null): Landing[] =>
  Object.values(s.landing).filter((l) => (l.status === 'landed' || l.status === 'pr_open') && (!projectId || l.projectId === projectId)).sort((a, b) => (when(a) < when(b) ? 1 : -1));

/** Under the day it happened, in the time of whoever is looking. */
export function byDay<T extends Landing | { at: string }>(rows: readonly T[], now: number, name: (at: string, now: number) => string): [string, T[]][] {
  const day = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0), today = day(now), yesterday = day(today - 1), out: [string, T[]][] = [];
  for (const r of rows) {
    const at = 'at' in r ? r.at : when(r), d = day(Date.parse(at)), title = d >= today ? 'Today' : d === yesterday ? 'Yesterday' : name(at, now);
    if (out.at(-1)?.[0] === title) out.at(-1)![1].push(r); else out.push([title, [r]]);
  }
  return out;
}
