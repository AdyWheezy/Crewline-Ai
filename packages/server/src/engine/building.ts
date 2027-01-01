import { existsSync } from 'node:fs';
import { newId } from '@crewline/protocol';
import { buildPrompt, handoffFrom, hasRead } from './brief.ts';
import { attachmentParts } from './attach.ts';
import { opKey, type Ctx } from './context.ts';
import { OPT } from './decisions.ts';
import { moveTask, targetOf, wasDone, where, type NewDecision, engineRow } from './rows.ts';
import { runAgent, type RunResult } from './runs.ts';
import { oneLine } from './text.ts';
import type { Agent, Attachment, Attempt, Handoff, Job, Project, PromptPart, Task } from './types.ts';

const REMIND = `You stopped without handing anything in, so nothing has happened with your work yet. If it is ready, commit everything and call submit. If you can't go on, call report_blocked and say why. If only the person can settle something, use ask.`;
const FRESH_SESSIONS = 1;

/** One builder run: a place to work, the brief, the agent, and what its ending means. */
export async function build(ctx: Ctx, taskId: string, signal: AbortSignal): Promise<void> {
  const { store } = ctx, task = store.must('task', taskId), job = store.must('job', task.jobId), project = store.must('project', task.projectId), agent = store.must('agent', task.builderId);
  const engine = await engineProblem(ctx, agent);
  if (engine) { hold(ctx, task, 'environment', engine.reason, engine.decision); return; }
  const attempt = await place(ctx, project, job, task, agent);
  if (signal.aborted) return;
  const before = store.list('run', 'taskId = ? order by id desc limit 1', taskId).find((r) => r.attemptId === attempt.id);
  const can = ctx.s.engines.get(agent.engine) ? engineRow(store, agent.engine)?.probe?.capabilities.resume !== 'no' : false;
  const resume = can && attempt.session?.engine === agent.engine && attempt.session.cwd === attempt.worktree ? attempt.session : undefined;
  // Files take a moment to read, and a person may say something meanwhile. What the agent is told is what is on record when it starts.
  let now: Task, attached: PromptPart[];
  do { now = store.must('task', taskId); attached = await attachmentParts(ctx, resume ? now.feedback.flatMap((f) => f.files ?? []) : filesFor(ctx, job, now)); } while (store.must('task', taskId).version !== now.version);
  // It may have been stopped, dropped or given to somebody else while its folder was made.
  if (signal.aborted || now.phase !== 'building' || now.hold || now.builderId !== agent.id || store.must('job', job.id).paused) return;
  const prompt = buildPrompt(ctx, job, now, project, {
    resumed: Boolean(resume), interrupted: before?.outcome === 'interrupted' || before?.outcome === 'infra', handoff: resume ? null : attempt.handoff,
    failingAlready: failingAlready(ctx, project, now, attempt),
  });
  const result = await runAgent(ctx, {
    kind: 'build', job, task: now, attempt, agent, cwd: attempt.worktree, access: accessOf(ctx, agent), resume, remind: REMIND,
    prompt: [{ type: 'text', text: prompt }, ...attached],
    snapshot: () => ctx.s.git.snapshot(project, attempt.worktree, snapshotRef(attempt.id)),
    also: (w) => hasRead(ctx, w, job, taskId),
  }, signal);
  const row = store.must('attempt', attempt.id);
  // The session is kept as soon as there is one, so that the next turn can carry on in it.
  if (result.run.session && row.epoch === result.run.epoch) store.commit({ type: 'attempt.session', text: 'The session was saved', ...where(now) }, (w) => w.set('attempt', row, { session: result.steps || !resume ? result.run.session : null }));
  after(ctx, taskId, result);
}

/** Everything people have attached that is about this task. */
function filesFor(ctx: Ctx, job: Job, task: Task): Attachment[] {
  const said = ctx.store.list('message', 'jobId = ? order by id', job.id).filter((m) => m.from.kind === 'person' && (!m.taskId || m.taskId === task.id)).flatMap((m) => m.attachments);
  return [...new Map([...job.attachments, ...said].map((f) => [f.id, f])).values()];
}
export const snapshotRef = (attemptId: string): string => `refs/crewline/attempts/${attemptId}/latest`;
/** Full access is only for agents that are walled in some other way. */
const accessOf = (ctx: Ctx, agent: Agent) => (agent.access === 'read-only' || (agent.access === 'full' && ctx.s.config.isolation === 'local') ? 'workspace-write' : agent.access);

