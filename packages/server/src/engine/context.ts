import type { Access, Agent, AgentSession, Run, RunOutcome, SubmitPlan, SubmitReview } from './types.ts';
import type { Services } from '../ports.ts';
import type { Store } from '../store/store.ts';
import { problem } from './text.ts';

/** Every wait in the supervisor, in one place, so tests can make them short. */
export interface Timing {
  /** The safety net: how often everything is looked at even when nothing said it changed. */
  tickMs: number;
  /** The first wait after an engine hiccup. Doubles each time. */
  backoffMs: number;
  snapshotMs: number;
  /** How long an agent may take to finish its sentence after handing in. */
  endTurnMs: number;
  /** How often a working run is written to the log. */
  progressMs: number;
  /** How often a run is looked at for silence. */
  watchMs: number;
  pullMs: number;
  /** The wait after a usage limit that came without a time. */
  limitMs: number;
  /** After this long without an answer, a permission request stops holding a slot. */
  permissionMs: number;
  /** How long an agent may take to stop before its session is closed on it. */
  stopMs: number;
  /** With more than this waiting for people, nothing new is started by itself. */
  waitingForPeople: number;
}
export const TIMING: Timing = { tickMs: 15_000, backoffMs: 5000, snapshotMs: 30_000, endTurnMs: 10_000, progressMs: 2000, watchMs: 10_000, pullMs: 60_000,
  limitMs: 15 * 60_000, permissionMs: 60 * 60_000, stopMs: 10_000, waitingForPeople: 5 };

export type OpKind = 'plan' | 'build' | 'prove' | 'review' | 'land' | 'pull' | 'chat' | 'mend';
/** One piece of work in progress. There is never more than one for the same subject. */
export interface Op { kind: OpKind; subject: string; abort: AbortController; done: Promise<void> }

/** What the supervisor keeps in memory about a run. Everything that matters after a restart is in the database. */
export interface LiveRun {
  run: Run; agent: Agent; cwd: string; access: Access; session: AgentSession | null;
  /** Set by the tool that ended the agent's work: submit, submit_plan, submit_review, a blocking question or report_blocked. */
  handedIn: boolean;
  plan: SubmitPlan | null; planTries: number;
  review: SubmitReview | null;
  /** Words from a person that the agent has not seen yet. */
  notes: { messageId: string | null; text: string }[];
  /** When it last read everything there was to read. */
  toldAt: string;
  /** How many permission requests it is waiting for. That time is not silence. */
  waiting: number;
  answers: Map<string, (option: string, text: string | null) => void>;
  stopping: { outcome: RunOutcome; reason: string } | null;
  stop(outcome: RunOutcome, reason: string): void;
  /** Ends the turn soon, giving the agent a moment to finish. */
  finishSoon(): void;
}

export interface Ctx {
  s: Services; store: Store; time: Timing;
  ops: Map<string, Op>; live: Map<string, LiveRun>;
  /** Not before this time, by task id. */
  notBefore: Map<string, number>;
  /** Unexpected errors in a row, by operation. */
  errors: Map<string, { n: number; last: string }>;
  /** Open tasks without a reason to be where they are, and since when. */
  orphans: Map<string, number>;
  stopping: boolean;
  wake(): void;
  now(): number;
}

export const opKey = (kind: OpKind, subject: string): string => `${kind}:${subject}`;

/** Starts work on a subject unless it is already being worked on. Never throws, and always wakes the scheduler at the end. */
export function launch(ctx: Ctx, kind: OpKind, subject: string, work: (signal: AbortSignal) => Promise<void>): boolean {
  const key = opKey(kind, subject);
  if (ctx.stopping || ctx.ops.has(key)) return false;
  const abort = new AbortController();
  const done = Promise.resolve().then(() => work(abort.signal)).then(
    () => { ctx.errors.delete(key); },
    (err: unknown) => {
      if (abort.signal.aborted || ctx.stopping) return;
      const n = (ctx.errors.get(key)?.n ?? 0) + 1;
      ctx.errors.set(key, { n, last: problem(err) });
      ctx.notBefore.set(key, ctx.now() + ctx.time.backoffMs * 2 ** (n - 1));
      ctx.s.log('error', `${kind} failed`, { subject, n, error: err instanceof Error ? err.stack : String(err) });
    },
  ).finally(() => { ctx.ops.delete(key); ctx.wake(); });
  ctx.ops.set(key, { kind, subject, abort, done });
  return true;
}
export const busy = (ctx: Ctx, kind: OpKind, subject: string): boolean => ctx.ops.has(opKey(kind, subject));
export const tooSoon = (ctx: Ctx, key: string): boolean => (ctx.notBefore.get(key) ?? 0) > ctx.now();
export const running = (ctx: Ctx, kind: OpKind): number => [...ctx.ops.values()].filter((o) => o.kind === kind).length;
export const liveFor = (ctx: Ctx, taskId: string): LiveRun | undefined => [...ctx.live.values()].find((l) => l.run.taskId === taskId && l.run.kind === 'build');
