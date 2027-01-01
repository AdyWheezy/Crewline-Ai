import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NO_USAGE } from '@crewline/protocol';
import type { Writer } from '../store/store.ts';
import { Recorder, withoutSecrets } from './activity.ts';
import { instructionsFor } from './brief.ts';
import { Meter, addUsage, budgetShare, countedBefore, saveUsageDay } from './budget.ts';
import { files, pictures } from './attach.ts';
import type { Ctx, LiveRun, Note } from './context.ts';
import { hostFor } from './permissions.ts';
import { agentActor, once, settings, engineRow } from './rows.ts';
import { Watch } from './stall.ts';
import { problem } from './text.ts';
import type { Access, Agent, AgentEvent, AgentSession, Attempt, Candidate, FailureCode, Job, PromptPart, Run, RunKind, RunOutcome, SessionRef, Task, TurnOutcome } from './types.ts';

export interface RunSpec {
  kind: RunKind; job: Job; task?: Task; attempt?: Attempt; candidate?: Candidate;
  agent: Agent; cwd: string; access: Access; prompt: PromptPart[]; resume?: SessionRef;
  /** What to say, once, to an agent that stopped without handing in. Null when nothing has to be handed in. */
  remind: string | null;
  /** Rows to write together with the new run. */
  also?: (w: Writer, run: Run) => void;
  /** Called after a tool that may have changed files, and at the end. Says which files there are now, or null when nothing changed. */
  snapshot?: () => Promise<string | null>;
}
export interface RunResult { run: Run; live: LiveRun; outcome: RunOutcome; failure: FailureCode | null; error: string | null; retryAt: string | null; lastText: string; steps: number }

const LEASE = 30_000;
const text = (t: string): PromptPart[] => [{ type: 'text', text: t }];

/** In 'local' isolation agents use the person's own sign-ins, so they get the same home folder. */
export const homeFor = (ctx: Ctx, agent: Agent): string => {
  if (ctx.s.config.isolation === 'local') return homedir();
  const home = join(ctx.s.config.dataDir, 'homes', agent.id);
  mkdirSync(home, { recursive: true });
  return home;
};