function failingAlready(ctx: Ctx, project: Project, task: Task, attempt: Attempt): string[] {
  const wanted = task.contract.acceptance.filter((c) => c.proof.startsWith('check:')).map((c) => c.proof.slice(6));
  return ctx.store.list('check_result', `treeSha = ? and json_extract(doc, '$.on') = 'base'`, attempt.baseSha ?? '').filter((r) => r.status === 'fail' && wanted.includes(r.checkId)).map((r) => project.checks.find((c) => c.id === r.checkId)?.name ?? r.name);
}

/** The attempt to work in: the current one, or a new one from the latest default branch. */
async function place(ctx: Ctx, project: Project, job: Job, task: Task, agent: Agent): Promise<Attempt> {
  const { store, s: { git } } = ctx;
  let attempt = task.attemptId ? store.get('attempt', task.attemptId) : null;
  if (attempt && (attempt.status === 'abandoned' || attempt.status === 'superseded')) attempt = null;
  if (attempt && attempt.builderId !== agent.id) {
    const from = store.get('agent', attempt.builderId);
    const row = attempt, handoff = handoffFrom(ctx, task, row, `${from?.name ?? 'Another agent'} worked on this first. You carry on in the same folder, on the same branch.`, lastWords(ctx, row.id));
    attempt = store.commit({ type: 'attempt.reassigned', text: `${agent.name} takes over “${task.title}”`, ...where(task) }, (w) => w.set('attempt', row, { builderId: agent.id, engine: agent.engine, session: null, handoff }));
  }
  if (!attempt) {
    const earlier = store.list('attempt', 'taskId = ? order by id desc', task.id), n = earlier.length + 1, id = newId('attempt', ctx.now());
    const base = await git.sync(project, targetOf(project, job));
    const branch = `crewline/${project.key}-${job.num}-${task.num}${n > 1 ? `-${n}` : ''}`.toLowerCase();
    attempt = store.commit({ type: 'attempt.started', text: n > 1 ? `A new attempt at “${task.title}” starts` : `Work on “${task.title}” starts`, ...where(task) }, (w) => {
      const row = w.add('attempt', { id, taskId: task.id, n, branch, worktree: '', builderId: agent.id, engine: agent.engine, baseSha: base, status: 'active', epoch: 0, session: null, handoff: earlier[0]?.handoff ?? null, snapshots: 0 });
      w.set('task', store.must('task', task.id), { attemptId: id, branch });
      return row;
    });
  }
  const row = attempt, there = Boolean(row.worktree) && existsSync(row.worktree);
  // Sent back from merging: the agent needs the newest version of the branch beside its own work to sort it out.
  const bringNewest = async (): Promise<void> => { if (task.feedback.some((f) => f.from === 'landing')) await git.createWorktree(project, { attemptId: row.id, branch: row.branch, from: await git.sync(project, targetOf(project, job)) }); };
  if (there) { await git.unlock(project, row.worktree); await bringNewest(); return row; }
  // New, or the folder is gone: start from what was handed in last, or from where it began, then put back the last thing that was saved.
  const last = store.list('candidate', 'taskId = ? order by id desc', task.id).find((c) => c.attemptId === row.id), base = row.baseSha ?? (await git.sync(project, targetOf(project, job)));
  const tree = await git.createWorktree(project, { attemptId: row.id, branch: row.branch, from: last?.headSha ?? base, base });
  if (row.snapshots) await git.restore(project, tree.path, snapshotRef(row.id)).catch((err: unknown) => ctx.s.log('warn', 'A snapshot could not be put back', { attempt: row.id, error: String(err) }));
  await bringNewest();
  return store.commit({ type: 'attempt.ready', text: `A folder for “${task.title}” is ready`, ...where(task) }, (w) => w.set('attempt', store.must('attempt', row.id), { worktree: tree.path, branch: tree.branch, session: null }));
}
const lastWords = (ctx: Ctx, attemptId: string): string => {
  const run = ctx.store.list('run', `json_extract(doc, '$.attemptId') = ? order by id desc limit 1`, attemptId)[0];
  return run ? ctx.store.steps(run.id, undefined, 40).filter((s) => s.kind === 'message').at(-1)?.body ?? '' : '';
};

