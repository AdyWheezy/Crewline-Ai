import { ZERO } from '@crewline/protocol';
import { attachmentParts } from './attach.ts';
import { hasRead, planPrompt } from './brief.ts';
import { builders, engineProblem, usable } from './building.ts';
import { aboutDaily, allowMore, jobRoom, usedUp } from './budget.ts';
import { RESTARTS, gaveUp, keepsDying, launch, opKey, tooSoon, type Ctx } from './context.ts';
import { OPT, actorOf, answerText } from './decisions.ts';
import { onePlan, toPlan } from './planRules.ts';
import { agentActor, addMessage, moveTask, once, raise, targetOf, type NewDecision, engineRow } from './rows.ts';
import { runAgent } from './runs.ts';
import { count, oneLine } from './text.ts';
import type { Agent, Decision, Job, Plan, Project, PromptPart } from './types.ts';

const REMIND = 'You stopped without handing in a plan. Call submit_plan now with the best plan you have. One task is fine.';
/** Planning is a help, not a gate: after this many failures the job goes on without it. */
const TRIES = 2;

const jobDecisions = (ctx: Ctx, job: Job): Decision[] => ctx.store.list('decision', 'jobId = ? order by id desc', job.id).filter((d) => !d.taskId);
const scope = (job: Job) => ({ projectId: job.projectId, jobId: job.id });
const drop = (ctx: Ctx, job: Job, by: string): void => { ctx.store.commit({ type: 'job.dropped', text: `“${job.title}” was cancelled`, actor: actorOf(ctx, by), ...scope(job) }, (w) => w.set('job', job, { state: 'dropped', doneAt: ctx.store.now().toISOString() })); };

/** Moves a job that has no tasks yet one step on. */
export function stepJob(ctx: Ctx, job: Job): void {
  const last = jobDecisions(ctx, job)[0];
  if (last?.status === 'open' && last.kind !== 'question' && last.kind !== 'plan') { if ((last.kind === 'environment' && solved(ctx, job, last)) || (last.kind === 'budget' && jobRoom(ctx, job, 'plan').ok)) expire(ctx, job, last); return; }
  if (last?.status === 'open' && isBlockingQuestion(ctx, last)) return;
  if (last?.status === 'answered' && last.answer!.option === 'drop') return drop(ctx, job, last.answer!.by);
  if (last?.kind === 'budget' && last.status === 'answered' && once(ctx, `more:${last.id}`)) allowMore(ctx, job.id, actorOf(ctx, last.answer!.by));
  if (job.state === 'plan_ready') return planWaits(ctx, job);
  if (job.paused) return;
  const trouble = gaveUp(ctx, opKey('plan', job.id));
  if (trouble) return askJob(ctx, job, { kind: 'stuck', title: `“${titleOf(job)}” can't start`, detail: `Crewline tried several times. The last problem was: ${trouble}`, options: [OPT.retry, OPT.cancel], suggested: 'retry' });
  const project = ctx.store.must('project', job.projectId);
  if (!someBuilder(ctx, job, project)) return askJob(ctx, job, { kind: 'environment', title: 'There is no builder who can start', detail: `Nobody on the crew can work on “${job.title}” right now. Add a builder under Crew, or check that its engine is installed and signed in. The job starts by itself after that.`, options: [{ ...OPT.retry, label: 'Check again' }, OPT.cancel], suggested: 'retry' });
  const planner = pickPlanner(ctx, job, project), title = titleOf(job);
  if (!planner) return start(ctx, job, onePlan(job.ask, title, 1), null);
  const failed = failures(ctx, job);
  if (failed) return propose(ctx, job, onePlan(job.ask, title, (job.plan?.version ?? 0) + 1), `${failed}, so this is the whole request as one task.`);
  const room = jobRoom(ctx, job, 'plan');
  // Only spoken for by agents that are still working: it goes on when they are done.
  if (!room.ok) { if (usedUp(ctx, job)) askJob(ctx, job, { kind: 'budget', title: 'There is no budget to plan this', detail: room.why, options: [OPT.more, OPT.cancel], payload: aboutDaily(ctx, job.id) }); return; }
  if (!tooSoon(ctx, opKey('plan', job.id))) launch(ctx, 'plan', job.id, (signal) => makePlan(ctx, job.id, planner, signal));
}

