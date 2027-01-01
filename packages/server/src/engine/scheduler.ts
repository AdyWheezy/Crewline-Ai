import { IllegalMove, mayLandAlone } from '@crewline/protocol';
import { build, holdTask } from './building.ts';
import { jobRoom, usedUp } from './budget.ts';
import { closeJob, describeJob } from './closing.ts';
import { isStale } from './checking.ts';
import { SHAKY, busy, gaveUp, launch, liveFor, opKey, running, tooSoon, type Ctx } from './context.ts';
import { OPT, landDecision, passOnLateAnswers, settleHold } from './decisions.ts';
import { apply } from './approving.ts';
import { stepFrozen } from './frozen.ts';
import { openLanding, sendBack, stepLandings } from './landing.ts';
import { stepJob } from './plan.ts';
import { clash } from './planRules.ts';
import { evidenceFor, prove } from './proving.ts';
import { review } from './reviewing.ts';
import { decisionsFor, isClosed, moveTask, raise, setActivity, settings, tasksOf, unheard, where, engineRow } from './rows.ts';
import { pass, stepChats } from './say.ts';
import { Conflict } from '../store/store.ts';
import { oneLine } from './text.ts';
import type { Job, Task } from './types.ts';

/**
 * One look at everything: put right what is out of place, then start what can start. It decides from the rows alone,
 * so running it twice, late or after a crash gives the same answer.
 */
export function tick(ctx: Ctx): void {
  const { store } = ctx;
  if (ctx.stopping) return;
  const jobs = store.list('job', `state in ('planning', 'plan_ready', 'active') order by id`);
  stopStale(ctx);
  for (const job of jobs) guard(ctx, `job:${job.id}`, () => {
    if (job.state !== 'active') return stepJob(ctx, job);
    // While it is paused answers still count, but no work starts.
    for (const task of tasksOf(ctx, job.id)) if (!isClosed(task)) guard(ctx, `task:${task.id}`, () => stepTask(ctx, task, job.paused));
    describeJob(ctx, store.must('job', job.id));
    closeJob(ctx, store.must('job', job.id));
  });
  // Work of a job that was dropped is dropped with it.
  for (const task of store.list('task', `phase not in ('done', 'dropped') and jobId in (select id from job where state = 'dropped')`)) guard(ctx, `dropped:${task.id}`, () => { moveTask(ctx, task.id, { type: 'dropped' }, { type: 'task.dropped', text: `“${task.title}” was left out` }); });
  for (const d of store.list('decision', `status = 'open' and jobId in (select id from job where state in ('dropped', 'done')) and (taskId is null or taskId in (select id from task where phase in ('done', 'dropped')))`))
    guard(ctx, `over:${d.id}`, () => { store.commit({ type: 'decision.expired', text: 'This is no longer needed', projectId: d.projectId, jobId: d.jobId, taskId: d.taskId }, (w) => w.set('decision', d, { status: 'expired' })); });
  startBuilds(ctx);
  for (const project of store.list('project')) guard(ctx, `project:${project.id}`, () => {
    stepFrozen(ctx, project);
    stepLandings(ctx, store.must('project', project.id));
  });
  stepChats(ctx);
  sweep(ctx);
}

/** One broken row must not stop everything else. */
function guard(ctx: Ctx, what: string, fn: () => void): void {
  try { fn(); } catch (err) {
    // Somebody was faster. The next look sees where things are now.
    if (err instanceof Conflict || err instanceof IllegalMove) { ctx.s.log('info', 'Something moved first', { what, error: err.message }); return; }
    ctx.s.log('error', 'The supervisor hit a problem', { what, error: err instanceof Error ? err.stack : String(err) });
  }
}

