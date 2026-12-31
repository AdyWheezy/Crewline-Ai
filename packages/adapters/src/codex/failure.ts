import type { FailureCode, TurnOutcome } from '@crewline/protocol';
import { failed, guessFailure } from '../shared/failure.ts';
import { obj, str } from '../shared/text.ts';

const CODES: Record<string, FailureCode> = {
  unauthorized: 'auth', contextWindowExceeded: 'context-full', modelNotFound: 'model',
  usageLimitExceeded: 'limit', rateLimitExceeded: 'limit', sessionBudgetExceeded: 'limit',
  apiKeySpendLimitExceeded: 'limit', projectSpendLimitExceeded: 'limit', organizationSpendLimitExceeded: 'limit', gatewaySpendLimitExceeded: 'limit',
  serverOverloaded: 'overloaded', flexUnavailable: 'overloaded', policyCapacityUnavailable: 'overloaded', internalServerError: 'overloaded',
  cyberPolicy: 'refused', bioPolicy: 'refused', misalignmentPolicyViolation: 'refused', inferenceHookDenied: 'refused',
};

/** The reason is a name, or an object with one key that may hold an HTTP status. */
export function codeOf(info: unknown, message: string): FailureCode {
  if (typeof info === 'string') return CODES[info] ?? guessFailure(message);
  const status = Object.values(obj(info)).map((v) => obj(v).httpStatusCode).find((s) => typeof s === 'number');
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'limit';
  if (typeof status === 'number' && status >= 500) return 'overloaded';
  return guessFailure(message);
}

export function outcomeOf(turn: Record<string, unknown>, text: string, label: string, retryAt?: string): TurnOutcome {
  if (turn.status === 'completed') return { status: 'done', text };
  if (turn.status === 'interrupted') return { status: 'stopped' };
  const error = obj(turn.error), message = str(error.message) ?? '';
  const code = codeOf(error.codexErrorInfo, message);
  return failed(code, label, message, code === 'limit' ? retryAt : undefined);
}
