import type { Change, TableName } from '@crewline/protocol';
import type { CommandInput, CommandName, CommandOutput } from '@crewline/protocol/commands';
import { ApiError, call, sayError } from '../lib/api.ts';
import { GUESS } from './guess.ts';
import { app, guess, put, type Guess } from './store.ts';
import { toast } from './toast.ts';

const TABLE: Record<string, TableName> = { mem: 'member', prj: 'project', agt: 'agent', eng: 'engine', con: 'connection', job: 'job', tsk: 'task', set: 'settings' };
/** Commands answer with the row they changed. Putting it in place means not waiting for the socket. */
function asChange(out: unknown): Change[] {
  const row = out as { id?: unknown; version?: unknown; updatedAt?: unknown } | null;
  if (!row || typeof row !== 'object' || typeof row.id !== 'string' || typeof row.version !== 'number' || !row.updatedAt) return [];
  // An engine's id is the engine itself, so it has no prefix to go by.
  const table = 'engine' in row && 'probe' in row ? 'engine' : TABLE[row.id.slice(0, 3)];
  return table ? [{ table, row } as unknown as Change] : [];
}

export type Acted<N extends CommandName> = { ok: true; value: CommandOutput<N> } | { ok: false; error: ApiError };
/**
 * Does something for the person: shows it at once, sends it, and puts it back with a plain sentence if the server says no.
 * Never throws. Pass `quiet` to show the error yourself, next to the field it belongs to.
 */
export async function act<N extends CommandName>(name: N, input: CommandInput<N>, opts: { quiet?: boolean; guess?: Guess[] } = {}): Promise<Acted<N>> {
  const takeBack = guess(opts.guess ?? GUESS[name]?.(input, app.getState()) ?? []);
  try {
    const value = await call(name, input);
    put(asChange(value));
    // The event normally got here first. If it's lost, the screen must not keep showing a guess.
    setTimeout(takeBack, 5000);
    return { ok: true, value };
  } catch (err) {
    takeBack();
    const error = err instanceof ApiError ? err : new ApiError('failed', sayError(err));
    if (!opts.quiet && error.code !== 'signed-out') toast(error.message, { tone: 'problem' });
    return { ok: false, error };
  }
}
