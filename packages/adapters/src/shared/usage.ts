import type { TokenUsage } from '@crewline/protocol';

export const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

export interface RawTokens { input: unknown; cacheRead?: unknown; cacheWrite?: unknown; output: unknown; reasoning?: unknown }

/**
 * Vendors disagree about what "input" means. Crewline's never includes cached tokens, so say which kind this is:
 * 'apart' when cached tokens are counted separately, 'inside' when the input figure already contains them.
 */
export function tokens(model: string | null, scope: TokenUsage['scope'], raw: RawTokens, cache: 'apart' | 'inside'): TokenUsage {
  const cacheRead = count(raw.cacheRead), cacheWrite = count(raw.cacheWrite), input = count(raw.input), reasoning = count(raw.reasoning);
  return { model, scope, input: cache === 'inside' ? Math.max(0, input - cacheRead - cacheWrite) : input, cacheRead, cacheWrite, output: count(raw.output), ...(reasoning ? { reasoning } : {}) };
}

/** A clock time from seconds, milliseconds or text. Undefined when it is not a time. */
export function isoTime(at: unknown): string | undefined {
  const ms = typeof at === 'number' ? (at < 1e12 ? at * 1000 : at) : typeof at === 'string' ? Date.parse(at) : NaN;
  return ms > 0 && ms < 8e15 ? new Date(ms).toISOString() : undefined;
}
