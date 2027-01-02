import type { FailureCode, Probe, TurnOutcome } from '@crewline/protocol';
import type { Exit } from './process.ts';
import { versionIn } from './program.ts';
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

/** What a person can do about it. The others either pass by themselves or say it all. */
const NEXT: Partial<Record<FailureCode, (label: string) => string>> = {
  auth: () => 'Crew shows how to sign in, and keys are under Settings.',
  limit: () => 'It can go on when the limit resets. An agent on another engine can go on now.',
  overloaded: () => 'This usually passes in a few minutes.',
  model: () => 'Check the name of the model, or choose another one.',
  'context-full': () => 'A new conversation, or a model with more room, gets past this.',
  refused: () => 'Try saying it another way, or use another engine.',
  'turn-limit': () => 'Ask it to go on, or make the task smaller.',
  protocol: (l) => `Update ${l} and Crewline, then try again.`,
};

/** `detail` is the engine's own words, kept short between ours. */
export function failed(code: FailureCode, label: string, detail?: string, retryAt?: string): Failed {
  const said = detail ? oneLine(detail, 300) : '';
  const next = NEXT[code]?.(label);
  // Their words often have no full stop, and ours come after them.
  const message = [MESSAGE[code](label), said && `It said: ${next && !/[.!?…]$/.test(said) ? `${said}.` : said}`, next].filter(Boolean).join(' ');
  return { status: 'failed', code, message, ...(retryAt ? { retryAt } : {}) };
}

/** For somebody who wants to work with an engine that isn't there. `install` is a command, or "See" and an address. */
export const notInstalled = (label: string, install?: string): string => `${label} isn't installed, or Crewline can't find it.${install ? ` ${install.startsWith('See ') ? install : `To install it, run: ${install}`}` : ''}`;

/** Too old is something to fix. Too new usually works, and an update of the engine would not change it. */
export function versionProblem(label: string, version: string, tested: { from: string; before: string }, fix?: string): Probe['problems'] {
  if (versionIn(version, tested.from, tested.before)) return [];
  return versionIn(version, '0.0.0', tested.from)
    ? [{ code: 'version', message: `This ${label} is too old for Crewline. You have ${version}, and it needs ${tested.from} or later. Update it, then check again.`, ...(fix ? { fix } : {}) }]
    : [{ code: 'version', message: `This ${label} is newer than Crewline knows. You have ${version}. It will probably work. If it doesn't, look for a newer Crewline.` }];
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
