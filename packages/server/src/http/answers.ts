import { IllegalMove, type Refusal, type RefusalCode } from '@crewline/protocol';
import { SlowDown } from '../auth/accounts.ts';
import { Refused } from '../ports.ts';
import { Conflict, Missing } from '../store/store.ts';
import { TooLarge } from './body.ts';

const CODES: Record<Refused['status'], RefusalCode> = { 400: 'invalid', 403: 'not-allowed', 404: 'not-found', 409: 'conflict', 422: 'refused' };

export const refuse = (status: number, code: RefusalCode, error: string, more: Partial<Refusal> = {}): Response =>
  Response.json({ error, code, ...more } satisfies Refusal, { status, headers: { 'cache-control': 'no-store', ...(more.retryAfter ? { 'retry-after': String(more.retryAfter) } : {}) } });

/** Turns anything thrown into a clear answer. Null means it's a fault of ours, to be logged. */
export function answerFor(err: unknown): Response | null {
  if (err instanceof Refused) return refuse(err.status, CODES[err.status], err.message);
  if (err instanceof Conflict) return refuse(409, 'conflict', `${err.message} Look again and decide.`);
  if (err instanceof Missing) return refuse(404, 'not-found', err.message);
  if (err instanceof IllegalMove) return refuse(409, 'conflict', 'This moved on while you were looking at it. Look again and decide.');
  if (err instanceof SlowDown) return refuse(429, 'too-many', err.message, { retryAfter: err.seconds });
  if (err instanceof TooLarge) return refuse(413, 'too-large', err.message);
  return null;
}
