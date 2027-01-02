const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/**
 * How well some words fit a text, or 0. Every word has to appear; the start of a word counts more than the middle,
 * and the start of the text counts most.
 */
export function score(query: string, text: string): number {
  const words = fold(query).split(/\s+/).filter(Boolean), hay = fold(text);
  if (!words.length) return 1;
  let total = 0;
  for (const w of words) {
    const at = hay.indexOf(w);
    if (at < 0) return 0;
    const starts = at === 0 || new RegExp(`[^\\p{L}\\p{N}]${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(hay);
    total += at === 0 ? 4 : starts ? 3 : 1;
  }
  return total / words.length + Math.min(1, query.length / Math.max(1, text.length));
}
export function best<T>(query: string, items: readonly T[], text: (t: T) => string, limit: number): T[] {
  return items.map((item) => ({ item, s: score(query, text(item)) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.item);
}
