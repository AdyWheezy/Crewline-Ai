import type { Member, Settings, Step, TableName, Tables } from './domain.ts';

/**
 * One entry in the log. The changed rows travel with it, so a client needs no logic of its own to stay
 * right: it puts the rows in place. State and event are written in the same transaction.
 */
export interface LogEvent {
  seq: number; at: string;
  /** For example 'task.landed'. The past-tense name of what happened. */
  type: string;
  actor: { kind: 'person' | 'agent' | 'system'; id: string; name: string };
  projectId: string | null; jobId: string | null; taskId: string | null;
  /** One plain sentence for the history. */
  text: string;
  changes: Change[];
}
export type Change = { [K in TableName]: { table: K; row: Tables[K] } | { table: K; id: string; gone: true } }[TableName];

export type State = { [K in TableName]: Record<string, Tables[K]> };
export type Edition = 'solo' | 'team';
export interface Snapshot { seq: number; state: State; me: Member; edition: Edition; version: string; demo: boolean; settings: Settings }

export const emptyState = (): State => ({ member: {}, project: {}, agent: {}, engine: {}, connection: {}, job: {}, task: {}, attempt: {}, run: {},
  candidate: {}, check_result: {}, review: {}, landing: {}, decision: {}, message: {}, settings: {} });

/** Applies events in order. Rows that didn't change keep their identity, so nothing else redraws. */
export function reduce(state: State, events: readonly LogEvent[]): State {
  let next = state;
  const copied = new Set<TableName>();
  for (const event of events) for (const change of event.changes) {
    const table = change.table;
    const id = 'gone' in change ? change.id : change.row.id;
    const had = next[table][id];
    if (!('gone' in change) && had && had.version >= change.row.version) continue;
    if ('gone' in change && !had) continue;
    if (next === state) next = { ...state };
    if (!copied.has(table)) { (next as Record<string, unknown>)[table] = { ...next[table] }; copied.add(table); }
    if ('gone' in change) delete next[table][id];
    else (next[table] as Record<string, unknown>)[id] = change.row;
  }
  return next;
}

// ---------------------------------------------------------------- the socket

export type ClientFrame =
  | { t: 'hello'; since: number | null }
  /** Replaces the whole set. Only runs on screen are streamed. */
  | { t: 'watch'; runs: string[] }
  | { t: 'ping' };
export type ServerFrame =
  | { t: 'snapshot'; snapshot: Snapshot }
  | { t: 'events'; events: LogEvent[] }
  /** Steps are upserted by runId and n. */
  | { t: 'steps'; runId: string; steps: Step[] }
  /** Text still being written. Empty when the message is finished. */
  | { t: 'live'; runId: string; text: string }
  | { t: 'pong' }
  | { t: 'bye'; reason: 'signed-out' | 'restarting' | 'behind' };
