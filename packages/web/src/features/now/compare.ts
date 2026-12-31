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
