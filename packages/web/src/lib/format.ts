import type { UsageTotal } from '@crewline/protocol';

/** 940, 12.4k, 3.1M: enough to compare, not to audit. */
export function short(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_500) return `${(n / 1000).toFixed(n < 99_950 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}
export const tokens = (u: Pick<UsageTotal, 'input' | 'cacheRead' | 'cacheWrite' | 'output'>): number => u.input + u.cacheRead + u.cacheWrite + u.output;
/** Never turns an unknown cost into zero. */
export function money(usd: number | null): string {
  if (usd === null) return 'Cost not reported';
  return usd > 0 && usd < 0.01 ? 'under $0.01' : `$${usd.toFixed(2)}`;
}
/** 12.4k tokens, about $0.31 */
export function usageLine(u: UsageTotal): string {
  const t = `${short(tokens(u))} tokens`;
  return u.costUsd === null ? t : `${t}, ${u.costBasis === 'client-estimate' ? 'about ' : ''}${money(u.costUsd)}`;
}
export const bytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const list = (items: readonly string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
/** The first line of what somebody wrote, cut at a word. */
export function firstLine(text: string, max = 90): string {
  const line = text.trim().split('\n', 1)[0]!.trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ') > max / 2 ? cut.lastIndexOf(' ') : max)}…`;
}
export const isMac = (): boolean => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent);
