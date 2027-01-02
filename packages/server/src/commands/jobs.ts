import { NO_USAGE, type Attachment, type Job, type Plan, type Task } from '@crewline/protocol';
import type { CommandParsed } from '@crewline/protocol/commands';
import type { Ctx } from '../engine/context.ts';
import { isClosed, moveTask, once } from '../engine/rows.ts';
import { oneLine } from '../engine/text.ts';
import { Refused, type Caller, type Handlers, type Services } from '../ports.ts';
import { actor } from './shared.ts';

/** The one place that knows how a task moves only needs the store for the moves a person makes. */
const rows = (s: Services): Ctx => ({ store: s.store, s }) as Ctx;
const job = (s: Services, id: string): Job => {
  const j = s.store.must('job', id);
  if (j.state === 'done' || j.state === 'dropped') throw new Refused(409, j.state === 'done' ? 'This job is already done.' : 'This job was stopped.');
  return j;
};
const openTask = (s: Services, id: string): Task => {
  const t = s.store.must('task', id);
  if (isClosed(t)) throw new Refused(409, t.phase === 'done' ? 'This task is already merged.' : 'This task was already left out.');
  // One that is held isn't being merged: nobody could find out how it went, and a person may stop waiting for that.
  if (!t.hold && s.store.one(`select 1 from landing where taskId = ? and status = 'pushing'`, id)) throw new Refused(409, 'This is being merged right now. Look again in a moment.');
  return t;
};
const changeJob = (s: Services, by: Caller, was: Job, type: string, text: string, patch: Partial<Job>): Job =>
  s.store.commit({ type, text, actor: actor(by), projectId: was.projectId, jobId: was.id }, (w) => w.set('job', was, patch));
async function attach(s: Services, files: CommandParsed<'job.say'>['attachments']): Promise<Attachment[]> {
  const out: Attachment[] = [];
  for (const f of files) out.push(await s.files.save(f.name, f.mime, Buffer.from(f.data, 'base64')));
  return out;
}
function builder(s: Services, id: string): string {
  const a = s.store.must('agent', id);
  if (a.role !== 'builder') throw new Refused(422, `${a.name} is a ${a.role}, not a builder.`);
  if (a.archivedAt) throw new Refused(422, `${a.name} isn't on the crew any more.`);
  return id;
}
const pause = (s: Services, by: Caller, t: Task): Task => moveTask(rows(s), t.id, { type: 'held', hold: 'paused', reason: `${by.member.name} stopped it` }, { type: 'task.stopped', text: `Stopped “${t.title}”`, actor: actor(by) });
const release = (s: Services, by: Caller, t: Task, text: string, patch: Partial<Task> = {}): Task => moveTask(rows(s), t.id, { type: 'released', to: 'same', byPerson: true }, { type: 'task.released', text, actor: actor(by), patch });
const drop = (s: Services, by: Caller, t: Task): Task => moveTask(rows(s), t.id, { type: 'dropped' }, { type: 'task.dropped', text: `“${t.title}” was left out`, actor: actor(by) });