/** Whether this engine can work at all right now, checked again if it could not last time. Costs nothing. */
export async function engineProblem(ctx: Ctx, agent: Agent): Promise<{ reason: string; decision: NewDecision } | null> {
  const { store, s: { engines } } = ctx;
  const look = (): { reason: string; fix: string } | null => {
    const row = engineRow(store, agent.engine);
    if (!engines.get(agent.engine) || row?.enabled === false) return { reason: `${row?.label ?? agent.engine} is turned off, and ${agent.name} works with it.`, fix: 'Turn it on under Crew, or give the task to someone else.' };
    const p = row?.probe;
    if (p && !p.installed) return { reason: `${row!.label} isn't installed on this computer.`, fix: `Run this in a terminal: ${row!.setup.install}` };
    if (p?.auth === 'signed-out') return signedOut(ctx, agent);
    return null;
  };
  let found = look();
  if (found && engines.get(agent.engine)) { await engines.probe(agent.engine).catch(() => {}); found = look(); }
  return found && { reason: found.reason, decision: environmentDecision(agent, found) };
}
function signedOut(ctx: Ctx, agent: Agent): { reason: string; fix: string } {
  const row = engineRow(ctx.store, agent.engine), label = row?.label ?? agent.engine, signIn = row?.setup.signIn ?? ctx.s.engines.get(agent.engine)?.setup.signIn;
  return { reason: `${label} is signed out, so ${agent.name} can't work.`, fix: signIn ? `Run this in a terminal on the computer Crewline runs on: ${signIn}` : 'Add a key for it under Settings.' };
}
const environmentDecision = (agent: Agent, p: { reason: string; fix: string }): NewDecision =>
  ({ kind: 'environment', title: `${agent.name} can't work right now`, detail: `${p.reason}\n\n${p.fix}\n\nWork carries on by itself once that is done.`, options: [{ ...OPT.retry, label: 'Check again' }, OPT.drop], suggested: 'retry', payload: { engine: agent.engine } });

function hold(ctx: Ctx, task: Task, kind: 'environment' | 'budget' | 'limit' | 'stuck', reason: string, decision?: NewDecision, until?: string): void {
  const now = ctx.store.must('task', task.id);
  if (now.hold || now.phase === 'done' || now.phase === 'dropped') return;
  moveTask(ctx, task.id, { type: 'held', hold: kind, reason, ...(until ? { until } : {}) }, { type: 'task.held', text: reason, patch: { activity: reason, activityAt: ctx.store.now().toISOString() }, ...(decision ? { decision: () => decision } : {}) });
}
export { hold as holdTask };