const isBlockingQuestion = (ctx: Ctx, d: Decision): boolean => ctx.store.get('run', d.runId ?? '')?.status === 'ended';
function solved(ctx: Ctx, job: Job, d: Decision): boolean {
  if (d.runId) { const agent = ctx.store.get('agent', ctx.store.get('run', d.runId)?.agentId ?? ''), row = agent && engineRow(ctx.store, agent.engine); return Boolean(agent && usable(ctx, agent) && row?.probedAt && row.probedAt > d.createdAt); }
  return Boolean(someBuilder(ctx, job, ctx.store.must('project', job.projectId)));
}
const expire = (ctx: Ctx, job: Job, d: Decision): void => { ctx.store.commit({ type: 'decision.expired', text: 'That is sorted out, so the job carries on', ...scope(job) }, (w) => w.set('decision', d, { status: 'expired' })); ctx.wake(); };
const askJob = (ctx: Ctx, job: Job, d: NewDecision): void => { ctx.store.commit({ type: 'decision.requested', text: d.title, ...scope(job) }, (w) => raise(w, scope(job), d)); };

/** Why it is no use to ask for a plan again. Counts the runs since a person last said something about it. */
function failures(ctx: Ctx, job: Job): string | null {
  const since = jobDecisions(ctx, job).find((d) => d.status === 'answered')?.answer?.at ?? '';
  const runs = ctx.store.list('run', `jobId = ? and json_extract(doc, '$.kind') = 'plan' and status = 'ended' order by id desc`, job.id).filter((r) => (r.startedAt ?? '') > since);
  if (keepsDying(runs)) return `Crewline stopped ${RESTARTS} times in a row while this was being planned`;
  return runs.filter((r) => !['limit', 'interrupted', 'cancelled', 'auth'].includes(r.outcome ?? '')).length >= TRIES ? "The planner couldn't make a plan" : null;
}

export function someBuilder(ctx: Ctx, job: Job, project: Project): Agent | null {
  const chosen = job.builderId && ctx.store.get('agent', job.builderId);
  if (chosen && !chosen.archivedAt) return chosen;
  const all = builders(ctx);
  return all.find((a) => a.id === project.builderId) ?? all[0] ?? null;
}
function pickPlanner(ctx: Ctx, job: Job, project: Project): Agent | null {
  if (job.planMode === 'never') return null;
  const all = ctx.store.list('agent', '1 order by id').filter((a) => a.role === 'planner' && usable(ctx, a));
  // Somebody who asked to see every plan gets one, even if a builder has to write it.
  return all.find((a) => a.id === project.plannerId) ?? all[0] ?? (job.planMode === 'always' ? someBuilder(ctx, job, project) : null);
}
const titleOf = (job: Job): string => job.title || oneLine(job.ask.split('\n')[0]!, 80);

