import type { UsageLine, UsageReport } from '@crewline/protocol';
import { money, short } from '../../lib/format.ts';

export type Measure = 'tokens' | 'runs' | 'cost';
type Counts = Pick<UsageLine, 'input' | 'output' | 'cacheWrite' | 'cacheRead' | 'runs' | 'costUsd'>;
/** Tokens an engine had not seen before. What it read again from its memory is far more, and far cheaper, so it is never mixed in. */
export const fresh = (u: Counts): number => u.input + u.cacheWrite + u.output;

export interface Bar { day: string; /** From the bottom up. */ parts: number[]; total: number; /** False when nothing reported this. */ known: boolean }
export function bars(days: UsageReport['days'], measure: Measure): Bar[] {
  return days.map((d) => {
    const parts = measure === 'tokens' ? [fresh(d), d.cacheRead] : [measure === 'runs' ? d.runs : d.costUsd ?? 0];
    return { day: d.day, parts, total: parts.reduce((a, b) => a + b, 0), known: measure !== 'cost' || d.costUsd !== null || d.runs === 0 };
  });
}
export function say(n: number, measure: Measure): string {
  return measure === 'cost' ? money(n) : measure === 'tokens' ? short(n) : String(n);
}
/** Round numbers up to at least `max`, starting at zero. Three or four are enough to read a bar by. */
export function ticks(max: number, whole: boolean): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / 3, power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((x) => x * power).find((x) => x >= raw && (!whole || Number.isInteger(x))) ?? Math.ceil(raw);
  const out = [0];
  while (out.at(-1)! < max) out.push(Number((out.length * step).toPrecision(12)));
  return out;
}
/** Days in the report are UTC days, so their names have to be too. */
export const dayName = (day: string, long = false): string => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', ...(long ? { weekday: 'long' } : {}) });
/** Which days get their name under the axis: always the last, then as many as fit going back. */
export function named(count: number, room: number, each = 64): Set<number> {
  const every = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(room / each))));
  return new Set(Array.from({ length: count }, (_, i) => i).filter((i) => (count - 1 - i) % every === 0));
}
export function totals(days: UsageReport['days']): Counts {
  const sum = (f: (d: Counts) => number): number => days.reduce((n, d) => n + f(d), 0);
  return { input: sum((d) => d.input), output: sum((d) => d.output), cacheWrite: sum((d) => d.cacheWrite), cacheRead: sum((d) => d.cacheRead), runs: sum((d) => d.runs), costUsd: days.some((d) => d.costUsd !== null) ? sum((d) => d.costUsd ?? 0) : null };
}