export const jobs: Handlers = {
  async 'job.create'(s, { projectId, ask, planMode, builderId, baseBranch, attachments }, by) {
    const usable = () => { const p = s.store.must('project', projectId); if (p.archivedAt) throw new Refused(409, `${p.name} is put away. Bring it back first.`); return p; };
    usable();
    if (builderId) builder(s, builderId);
    const files = await attach(s, attachments);
    const made = s.store.tx(() => {
      const project = usable(), num = project.jobCount + 1, title = oneLine(ask.split('\n').find((l) => l.trim()) ?? ask, 80);
      return s.store.commit({ type: 'job.created', text: `Asked for “${title}”`, actor: actor(by), projectId }, (w) => {
        w.set('project', project, { jobCount: num });
        return w.add('job', { projectId, num, title, ask, state: 'planning', ownerId: by.member.id, paused: false, planMode, builderId: builderId ?? null, baseBranch: baseBranch ?? project.defaultBranch,
          summary: null, plan: null, attachments: files, usage: NO_USAGE, budgetUsd: null, budgetTokens: null, doneAt: null });
      });
    });
    s.supervisor.wake();
    return made;
  },

  async 'job.say'(s, { jobId, taskId, text, intent, attachments }, by) {
    const j = s.store.must('job', jobId);
    if (taskId && s.store.must('task', taskId).jobId !== jobId) throw new Refused(422, "That task isn't part of this job.");
    const files = await attach(s, attachments);
    const message = s.store.commit({ type: 'job.message', text: `${by.member.name} wrote in the job`, actor: actor(by), projectId: j.projectId, jobId, taskId: taskId ?? null },
      (w) => w.add('message', { jobId, taskId: taskId ?? null, from: { kind: 'person', id: by.member.id, name: by.member.name }, text, attachments: files, ...(intent ? { intent } : {}), delivery: 'queued' }));
    await s.supervisor.say(jobId, taskId ?? null, message.id);
    return null;
  },

  'job.rename': (s, { id, title }, by) => changeJob(s, by, s.store.must('job', id), 'job.renamed', `Renamed it to “${title}”`, { title }),

  'job.editPlan'(s, { id, planVersion, goal, tasks }, by) {
    const was = job(s, id), plan = was.plan;
    if (!plan || was.state !== 'plan_ready') throw new Refused(409, "There's no plan waiting to be changed.");
    if (plan.version !== planVersion) throw new Refused(409, 'The plan changed while you were looking at it. Look again.');
    const version = plan.version + 1;
    const next: Plan = { ...plan, version, goal: goal ?? plan.goal, ...(tasks ? { tasks: replan(plan, tasks, s.store.must('project', was.projectId).checks.map((c) => c.id)) } : {}) };
    return s.store.commit({ type: 'job.plan_changed', text: 'Changed the plan', actor: actor(by), projectId: was.projectId, jobId: id }, (w) => {
      // The open question has to be about the plan as it is now, or nobody could say yes to it.
      for (const d of s.store.list('decision', `jobId = ? and status = 'open' and json_extract(doc, '$.kind') = 'plan'`, id)) w.set('decision', d, { payload: { ...d.payload, planVersion: version } });
      return w.set('job', was, { plan: next });
    });
  },

  /** Carrying on with a paused job leaves alone what somebody stopped by itself. In a job that isn't paused, those are all there is to carry on with. */
  'job.pause'(s, { id, paused }, by) {
    const was = job(s, id), stopped = paused || was.paused ? [] : s.store.list('task', 'jobId = ?', id).filter((t) => t.hold?.kind === 'paused');
    if (was.paused === paused && !stopped.length) return was;
    const now = s.store.tx(() => {
      for (const t of stopped) release(s, by, t, `“${t.title}” carries on`);
      return was.paused === paused ? was : changeJob(s, by, was, paused ? 'job.paused' : 'job.resumed', paused ? 'Paused the job' : 'The job carries on', { paused });
    });
    s.supervisor.wake();
    return now;
  },

  'job.drop'(s, { id }, by) {
    const was = job(s, id);
    const now = s.store.tx(() => {
      for (const t of s.store.list('task', 'jobId = ?', id)) if (!isClosed(t)) drop(s, by, openTask(s, t.id));
      return s.store.commit({ type: 'job.dropped', text: 'Stopped the job', actor: actor(by), projectId: was.projectId, jobId: id }, (w) => {
        for (const d of s.store.list('decision', `jobId = ? and status = 'open'`, id)) w.set('decision', d, { status: 'expired' });
        return w.set('job', was, { state: 'dropped', doneAt: s.store.now().toISOString() });
      });
    });
    s.supervisor.wake();
    return now;
  },

  'job.budget'(s, { id, usd, tokens }, by) {
    const now = changeJob(s, by, job(s, id), 'job.budget', usd === null && tokens === null ? 'Took the limit off' : 'Set how much it may use', { budgetUsd: usd, budgetTokens: tokens });
    s.supervisor.wake();
    return now;
  },

  async 'task.stop'(s, { id }, by) {
    const t = openTask(s, id);
    if (t.hold?.kind === 'paused') return t;
    if (t.hold) throw new Refused(409, "It isn't working right now. It's waiting for an answer.");
    // Said first and stopped after, so that the agent's end finds the decision already made.
    pause(s, by, t);
    await Promise.all(s.store.list('run', `taskId = ? and status != 'ended'`, id).map((r) => s.supervisor.stopRun(r.id, by.member)));
    s.supervisor.wake();
    return s.store.must('task', id);
  },

  'task.resume'(s, { id }, by) {
    const t = openTask(s, id);
    if (t.hold?.kind !== 'paused') return t;
    const now = release(s, by, t, `“${t.title}” carries on`);
    s.supervisor.wake();
    return now;
  },

  'task.reassign'(s, { id, builderId }, by) {
    const t = openTask(s, id), name = s.store.must('agent', builder(s, builderId)).name;
    if (t.builderId === builderId) throw new Refused(409, `${name} already has it.`);
    if (t.phase === 'landing' && !t.hold) throw new Refused(409, 'It is already on its way to being merged.');
    const change = { builderId, ...(t.reviewerId === builderId ? { reviewerId: null } : {}) }, text = `Gave “${t.title}” to ${name}`;
    // A task that waits because its agent can't go on carries on with the new one. A question still needs its answer.
    const freed = t.hold && ['stuck', 'environment', 'limit', 'paused'].includes(t.hold.kind);
    const now = s.store.tx(() => {
      // Whoever a person chose stays on it, also when an attempt fails.
      once(rows(s), `chosen:${id}`);
      return freed ? release(s, by, t, text, change)
        : s.store.commit({ type: 'task.reassigned', text, actor: actor(by), projectId: t.projectId, jobId: t.jobId, taskId: id }, (w) => w.set('task', t, change));
    });
    // The supervisor stops whoever had it, and the new one carries on in the same folder.
    s.supervisor.wake();
    return now;
  },

  'task.drop'(s, { id }, by) {
    const now = drop(s, by, openTask(s, id));
    s.supervisor.wake();
    return now;
  },

  async 'landing.revert'(s, { landingId }, by) {
    if (!s.supervisor.revert) throw new Refused(409, "This can't be undone from here.");
    return s.supervisor.revert(landingId, by.member);
  },
};