/** Ends work that no longer has a reason: its task was dropped, held, given to somebody else, or its job was paused. */
function stopStale(ctx: Ctx): void {
  const { store } = ctx;
  for (const l of ctx.live.values()) {
    if (l.stopping || l.handedIn) continue;
    const job = store.get('job', l.run.jobId), task = l.run.taskId ? store.get('task', l.run.taskId) : null;
    if (!job || job.state === 'dropped' && l.run.kind !== 'chat') l.stop('cancelled', 'The job was stopped.');
    else if (job.paused && l.run.kind !== 'chat') l.stop('cancelled', 'The job was paused.');
    else if (engineRow(store, l.run.engine)?.enabled === false) l.stop('cancelled', 'Its engine was turned off.');
    else if (l.run.taskId && (!task || isClosed(task))) l.stop('cancelled', 'The task was left out.');
    else if (l.run.kind === 'build' && task!.builderId !== l.run.agentId) l.stop('cancelled', 'The task went to somebody else.');
    else if (l.run.kind === 'build' && task!.hold && task!.hold.kind !== 'permission') l.stop('cancelled', 'The task is on hold.');
    else if (l.run.kind === 'review' && (task!.phase !== 'reviewing' || task!.hold)) l.stop('cancelled', 'The review is no longer needed.');
  }
  for (const op of ctx.ops.values()) {
    if (op.kind === 'prove') { const task = store.get('task', op.subject); if (!task || task.phase !== 'proving' || task.hold) op.abort.abort(); }
    if (op.kind === 'land') {
      // The next in the queue shouldn't wait for checks on something that isn't going to be merged now.
      const l = store.get('landing', op.about ?? ''), task = l && store.get('task', l.taskId);
      if (!l || !task || (l.status !== 'pushing' && (task.phase !== 'landing' || task.hold || store.get('job', task.jobId)?.paused))) op.abort.abort();
    }
  }
}

function stepTask(ctx: Ctx, task: Task, paused: boolean): void {
  if (shaky(ctx, task)) return;
  if (task.hold) return settleHold(ctx, task);
  if (passOnLateAnswers(ctx, task, (live, text) => { void pass(ctx, live, null, text); })) return ctx.wake();
  if ((task.phase === 'proving' || task.phase === 'reviewing') && unheard(task)) return sendBack(ctx, task);
  if (task.phase === 'reviewing' && staleProof(ctx, task)) return;
  if (paused && task.phase !== 'approving' && task.phase !== 'draft') return;
  switch (task.phase) {
    case 'draft': moveTask(ctx, task.id, { type: 'approved' }, { type: 'task.approved', text: 'Ready to start' }); return;
    case 'proving': if (!tooSoon(ctx, opKey('prove', task.id))) launch(ctx, 'prove', task.id, (signal) => prove(ctx, task.id, signal)); return;
    case 'reviewing': if (!tooSoon(ctx, opKey('review', task.id)) && running(ctx, 'review') < settings(ctx).maxRunning) launch(ctx, 'review', task.id, (signal) => review(ctx, task.id, signal)); return;
    case 'approving': return approve(ctx, task);
    default:
  }
}

function staleProof(ctx: Ctx, task: Task): boolean {
  if (!isStale(ctx, ctx.store.must('project', task.projectId), ctx.store.must('candidate', task.candidateId!))) return false;
  moveTask(ctx, task.id, { type: 'proof.stale' }, { type: 'checks.changed', text: 'The checks have changed, so they run again' });
  return true;
}

/** The same step failed again and again for a reason nobody planned for. A person should know. */
function shaky(ctx: Ctx, task: Task): boolean {
  if (task.hold) return false;
  const kind = ({ building: 'build', proving: 'prove', reviewing: 'review', landing: 'land' } as const)[task.phase as 'building' | 'proving' | 'reviewing' | 'landing'];
  const bad = kind && (kind === 'land' ? gaveUp(ctx, opKey(kind, task.projectId), SHAKY, openLanding(ctx, task.id)?.id ?? '') : gaveUp(ctx, opKey(kind, task.id)));
  if (!bad) return false;
  holdTask(ctx, task, 'environment', oneLine(bad, 300), { kind: 'environment', title: `“${task.title}” can't go on`, detail: `Crewline tried ${SHAKY} times. The last problem was: ${bad}`, options: [OPT.retry, OPT.drop], suggested: 'retry' });
  return true;
}