/** What the end of a builder run means for its task. Only code decides this, and only from how the run ended. */
function after(ctx: Ctx, taskId: string, r: RunResult): void {
  const { store } = ctx, task = store.must('task', taskId), attempt = task.attemptId ? store.get('attempt', task.attemptId) : null;
  // Handed in, waiting for a person, dropped, or taken over by a later run: nothing left to decide.
  if (task.phase !== 'building' || task.hold || r.live.handedIn || attempt?.epoch !== r.run.epoch) return;
  const name = r.run.agentName, stopped = r.error ?? '';
  switch (r.outcome) {
    case 'completed': return exhausted(ctx, task, attempt, r, `${name} finished twice without handing anything in.`);
    case 'stalled': {
      const fresh = store.list('run', `json_extract(doc, '$.attemptId') = ? and json_extract(doc, '$.outcome') = 'stalled'`, attempt.id).length;
      if (fresh > FRESH_SESSIONS) return exhausted(ctx, task, attempt, r, `${name} kept going in circles. ${stopped}`);
      return freshSession(ctx, task, attempt, r, `The earlier session was going in circles: ${stopped}`);
    }
    case 'limit': {
      const until = r.retryAt && Date.parse(r.retryAt) > ctx.now() ? r.retryAt : new Date(ctx.now() + ctx.time.limitMs).toISOString();
      return hold(ctx, task, 'limit', `${name} has reached a usage limit. It carries on by itself when the limit ends.`, undefined, until);
    }
    case 'budget': return hold(ctx, task, 'budget', stopped);
    case 'auth': {
      const agent = store.must('agent', r.run.agentId), p = signedOut(ctx, agent);
      return hold(ctx, task, 'environment', p.reason, environmentDecision(agent, p));
    }
    case 'infra': {
      if (r.failure === 'refused') return exhausted(ctx, task, attempt, r, stopped);
      if (r.failure === 'model') return hold(ctx, task, 'environment', stopped, { kind: 'environment', title: `${name} can't use its model`, detail: `${stopped}\n\nPick another model for ${name} under Crew, then try again.`, options: [OPT.retry, OPT.drop], suggested: 'retry' });
      if (r.failure === 'context-full') clearSession(ctx, task, attempt, r, 'The earlier session got too long, so this is a new one.');
      const n = task.counters.infra;
      ctx.notBefore.set(opKey('build', taskId), ctx.now() + ctx.time.backoffMs * 2 ** n);
      moveTask(ctx, taskId, { type: 'run.infra' }, { type: 'run.retrying', text: (to) => (to.hold ? to.hold.reason : `${name} had a hiccup, so it starts again soon`), feedback: [],
        decision: () => ({ kind: 'stuck', title: `“${task.title}” is stuck`, detail: `${name} kept failing to run. The last reason: ${stopped || 'none was given'}`, options: [OPT.retry, OPT.drop], suggested: 'retry' }) });
      return;
    }
    // Stopped by a person, or by Crewline closing. Whoever stopped it has said what happens next.
    case 'interrupted': case 'cancelled': return;
  }
}

function clearSession(ctx: Ctx, task: Task, attempt: Attempt, r: RunResult, why: string): Handoff {
  const handoff = handoffFrom(ctx, task, attempt, why, r.lastText), row = ctx.store.must('attempt', attempt.id);
  ctx.store.commit({ type: 'attempt.fresh', text: `${r.run.agentName} starts again with a fresh mind, in the same folder`, ...where(task) }, (w) => w.set('attempt', row, { session: null, handoff }));
  return handoff;
}
function freshSession(ctx: Ctx, task: Task, attempt: Attempt, r: RunResult, why: string): void { clearSession(ctx, task, attempt, r, why); }

/** This attempt is over. The next one starts from the latest default branch, with another agent if there is one. */
export function exhausted(ctx: Ctx, task: Task, attempt: Attempt, r: Pick<RunResult, 'lastText'>, reason: string): void {
  const handoff = handoffFrom(ctx, task, attempt, `An earlier attempt did not get there. ${reason}`, r.lastText), other = someoneElse(ctx, task);
  moveTask(ctx, task.id, { type: 'attempt.exhausted', reason }, {
    type: 'attempt.exhausted', text: (to) => (to.hold ? reason : `${oneLine(reason, 200)} A new attempt starts.`),
    // On a hold the attempt stays, so that a hint from a person continues the same work.
    patch: (to) => (to.hold ? {} : { attemptId: null, ...(other ? { builderId: other.id } : {}) }),
    also: (w, t) => { if (!t.hold) w.set('attempt', ctx.store.must('attempt', attempt.id), { status: 'abandoned', handoff }); },
  });
}

/** Another builder, on another engine if possible. Null when there is nobody else, or a person chose this one. */
function someoneElse(ctx: Ctx, task: Task): Agent | null {
  const now = ctx.store.get('agent', task.builderId), job = ctx.store.must('job', task.jobId);
  if (job.builderId || wasDone(ctx, `chosen:${task.id}`)) return null;
  const others = builders(ctx).filter((a) => a.id !== task.builderId);
  return others.find((a) => a.engine !== now?.engine) ?? others[0] ?? null;
}
export const usable = (ctx: Ctx, a: Agent): boolean => {
  const row = engineRow(ctx.store, a.engine);
  return !a.paused && !a.archivedAt && Boolean(ctx.s.engines.get(a.engine)) && row?.enabled !== false && row?.probe?.installed !== false && row?.probe?.auth !== 'signed-out';
};
export const builders = (ctx: Ctx): Agent[] => ctx.store.list('agent', '1 order by id').filter((a) => a.role === 'builder' && usable(ctx, a));
