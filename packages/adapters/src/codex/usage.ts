import type { TokenUsage } from '@crewline/protocol';
import { count, tokens } from '../shared/usage.ts';
import { obj } from '../shared/text.ts';

const FIELDS = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens'] as const;
type Counts = Record<(typeof FIELDS)[number], number>;
const read = (raw: unknown): Counts => { const o = obj(raw); return Object.fromEntries(FIELDS.map((f) => [f, count(o[f])])) as Counts; };

/**
 * Codex sends a running total for each thread, whatever model was used. This turns it into what was added since the
 * last reading, so a changed model, a resumed thread or a repeated message never counts anything twice.
 */
export class Meter {
  #seen = new Map<string, Counts>();

  /** For a reading that belongs to earlier work: remember it, count nothing. */
  baseline(thread: string, usage: Record<string, unknown>): void { this.#seen.set(thread, read(usage.total)); }

  add(thread: string, model: string | null, usage: Record<string, unknown>): TokenUsage | null {
    const total = read(usage.total), before = this.#seen.get(thread);
    this.#seen.set(thread, total);
    const since = before ? minus(total, before) : read(usage.last);
    if (!since || !FIELDS.some((f) => since[f])) return null;
    return tokens(model, 'call', { input: since.inputTokens, cacheRead: since.cachedInputTokens, cacheWrite: since.cacheWriteInputTokens, output: since.outputTokens, reasoning: since.reasoningOutputTokens }, 'inside');
  }
}

/** Null when a total went down, which means it was reset: the next reading counts from there. */
function minus(a: Counts, b: Counts): Counts | null {
  if (FIELDS.some((f) => a[f] < b[f])) return null;
  return Object.fromEntries(FIELDS.map((f) => [f, a[f] - b[f]])) as Counts;
}