function approve(ctx: Ctx, task: Task): void {
  const { store } = ctx, candidate = store.must('candidate', task.candidateId!), d = decisionsFor(ctx, task.id, 'land').find((x) => x.candidateId === candidate.id && x.status !== 'expired');
  // Only an answer about exactly this candidate counts. One about older work says nothing about this.
  if (d?.status === 'answered') return apply(ctx, task, d);
  if (unheard(task)) return sendBack(ctx, task);
  if (staleProof(ctx, task) || d) return;
  const project = store.must('project', task.projectId), alone = mayLandAlone(project, task, candidate, evidenceFor(ctx, project, task, candidate));
  const assumed = decisionsFor(ctx, task.id, 'question').filter((q) => q.status === 'open').map((q) => `${q.title}${q.suggested ? ` ${q.options.find((o) => o.id === q.suggested)?.label ?? ''}` : ''}`);
  store.commit({ type: 'decision.requested', text: `“${task.title}” is ready to merge`, ...where(task) }, (w) => {
    for (const old of decisionsFor(ctx, task.id, 'land')) if (old.status === 'open') w.set('decision', old, { status: 'expired' });
    raise(w, where(task), landDecision(task, candidate, alone.ok ? 'You asked to see it' : alone.why, assumed));
  });
}

// ---------------------------------------------------------------- starting work

/** Work that was sent back goes first, then what others wait for, then the oldest. */
function startBuilds(ctx: Ctx): void {
  const { store } = ctx, set = settings(ctx), open = store.list('task', `phase in ('building', 'ready') order by id`).filter((t) => !t.hold);
  const waitedFor = (t: Task): number => open.filter((o) => o.dependsOn.includes(t.id)).length;
  open.sort((a, b) => Number(b.phase === 'building') - Number(a.phase === 'building') || waitedFor(b) - waitedFor(a));
  for (const task of open) guard(ctx, `start:${task.id}`, () => {
    if (busy(ctx, 'build', task.id)) return;
    const why = whyNot(ctx, task, set);
    if (why) { if (why.say) setActivity(ctx, task.id, why.text); return; }
    if (task.phase === 'ready') moveTask(ctx, task.id, { type: 'slot.granted' }, { type: 'task.started', text: `Work on “${task.title}” starts` });
    launch(ctx, 'build', task.id, (signal) => build(ctx, task.id, signal));
  });
}

interface Wait { text: string; say: boolean }
const later = (text: string, say = true): Wait => ({ text, say });
/** The one reason a task that could be built isn't being built. Null when it can start. */
function whyNot(ctx: Ctx, task: Task, set: ReturnType<typeof settings>): Wait | null {
  const { store } = ctx, job = store.must('job', task.jobId), builder = store.get('agent', task.builderId);
  if (job.paused) return later('The job is paused', false);
  if (task.phase === 'ready') {
    const before = task.dependsOn.map((id) => store.get('task', id)), gone = before.find((t) => !t || t.phase === 'dropped');
    if (gone !== undefined) {
      const reason = `It was meant to build on “${gone?.title ?? 'another task'}”, which was left out.`;
      holdTask(ctx, task, 'stuck', reason, { kind: 'stuck', title: `Start “${task.title}” anyway?`, detail: reason, options: [{ ...OPT.retry, label: 'Start anyway' }, OPT.hint, OPT.drop], allowText: true });
      return later(reason, false);
    }
    const first = before.find((t) => t!.phase !== 'done');
    if (first) return later(`Waiting for “${first.title}” to be merged first`);
  }
  if (tooSoon(ctx, opKey('build', task.id))) return later('Starting again in a moment');
  if (!builder || builder.archivedAt) {
    holdTask(ctx, task, 'environment', 'Its builder has left the crew. Give the task to somebody else.');
    return later('Its builder has left the crew', false);
  }
  if (builder.paused) return later(`${builder.name} is paused`);
  if (task.phase === 'ready') {
    const now = store.list('task', `projectId = ? and phase in ('building', 'proving', 'reviewing', 'approving', 'landing')`, task.projectId), exclusive = store.must('project', task.projectId).exclusivePaths;
    const other = now.find((t) => clash(t.contract.expectedPaths, task.contract.expectedPaths, exclusive));
    if (other) return later(`Waiting for “${other.title}”, which changes the same files`);
    // A request somebody just made always starts. What follows from it waits while people have enough to look at.
    const asked = !tasksOf(ctx, job.id).some((t) => t.phase !== 'ready' && t.phase !== 'draft'), at = store.now().toISOString();
    const waiting = store.list('decision', `status = 'open'`).filter((d) => !d.snoozedUntil || d.snoozedUntil < at).length;
    if (!asked && waiting > ctx.time.waitingForPeople) return later(`Waiting, because ${waiting} other things need you first`);
  }
  const room = jobRoom(ctx, job);
  if (!room.ok) {
    if (usedUp(ctx, job)) { holdTask(ctx, task, 'budget', room.why); return later(room.why, false); }
    return later('Waiting, because the rest of the budget is spoken for');
  }
  const limit = engineRow(store, builder.engine)?.limits.find((l) => l.status === 'reached' && l.resetsAt && Date.parse(l.resetsAt) > ctx.now());
  if (limit) { holdTask(ctx, task, 'limit', `${builder.name} has reached a usage limit. It carries on by itself when the limit ends.`, undefined, limit.resetsAt); return later('Waiting for a usage limit to end', false); }
  const mine = [...ctx.ops.values()].filter((o) => o.kind === 'build');
  if (mine.length >= set.maxRunning || mine.filter((o) => store.get('task', o.subject)?.projectId === task.projectId).length >= set.maxPerProject) return later('Waiting for a free place');
  return null;
}

