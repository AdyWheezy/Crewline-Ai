import type { FailureCode, TurnOutcome } from '@crewline/protocol';
import { failed, guessFailure } from '../shared/failure.ts';
import { obj } from '../shared/text.ts';

export const AUTH_REQUIRED = -32000;
const QUOTA = -32003;

/** What a refused request means. The protocol's own codes first, then the HTTP status some engines pass on, then the words. */
export function codeOf(err: unknown): FailureCode {
  const { code, data } = obj(err), message = wordsOf(err), status = obj(data).status;
  if (code === AUTH_REQUIRED || status === 401 || status === 403) return 'auth';
  if (code === QUOTA || status === 429 || status === 402) return 'limit';
  if (typeof status === 'number' && status >= 500) return 'overloaded';
  return guessFailure(`${String(obj(data).errorName ?? '')} ${message}`);
}
export function outcomeOf(err: unknown, label: string, now = Date.now()): TurnOutcome {
  const after = obj(obj(err).data).retryAfterMs, code = codeOf(err);
  return failed(code, label, wordsOf(err), code === 'limit' && typeof after === 'number' && after > 0 ? new Date(now + after).toISOString() : undefined);
}
export const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** The engine knows the request, but not the conversation it names. */
export const isGone = (err: unknown): boolean => /(session|conversation|thread|chat)\b.*\b(not found|unknown|no longer|does ?n.t exist|does not exist|expired|invalid)|(not find|no|unknown|invalid|missing) (such )?(session|conversation|thread|chat)|resource not found/i.test(wordsOf(err));
