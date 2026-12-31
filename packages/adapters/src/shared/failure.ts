import type { FailureCode, TurnOutcome } from '@crewline/protocol';
import type { Exit } from './process.ts';
import { oneLine } from './text.ts';

type Failed = Extract<TurnOutcome, { status: 'failed' }>;

export const MESSAGE: Record<FailureCode, (label: string) => string> = {
  auth: (l) => `${l} is signed out, or its key was refused.`,
  limit: (l) => `${l} has reached its usage limit.`,
  overloaded: (l) => `${l} is busy right now.`,
  model: (l) => `${l} can't use that model.`,
  'context-full': () => 'The conversation got too long for this model.',
  refused: (l) => `${l} declined to do this.`,
  'turn-limit': () => 'The agent used every step it was allowed.',
  protocol: (l) => `${l} sent something Crewline doesn't understand.`,
  crashed: (l) => `${l} stopped unexpectedly.`,
  unknown: (l) => `${l} ran into a problem.`,
};

/** `detail` is the engine's own words, kept short after ours. */
export function failed(code: FailureCode, label: string, detail?: string, retryAt?: string): Failed {
  const said = detail ? oneLine(detail, 300) : '';
  return { status: 'failed', code, message: said ? `${MESSAGE[code](label)} It said: ${said}` : MESSAGE[code](label), ...(retryAt ? { retryAt } : {}) };
}

/** A last resort for engines that only give words. A structured code from the engine always comes first. */
export function guessFailure(text: string): FailureCode {
  if (/not logged in|not signed in|\/login|log ?in again|unauthorized|authentication|invalid (api|x-api)[- ]key|token (has )?expired|\b401\b/i.test(text)) return 'auth';
  if (/usage limit|rate.?limit|quota|limit (reached|exceeded)|out of credits|credit balance|\b429\b/i.test(text)) return 'limit';
  if (/overloaded|at capacity|unavailable|\b(502|503|529)\b/i.test(text)) return 'overloaded';
  if (/(prompt|context|conversation|input) (is )?(too long|window|length)/i.test(text)) return 'context-full';
  if (/model.*(not (found|exist|available|supported)|invalid|no access|may not exist)|unknown model/i.test(text)) return 'model';
  return 'unknown';
}

export function crashed(label: string, exit: Exit, stderr: string): Failed {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const said = exit.error ?? (lines.findLast((l) => /error|denied|not |fail|can't|cannot/i.test(l)) ?? lines.at(-1) ?? '');
  const code = said ? guessFailure(said) : 'unknown';
  return failed(code === 'unknown' ? 'crashed' : code, label, said || (exit.code ? `exit code ${exit.code}` : undefined));
}
