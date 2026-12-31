import type { FailureCode, TurnOutcome } from '@crewline/protocol';
import { failed, guessFailure } from '../shared/failure.ts';
import { str } from '../shared/text.ts';

/** The program's own error categories. */
const CODES: Record<string, FailureCode> = {
  authentication_failed: 'auth', oauth_org_not_allowed: 'auth', account_on_hold: 'auth', cloud_credential_error: 'auth',
  billing_error: 'limit', rate_limit: 'limit', overloaded: 'overloaded', server_error: 'overloaded', model_not_found: 'model',
};
const byStatus = (status: unknown): FailureCode | undefined =>
  status === 401 || status === 403 ? 'auth' : status === 429 || status === 402 ? 'limit' : typeof status === 'number' && status >= 500 ? 'overloaded' : undefined;

export const NO_SESSION = /No conversation found/i;

/** What a `result` message says about the turn. `error` is the category on the last reply, when there was one. */
export function outcomeOf(result: Record<string, unknown>, error: string | undefined, label: string, retryAt?: string): TurnOutcome {
  const errors = Array.isArray(result.errors) ? result.errors.filter((e) => typeof e === 'string').join(' ') : '';
  const text = str(result.result) ?? '';
  if (result.subtype === 'success' && result.is_error !== true) {
    return result.stop_reason === 'refusal' ? failed('refused', label, text) : { status: 'done', text };
  }
  if (result.subtype === 'error_max_turns' || result.terminal_reason === 'max_turns') return failed('turn-limit', label);
  if (result.subtype === 'error_max_budget_usd') return failed('limit', label, errors);
  const said = errors || text;
  const code = (error ? CODES[error] : undefined) ?? byStatus(result.api_error_status) ?? (result.terminal_reason === 'prompt_too_long' ? 'context-full' : guessFailure(said));
  return failed(code, label, said, code === 'limit' ? retryAt : undefined);
}