async function makePlan(ctx: Ctx, jobId: string, planner: Agent, signal: AbortSignal): Promise<void> {
  const { store, s: { git } } = ctx, job = store.must('job', jobId), project = store.must('project', job.projectId);
  // The next look finds another planner, or goes on without one.
  if (await engineProblem(ctx, planner)) { ctx.notBefore.set(opKey('plan', jobId), ctx.now() + ctx.time.backoffMs); return; }
  const sha = await git.sync(project, targetOf(project, job)), folder = await git.checkout(project, sha, `plan-${job.id}`);
  try {
    const said = jobDecisions(ctx, job).filter((d) => d.status === 'answered' && ['question', 'plan'].includes(d.kind)).reverse().map((d) => ({ question: d.kind === 'plan' ? 'About the plan' : d.title, answer: d.kind === 'plan' ? d.answer!.text ?? '' : answerText(d) })).filter((s) => s.answer);
    const inTalk = () => store.list('message', `jobId = ? order by id`, job.id).filter((m) => m.from.kind === 'person' && m.delivery !== null && m.text !== job.ask);
    // Files take a moment to read, and a person may say something meanwhile.
    let messages = inTalk(), attached: PromptPart[];
    for (;;) { attached = await attachmentParts(ctx, [...job.attachments, ...messages.flatMap((m) => m.attachments)]); const now = inTalk(); if (now.length === messages.length) break; messages = now; }
    const before = store.must('job', jobId), spoken = messages.filter((m) => !said.some((s) => s.answer.includes(m.text))).map((m) => ({ question: 'In the talk', answer: m.text }));
    if (signal.aborted || before.state !== 'planning' || before.paused) return;
    const r = await runAgent(ctx, { kind: 'plan', job, agent: planner, cwd: folder.path, access: 'read-only', remind: REMIND, also: (w) => hasRead(ctx, w, job, null),
      prompt: [{ type: 'text', text: planPrompt(job, project, [...said, ...spoken]) }, ...attached] }, signal);
    const now = store.must('job', jobId);
    if (now.state !== 'planning') return;
    if (r.live.plan) return handIn(ctx, now, r.live.plan, planner);
    if (r.outcome === 'auth') askJob(ctx, now, { kind: 'environment', runId: r.run.id, title: `${planner.name} can't plan right now`, detail: r.error ?? 'Its engine is signed out.', options: [{ ...OPT.retry, label: 'Check again' }, OPT.cancel], suggested: 'retry' });
    else if (r.outcome === 'limit') ctx.notBefore.set(opKey('plan', jobId), r.retryAt ? Date.parse(r.retryAt) : ctx.now() + ctx.time.limitMs);
    else if (r.outcome === 'budget') askJob(ctx, now, { kind: 'budget', title: 'The budget ran out while planning', detail: r.error ?? '', options: [OPT.more, OPT.cancel], payload: aboutDaily(ctx, now.id) });
    else if (r.outcome !== 'interrupted') ctx.notBefore.set(opKey('plan', jobId), ctx.now() + ctx.time.backoffMs);
  } finally { await folder.dispose().catch(() => {}); }
}

function handIn(ctx: Ctx, job: Job, input: NonNullable<import('./context.ts').LiveRun['plan']>, planner: Agent): void {
  const project = ctx.store.must('project', job.projectId), plan = toPlan(input, project, (job.plan?.version ?? 0) + 1);
  // The name a person gave stays. The one cut from the request gives way to a better one.
  const named = job.title && !job.ask.replace(/\s+/g, ' ').startsWith(job.title.replace(/…$/, '').trim()) ? {} : { title: input.title };
  const small = plan.tasks.length === 1 && plan.tasks[0]!.contract.risk !== 'high' && job.planMode === 'auto';
  const row = ctx.store.commit({ type: 'plan.proposed', text: `${planner.name} planned ${count(plan.tasks.length, 'task')}`, actor: agentActor(planner), ...scope(job) }, (w) => {
    addMessage(w, job.id, null, { kind: 'agent', id: planner.id, name: planner.name }, `${plan.goal}\n\n${plan.tasks.length === 1 ? 'I would do this as one task.' : plan.tasks.map((t, i) => `${i + 1}. ${t.title}`).join('\n')}`);
    return w.set('job', job, { ...named, plan });
  });
  if (small) start(ctx, row, plan, null); else propose(ctx, row, plan, null);
}

