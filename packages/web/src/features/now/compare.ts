import type { NowLists } from '../../state/select.ts';

const KEYS = ['mine', 'anyone', 'aside', 'moving', 'merged', 'lately'] as const;
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
export const sameLists = (a: NowLists, b: NowLists): boolean => KEYS.every((k) => sameList(a[k], b[k]));

/** How many rows would appear, go away or change group. */
export function changesBetween(shown: NowLists, next: NowLists): number {
  const place = (l: NowLists): Map<string, string> => new Map(KEYS.flatMap((k) => l[k].map((id) => [id, k === 'anyone' ? 'mine' : k] as const)));
  const a = place(shown), b = place(next);
  let n = 0;
  for (const [id, k] of b) if (a.get(id) !== k) n++;
  for (const id of a.keys()) if (!b.has(id)) n++;
  return n;
}

/**
 * What stands under “Needs you” while nothing is listed there. The list may be held still, and then something that came
 * meanwhile is said and not shown, because a new row would move the ones somebody is pointing at.
 */
export function nothingLine(shown: NowLists, next: NowLists, can: boolean, working: boolean): { text: string; more: boolean } | null {
  const needs = (l: NowLists): number => l.mine.length + l.anyone.length, who = can ? 'you' : 'a decision';
  if (needs(shown)) return null;
  if (needs(next)) return { text: `Something needs ${who} now.`, more: true };
  return { text: `Nothing needs ${who}.${working ? ' The crew is working.' : ''}`, more: false };
}