/** One agent process, from start to finish. Says how it ended; what that means for the task is for the caller. */
export async function runAgent(ctx: Ctx, spec: RunSpec, signal: AbortSignal): Promise<RunResult> {
  const { store } = ctx, { job, task, agent } = spec, actor = agentActor(agent), abort = new AbortController();
  let run = store.commit({ type: 'run.started', text: `${agent.name} started`, actor, projectId: job.projectId, jobId: job.id, taskId: task?.id ?? null }, (w) => {
    const row = w.add('run', {
      kind: spec.kind, projectId: job.projectId, jobId: job.id, taskId: task?.id ?? null, attemptId: spec.attempt?.id ?? null, candidateId: spec.candidate?.id ?? null,
      agentId: agent.id, agentName: agent.name, engine: agent.engine, model: agent.model, epoch: spec.attempt ? spec.attempt.epoch + 1 : 1, status: 'starting', outcome: null, error: null, failure: null,
      session: null, pid: null, leaseUntil: new Date(ctx.now() + LEASE).toISOString(), startedAt: store.now().toISOString(), endedAt: null, lastEventAt: null, steps: 0, usage: { ...NO_USAGE },
    });
    if (spec.attempt) w.set('attempt', store.must('attempt', spec.attempt.id), { epoch: row.epoch, status: 'active', engine: agent.engine, builderId: agent.id });
    spec.also?.(w, row);
    return row;
  });
  const live: LiveRun = {
    run, agent, cwd: spec.cwd, access: spec.access, session: null, handedIn: false, plan: null, planTries: 0, review: null, handing: false, notes: [], told: new Set((spec.kind === 'build' && task?.feedback || []).map((f) => f.text)), waiting: 0, answers: new Map(), stopping: null,
    stop(outcome, reason) { if (live.stopping) return; live.stopping = { outcome, reason }; abort.abort(); },
    finishSoon() { live.handedIn = true; setTimeout(() => { if (ctx.live.has(run.id)) abort.abort(); }, ctx.time.endTurnMs).unref(); },
  };
  ctx.live.set(run.id, live);
  const onAbort = (): void => live.stop('cancelled', 'It was stopped.');
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();

  const recorder = new Recorder(ctx, run.id, agent.name), watch = new Watch(ctx.now());
  let meter = new Meter(null), pid: number | null = null, first = true, snapshots = 0, lastSnapshot = 0, snapping: Promise<void> | null = null;
  let retryAt: string | null = null, failure: FailureCode | null = null, error: string | null = null, outcome: RunOutcome = 'completed';

  /** Writes what is new to the database, at most every couple of seconds, so that watching costs little. */
  let dirty = false, saved = 0;
  const save = (end?: Partial<Run>): void => {
    if (!dirty && !end) return;
    dirty = false; saved = ctx.now();
    const at = store.now().toISOString(), fresh = meter.take(), begun = first;
    first = false;
    store.tx(() => {
      saveUsageDay(ctx, live.run, fresh, begun);
      const row = store.must('run', run.id), jobRow = store.must('job', job.id), taskRow = task ? store.get('task', task.id) : null;
      const what = end?.status === 'ended' ? { type: 'run.ended', text: `${agent.name} stopped working` } : { type: 'run.progress', text: recorder.sentence };
      run = live.run = store.commit({ ...what, actor, projectId: job.projectId, jobId: job.id, taskId: task?.id ?? null }, (w) => {
        if (fresh.length) w.set('job', jobRow, { usage: fresh.reduce((sum, [, u]) => addUsage(sum, u), jobRow.usage) });
        if (taskRow && spec.kind === 'build' && taskRow.phase === 'building' && taskRow.activity !== recorder.sentence) w.set('task', taskRow, { activity: recorder.sentence, activityAt: at });
        if (snapshots && spec.attempt) { const a = store.must('attempt', spec.attempt.id); w.set('attempt', a, { snapshots: a.snapshots + snapshots }); snapshots = 0; }
        return w.set('run', row, { steps: recorder.count, usage: meter.total, pid, lastEventAt: at, leaseUntil: new Date(ctx.now() + LEASE).toISOString(), model: live.run.model, ...(live.session ? { session: live.session.ref } : {}), ...end });
      });
    });
  };
  const snapshot = async (): Promise<void> => {
    if (!spec.snapshot || snapping) return snapping ?? undefined;
    lastSnapshot = ctx.now();
    snapping = spec.snapshot().then((tree) => { if (tree) { snapshots++; dirty = true; watch.files(tree); } }, (err: unknown) => ctx.s.log('warn', 'A snapshot failed', { run: run.id, error: problem(err) })).finally(() => { snapping = null; });
    return snapping;
  };

  const inputs = new Map<string, boolean>();
  const on = (raw: AgentEvent): void => {
    const e = withoutSecrets(ctx, raw);
    watch.heard(ctx.now());
    recorder.on(e);
    dirty = true;
    switch (e.type) {
      case 'session.started': if (e.model && !agent.model) run = live.run = { ...live.run, model: e.model }; break;
      case 'tool.started': watch.started(e.id, e.name, e.title, e.input); inputs.set(e.id, e.kind === 'edit'); break;
      case 'tool.completed': {
        const changed = inputs.get(e.id) === true || Boolean(e.files?.length);
        inputs.delete(e.id);
        watch.finished(e.id, `${e.status} ${e.output ?? ''}`, changed && e.status === 'ok');
        if (ctx.now() - lastSnapshot >= ctx.time.snapshotMs) void snapshot();
        break;
      }
      case 'usage': meter.read(e.usage); break;
      case 'limit': noteLimit(ctx, agent, e); if (e.status === 'reached' && e.resetsAt) retryAt = e.resetsAt; break;
      default:
    }
    if (ctx.now() - saved >= ctx.time.progressMs) { save(); overBudget(); }
  };
  const overBudget = (): void => {
    const { used, why } = budgetShare(ctx, store.must('job', job.id));
    if (used >= 1) { live.stop('budget', why); return; }
    if (used >= 0.8 && once(ctx, `warned:${job.id}:${job.budgetUsd}:${job.budgetTokens}`)) live.notes.push({ messageId: null, text: 'Most of the budget for this job is used. Finish what matters most, commit it and hand it in.' });
  };

  /** Gets words to the agent now if its engine can take them. If not they wait for its next tool call or turn. */
  let nudged = false;
  const nudge = (fact: string): void => {
    recorder.note(`Crewline nudged ${agent.name}`, fact);
    if (nudged || !live.session?.steer) { live.stop('stalled', fact); return; }
    nudged = true;
    watch.heard(ctx.now());
    live.session.steer(text(`${fact} Try something different. If the work is done, commit it and hand it in. If you can't go on, use report_blocked.`)).catch(() => live.stop('stalled', fact));
  };
  /** Nobody is stopped for taking long, only for having nothing new to show twice in a row. */
  const checkIn = (): void => {
    const now = watch.checkIn(ctx.now(), ctx.time.checkInMs), minutes = Math.max(1, Math.round(ctx.time.checkInMs / 60_000));
    if (now === 'stop') live.stop('stalled', `${agent.name} was busy for ${minutes * 2} minutes with nothing new to show for it.`);
    if (now !== 'ask') return;
    const question = `You have been busy for ${minutes} minutes, and nothing new came of it: no new result, and no file you hadn't changed before. If you are getting somewhere, commit what works and carry on. If not, try another way, or use report_blocked and say what is in the way.`;
    recorder.note(`Crewline checked in with ${agent.name}`, question);
    void give(ctx, live, { messageId: null, text: question });
  };
  const quietMs = settings(ctx).quietMinutes * 60_000;
  const timer = setInterval(() => {
    if (live.stopping || live.handedIn) return;
    if (live.waiting) { watch.waited(ctx.now()); return; }
    const circling = watch.circling();
    if (circling) nudge(circling);
    else if (watch.silent(ctx.now(), quietMs)) nudge(`${agent.name} has shown no sign of life for ${Math.max(1, Math.round(quietMs / 60_000))} minutes.`);
    else { checkIn(); save(); overBudget(); }
  }, ctx.time.watchMs);

  const door = ctx.s.door.issue(run);
  let session: AgentSession | null = null;
  try {
    const provider = ctx.s.engines.get(agent.engine);
    if (!provider) throw Object.assign(new Error(`${agent.engine} is turned off, or Crewline doesn't know it.`), { code: 'auth' });
    const home = homeFor(ctx, agent), start = ctx.s.engines.launcher({ home, workspace: spec.cwd });
    session = await provider.open({
      runId: run.id, cwd: spec.cwd, ...(agent.model ? { model: agent.model } : {}), ...(agent.effort ? { effort: agent.effort } : {}),
      instructions: instructionsFor(ctx, spec.kind, store.must('project', job.projectId), agent.instructions), access: spec.access, ...(spec.resume ? { resume: spec.resume } : {}),
      mcpServers: door.mcp, env: ctx.s.engines.env(agent.engine, home), launch: (cmd) => { const p = start(cmd); pid ??= p.pid ?? null; return p; },
    }, hostFor(ctx, live), abort.signal);
    live.session = session;
    if (spec.resume) meter = new Meter(countedBefore(ctx, run, session.ref.nativeId));
    dirty = true;
    save({ status: 'running' });

    let prompt = spec.prompt, reminded = false;
    for (;;) {
      const end = await turn(session, prompt, abort.signal, ctx.time.stopMs, on);
      if (end.status === 'failed') { ({ outcome, failure, error } = meaning(end)); retryAt = end.retryAt ?? retryAt; break; }
      if (live.stopping || live.handedIn) break;
      if (end.status === 'stopped') { outcome = 'infra'; failure = 'unknown'; error = 'The engine stopped by itself.'; break; }
      if (live.notes.length) { const said = takeNotes(ctx, live); prompt = [...text(said.text), ...said.images]; recorder.note('Passed on a message'); continue; }
      if (!spec.remind || reminded) break;
      reminded = true;
      recorder.note(`Reminded ${agent.name} to hand in`);
      prompt = text(spec.remind);
    }
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    ({ outcome, failure, error } = code === 'auth' ? { outcome: 'auth' as const, failure: 'auth' as const, error: problem(err) } : { outcome: 'infra' as const, failure: 'crashed' as const, error: problem(err) });
  } finally {
    clearInterval(timer);
    signal.removeEventListener('abort', onAbort);
    door.revoke();
    await settle(session?.close(), ctx.time.stopMs);
    recorder.end();
  }
  if (live.stopping && !live.handedIn) { outcome = live.stopping.outcome; error = live.stopping.reason; failure = null; }
  if (live.handedIn) { outcome = 'completed'; error = null; failure = null; }
  error &&= ctx.s.vault.redact(error);
  await (snapping as Promise<void> | null);
  await snapshot();
  ctx.live.delete(run.id);
  save({ status: 'ended', outcome, failure, error, endedAt: store.now().toISOString(), leaseUntil: null });
  return { run, live, outcome, failure, error, retryAt, lastText: recorder.lastText, steps: recorder.count };
}