function propose(ctx: Ctx, job: Job, plan: Plan, note: string | null): void {
  ctx.store.commit({ type: 'plan.ready', text: 'The plan is ready to look at', ...scope(job) }, (w) => { w.set('job', job, { plan, state: 'plan_ready' }); raise(w, scope(job), planDecision(job, plan, note)); });
}
const planDecision = (job: Job, plan: Plan, note: string | null): NewDecision => ({
  kind: 'plan', title: `Start “${job.title}”?`, options: [OPT.start, OPT.changes, OPT.cancel], suggested: 'start', allowText: true, payload: { planVersion: plan.version },
  detail: [note, plan.goal, plan.tasks.map((t, i) => `${i + 1}. ${t.title}${t.contract.risk === 'high' ? ' (high risk)' : ''}`).join('\n'), plan.notDoing.length ? `Not part of this:\n${plan.notDoing.map((n) => `- ${n}`).join('\n')}` : ''].filter(Boolean).join('\n\n'),
});

function planWaits(ctx: Ctx, job: Job): void {
  const plan = job.plan!, d = jobDecisions(ctx, job).find((x) => x.kind === 'plan');
  // Edited since it was shown: an answer to the old one says nothing about the new one.
  if (!d || d.payload?.planVersion !== plan.version || d.status === 'expired') {
    ctx.store.commit({ type: 'decision.requested', text: 'The plan changed, so it needs another look', ...scope(job) }, (w) => { if (d?.status === 'open') w.set('decision', d, { status: 'expired' }); raise(w, scope(job), planDecision(job, plan, null)); });
    return;
  }
  if (d.status !== 'answered') return;
  const { option, by } = d.answer!;
  if (option === 'drop') return drop(ctx, job, by);
  if (option === 'start') return start(ctx, job, plan, by);
  ctx.store.commit({ type: 'plan.sent_back', text: 'The plan goes back to the planner', actor: actorOf(ctx, by), ...scope(job) }, (w) => w.set('job', job, { state: 'planning', planMode: job.planMode === 'never' ? 'auto' : job.planMode }));
  ctx.wake();
}

/** Turns the plan into tasks. All of them, or none. */
export function start(ctx: Ctx, job: Job, plan: Plan, by: string | null): void {
  const project = ctx.store.must('project', job.projectId), builder = someBuilder(ctx, job, project);
  if (!builder) return askJob(ctx, job, { kind: 'environment', title: 'There is no builder who can start', detail: 'Add a builder under Crew, or check its engine. The job starts by itself after that.', options: [{ ...OPT.retry, label: 'Check again' }, OPT.cancel], suggested: 'retry' });
  const made: string[] = [];
  ctx.store.tx(() => {
    ctx.store.commit({ type: 'plan.approved', text: `Work on “${job.title}” starts`, ...(by ? { actor: actorOf(ctx, by) } : {}), ...scope(job) }, (w) => {
    const ids = new Map<string, string>();
    // In an order where everything a task waits for already has an id.
    const left = [...plan.tasks];
    while (left.length) {
      const t = left.splice(Math.max(0, left.findIndex((x) => x.dependsOn.every((d) => ids.has(d)))), 1)[0]!;
      const row = w.add('task', { projectId: job.projectId, jobId: job.id, num: plan.tasks.indexOf(t) + 1, title: t.title, contract: t.contract, contractVersion: 1, phase: 'draft', hold: null, counters: { ...ZERO },
        dependsOn: t.dependsOn.flatMap((d) => ids.get(d) ?? []), builderId: builder.id, reviewerId: null, attemptId: null, candidateId: null, branch: null, checklist: [], activity: null, activityAt: null, feedback: [], doneAt: null, landedSha: null });
      ids.set(t.key, row.id);
      made.push(row.id);
    }
    w.set('job', job, { state: 'active', plan: { ...plan, approvedBy: by } });
    });
    for (const id of made) moveTask(ctx, id, { type: 'approved' }, { type: 'task.approved', text: 'Ready to start' });
  });
  ctx.wake();
}