// ---------------------------------------------------------------- the sweeper

/**
 * Every open task must have a reason to be where it is: a run, work in progress, a timer, another task, a person or a
 * queue. If one has none, that is a fault in Crewline, and it says so instead of leaving the task lying there.
 */
export function reasonFor(ctx: Ctx, task: Task, job: Job): string | null {
  if (job.paused) return 'the job is paused';
  if (task.hold) {
    if (task.hold.kind === 'paused') return 'stopped by a person';
    if (task.hold.kind === 'limit') return task.hold.until ? 'a usage limit' : null;
    return decisionsFor(ctx, task.id, task.hold.kind === 'budget' ? 'budget' : task.hold.kind).some((d) => d.status !== 'expired' && d.createdAt >= task.hold!.since) ? 'a person' : null;
  }
  switch (task.phase) {
    case 'ready': return whyNotQuiet(ctx, task) ? 'waiting its turn' : null;
    case 'building': return busy(ctx, 'build', task.id) || liveFor(ctx, task.id) || whyNotQuiet(ctx, task) ? 'an agent or its turn' : null;
    case 'proving': return busy(ctx, 'prove', task.id) || tooSoon(ctx, opKey('prove', task.id)) ? 'checks' : null;
    case 'reviewing': return busy(ctx, 'review', task.id) || tooSoon(ctx, opKey('review', task.id)) || running(ctx, 'review') >= settings(ctx).maxRunning ? 'a review' : null;
    case 'approving': return decisionsFor(ctx, task.id, 'land').some((d) => d.candidateId === task.candidateId && d.status !== 'expired') ? 'a person' : null;
    case 'landing': return ctx.store.one(`select 1 from landing where taskId = ? and status not in ('landed', 'ejected')`, task.id) ? 'the merge queue' : null;
    default: return null;
  }
}
const whyNotQuiet = (ctx: Ctx, task: Task): boolean => { const t = ctx.store.must('task', task.id); return Boolean(t.hold) || t.phase !== task.phase || whyNot(ctx, t, settings(ctx)) !== null; };

function sweep(ctx: Ctx): void {
  for (const task of ctx.store.list('task', `phase not in ('done', 'dropped')`)) guard(ctx, `sweep:${task.id}`, () => {
    const job = ctx.store.must('job', task.jobId);
    if (job.state !== 'active') return;
    if (reasonFor(ctx, task, job)) { ctx.orphans.delete(task.id); return; }
    // Seen once can be a moment between two steps. Seen for a while is a fault.
    const since = ctx.orphans.get(task.id) ?? ctx.now();
    ctx.orphans.set(task.id, since);
    if (ctx.now() - since < ctx.time.tickMs * 2) return;
    ctx.orphans.delete(task.id);
    ctx.s.log('error', 'A task had no reason to be where it is', { task: task.id, phase: task.phase, hold: task.hold?.kind });
    if (!task.hold) holdTask(ctx, task, 'stuck', 'Crewline lost track of this task. That is a fault in Crewline, not in the work.');
  });
}