/** One turn. If the engine doesn't stop when it is told to, it isn't waited for. */
async function turn(session: AgentSession, prompt: PromptPart[], signal: AbortSignal, stopMs: number, on: (e: AgentEvent) => void): Promise<TurnOutcome> {
  const it = session.prompt(prompt, signal)[Symbol.asyncIterator]();
  let gaveUp!: () => void, late: NodeJS.Timeout | undefined;
  const given = new Promise<'gave-up'>((done) => { gaveUp = () => { late = setTimeout(() => done('gave-up'), stopMs); }; });
  if (signal.aborted) gaveUp(); else signal.addEventListener('abort', gaveUp, { once: true });
  try {
    for (;;) {
      const next = await Promise.race([it.next(), given]);
      if (next === 'gave-up') return { status: 'stopped' };
      if (next.done) return signal.aborted ? { status: 'stopped' } : { status: 'failed', code: 'protocol', message: 'The engine stopped without saying how it went.' };
      on(next.value);
      if (next.value.type === 'turn.completed' && !next.value.childOf) return next.value.outcome;
    }
  } finally { clearTimeout(late); signal.removeEventListener('abort', gaveUp); }
}
const settle = (p: Promise<unknown> | undefined, ms: number): Promise<unknown> => (p ? Promise.race([p.catch(() => {}), new Promise((done) => { setTimeout(done, ms).unref(); })]) : Promise.resolve());