type Edited = NonNullable<CommandParsed<'job.editPlan'>['tasks']>;
/** Keeps what the person didn't see, such as interfaces, and refuses a plan that could never be finished. */
function replan(plan: Plan, tasks: Edited, checks: string[]): Plan['tasks'] {
  const keys = new Set(tasks.map((t) => t.key));
  if (keys.size !== tasks.length) throw new Refused(422, 'Two tasks have the same key.');
  for (const t of tasks) {
    const lost = t.dependsOn.find((k) => !keys.has(k) || k === t.key);
    if (lost) throw new Refused(422, `“${t.title}” waits for a task that isn't in the plan.`);
    const unknown = t.acceptance.find((c) => c.proof.startsWith('check:') && !checks.includes(c.proof.slice(6)));
    if (unknown) throw new Refused(422, `“${unknown.text}” points to a check this project doesn't have.`);
  }
  const done = new Set<string>();
  for (let more = true; more;) { more = false; for (const t of tasks) if (!done.has(t.key) && t.dependsOn.every((k) => done.has(k))) { done.add(t.key); more = true; } }
  if (done.size !== tasks.length) throw new Refused(422, 'Some tasks wait for each other, so none of them could start.');
  return tasks.map((t) => {
    const had = plan.tasks.find((p) => p.key === t.key)?.contract;
    return { key: t.key, title: t.title, dependsOn: t.dependsOn, contract: {
      outOfScope: [], expectedPaths: [], provides: [], ...had, consumes: (had?.consumes ?? []).filter((c) => keys.has(c.from)),
      goal: t.goal, risk: t.risk, acceptance: t.acceptance.map((c) => ({ ...c, proof: c.proof as Plan['acceptance'][number]['proof'] })) } };
  });
}