function meaning(end: Extract<TurnOutcome, { status: 'failed' }>): { outcome: RunOutcome; failure: FailureCode; error: string } {
  return { outcome: end.code === 'auth' ? 'auth' : end.code === 'limit' ? 'limit' : 'infra', failure: end.code, error: end.message };
}

function noteLimit(ctx: Ctx, agent: Agent, e: Extract<AgentEvent, { type: 'limit' }>): void {
  const row = engineRow(ctx.store, agent.engine);
  if (!row) return;
  const next = { name: e.name, status: e.status, ...(e.usedFraction === undefined ? {} : { usedFraction: e.usedFraction }), ...(e.resetsAt ? { resetsAt: e.resetsAt } : {}) };
  if (JSON.stringify(row.limits.find((l) => l.name === e.name)) === JSON.stringify(next)) return;
  ctx.store.commit({ type: 'engine.limits', text: `${row.label}: ${e.name}` }, (w) => w.set('engine', row, { limits: [...row.limits.filter((l) => l.name !== e.name), next] }));
}

/** Hands over what people have said since the agent last looked, and records that it arrived. */
export function takeNotes(ctx: Ctx, live: LiveRun): { text: string; images: ReturnType<typeof pictures> } {
  const notes = live.notes.splice(0);
  arrived(ctx, live, notes);
  return inWords(notes);
}
/** Gives words to an agent that is working, if its engine can take them now. Otherwise they wait for its next tool call or turn. Counted as heard only once they have arrived. */
export async function give(ctx: Ctx, live: LiveRun, note: Note): Promise<boolean> {
  live.notes.push(note);
  const session = live.session;
  if (!session?.steer || live.handing) return false;
  const notes = live.notes.splice(0), said = inWords(notes);
  try { await session.steer([...text(said.text), ...said.images]); } catch { live.notes.unshift(...notes); return false; }
  if (!ctx.stopping) arrived(ctx, live, notes);
  return true;
}
const inWords = (notes: Note[]): { text: string; images: ReturnType<typeof pictures> } =>
  ({ text: notes.map((n) => [n.messageId ? `The person you work for says:\n${n.text}` : n.text, files(n.more ?? [])].filter(Boolean).join('\n\n')).join('\n\n'), images: pictures(notes.flatMap((n) => n.more ?? [])) });
function arrived(ctx: Ctx, live: LiveRun, notes: Note[]): void {
  for (const n of notes) live.told.add(n.text);
  const rows = notes.flatMap((n) => { const m = n.messageId ? ctx.store.get('message', n.messageId) : null; return m && m.delivery !== 'delivered' ? [m] : []; });
  if (rows.length) ctx.store.commit({ type: 'message.delivered', text: `${live.agent.name} got the message`, projectId: live.run.projectId, jobId: live.run.jobId, taskId: live.run.taskId }, (w) => rows.forEach((m) => w.set('message', m, { delivery: 'delivered' })));
}
