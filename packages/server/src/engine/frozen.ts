import { ZERO, newId } from '@crewline/protocol';
import { failedText } from './checking.ts';
import { launch, opKey, tooSoon, type Ctx } from './context.ts';
import { OPT, actorOf } from './decisions.ts';
import { moveTask, once, personActor, raise, talk, wasDone, CREWLINE } from './rows.ts';
import { list, oneLine } from './text.ts';
import type { CheckResult, Decision, Job, Landing, Member, Project } from './types.ts';
import { Refused } from '../ports.ts';

/** The default branch itself is broken, so nothing merged on top of it can be shown to work. */
export function freeze(ctx: Ctx, project: Project, branch: string, failed: CheckResult[]): void {
  const now = ctx.store.must('project', project.id);
  if (now.frozenReason) return;
  const reason = `${list(failed.map((f) => f.name))} fails on ${branch}, so nothing is merged until that is sorted out.`;
  ctx.store.commit({ type: 'project.frozen', text: reason, projectId: project.id }, (w) => { w.set('project', now, { frozenReason: reason }); raise(w, { projectId: project.id }, ask(ctx, now, branch, reason, failed.map(failedText).join('\n\n'))); });
}
const lastLanding = (ctx: Ctx, projectId: string): Landing | undefined => ctx.store.list('landing', `projectId = ? and status = 'landed' order by id desc`, projectId).find((l) => !l.revertedBy && l.combinedSha);
const ask = (ctx: Ctx, project: Project, branch: string, reason: string, detail: string) => ({
  kind: 'frozen' as const, title: `${branch} is broken in ${project.name}`, detail: `${reason}\n\n${detail}`.trim(),
  options: [OPT.fixJob, ...(lastLanding(ctx, project.id) ? [OPT.revert] : []), OPT.unfreeze], suggested: 'fix',
});

const frozenDecision = (ctx: Ctx, projectId: string): Decision | undefined => ctx.store.list('decision', `json_extract(doc, '$.projectId') = ? and json_extract(doc, '$.kind') = 'frozen' order by id desc limit 1`, projectId)[0];

/** Acts on what a person chose about a broken branch, and makes sure they were asked. */
export function stepFrozen(ctx: Ctx, project: Project): void {
  const d = frozenDecision(ctx, project.id);
  if (!project.frozenReason) { if (d?.status === 'open') ctx.store.commit({ type: 'decision.expired', text: 'The project is merging again', projectId: project.id }, (w) => w.set('decision', d, { status: 'expired' })); return; }
  if (!d || d.status === 'expired') { ctx.store.commit({ type: 'decision.requested', text: project.frozenReason, projectId: project.id }, (w) => raise(w, { projectId: project.id }, ask(ctx, project, project.defaultBranch, project.frozenReason!, ''))); return; }
  const key = `frozen:${d.id}`;
  if (d.status !== 'answered' || wasDone(ctx, key) || tooSoon(ctx, opKey('mend', project.id))) return;
  const member = ctx.store.get('member', d.answer!.by), by = { id: d.answer!.by, name: member?.name ?? 'Someone' };
  if (d.answer!.option === 'unfreeze') { once(ctx, key); unfreeze(ctx, project.id, 'Merging starts again', by.id); return; }
  const last = lastLanding(ctx, project.id);
  if (d.answer!.option === 'revert' && last) { launch(ctx, 'mend', project.id, async () => { await undo(ctx, last.id, by, (job) => { once(ctx, key); once(ctx, `mends:${job.id}`); }); }); return; }
  ctx.store.tx(() => {
    once(ctx, key);
    ctx.store.commit({ type: 'job.created', text: 'A fix for the broken branch starts', actor: actorOf(ctx, by.id), projectId: project.id }, (w) => {
      const job = newJob(ctx, w, project, by.id, `Get ${project.defaultBranch} working again`, [`${d.detail}`, d.answer!.text ?? ''].filter(Boolean).join('\n\n'));
      once(ctx, `mends:${job.id}`);
    });
  });
  ctx.wake();
}
function unfreeze(ctx: Ctx, projectId: string, text: string, by?: string): void {
  const project = ctx.store.must('project', projectId);
  if (project.frozenReason) ctx.store.commit({ type: 'project.unfrozen', text, projectId, ...(by ? { actor: actorOf(ctx, by) } : {}) }, (w) => w.set('project', project, { frozenReason: null }));
}
/** Only what a person started to mend the branch gets through while it is broken. */
export const mayLandWhileFrozen = (ctx: Ctx, l: Landing): boolean => wasDone(ctx, `mends:${ctx.store.must('task', l.taskId).jobId}`);
export function unfreezeAfterFix(ctx: Ctx, l: Landing): void { if (mayLandWhileFrozen(ctx, l)) unfreeze(ctx, l.projectId, 'The branch works again, so merging carries on'); }

type W = Parameters<Parameters<Ctx['store']['commit']>[1]>[0];
function newJob(ctx: Ctx, w: W, project: Project, ownerId: string, title: string, askText: string, patch: Partial<Job> = {}): Job {
  const fresh = ctx.store.must('project', project.id), num = fresh.jobCount + 1;
  w.set('project', fresh, { jobCount: num });
  return w.add('job', { projectId: project.id, num, title, ask: askText, state: 'planning', ownerId, paused: false, planMode: 'auto', builderId: null, baseBranch: project.defaultBranch, summary: null, plan: null, attachments: [],
    usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: null, costBasis: null }, budgetUsd: null, budgetTokens: null, doneAt: null, ...patch });
}

/** Takes a merge back out with a new commit that reverses it. It is checked like any other work, and merges when it passes. */
export async function undo(ctx: Ctx, landingId: string, by: Pick<Member, 'id' | 'name'>, also?: (job: Job) => void): Promise<Job> {
  const { store, s: { git } } = ctx, l = store.must('landing', landingId), project = store.must('project', l.projectId), was = store.must('task', l.taskId), title = `Undo “${oneLine(was.title, 100)}”`;
  if (l.status !== 'landed' || !l.combinedSha) throw new Refused(409, 'Only something that was merged can be undone.');
  if (l.revertedBy) throw new Refused(409, 'That was undone already.');
  const builder = store.get('agent', was.builderId) ?? store.list('agent').find((a) => a.role === 'builder');
  const made = await git.revertCommit(project, l.combinedSha, `${title}\n\nThis reverses ${l.combinedSha}.`), files = made.ok ? (await git.diff(project, made.base, made.sha)).files : [];
  return store.tx(() => {
    if (store.must('landing', l.id).revertedBy) throw new Refused(409, 'That was undone already.');
    let taskId: string | null = null, attemptId = '', candidateId = '';
    const job = store.commit({ type: 'job.created', text: `${by.name} asked to undo “${was.title}”`, actor: personActor(by), projectId: project.id, jobId: was.jobId, taskId: was.id }, (w) => {
      const goal = `Take “${was.title}” back out of ${l.target}, and keep everything that was merged after it.`;
      const row = newJob(ctx, w, project, by.id, title, made.ok ? goal : `${goal}\n\nIt can't be reversed automatically, because later work changed the same places: ${made.conflict.join(', ')}. The merge to reverse is ${l.combinedSha}.`, made.ok ? { state: 'active', baseBranch: l.target } : { baseBranch: l.target, planMode: 'never' });
      w.set('landing', store.must('landing', l.id), { revertedBy: row.id });
      if (!made.ok || !builder) return row;
      const acceptance = [{ id: 'A1', text: goal, proof: 'person' as const }], contract = { goal, acceptance, outOfScope: [], expectedPaths: [], provides: [], consumes: [], risk: 'normal' as const };
      attemptId = newId('attempt', ctx.now()); candidateId = newId('candidate', ctx.now());
      const task = w.add('task', { projectId: project.id, jobId: row.id, num: 1, title, contract, contractVersion: 1, phase: 'draft', hold: null, counters: { ...ZERO }, dependsOn: [], builderId: builder.id, reviewerId: null, attemptId, candidateId: null,
        branch: `crewline/${project.key}-${row.num}-1`.toLowerCase(), checklist: [], activity: null, activityAt: null, feedback: [], doneAt: null, landedSha: null });
      taskId = task.id;
      w.add('attempt', { id: attemptId, taskId, n: 1, branch: task.branch!, worktree: '', builderId: builder.id, engine: builder.engine, baseSha: made.sha, status: 'submitted', epoch: 1, session: null, handoff: null, snapshots: 0 });
      w.add('candidate', { id: candidateId, taskId, jobId: row.id, attemptId, n: 1, baseSha: made.base, headSha: made.sha, treeSha: made.treeSha, contractVersion: 1, summary: `Reverses “${was.title}”. Everything merged after it stays.`,
        files: files.map((f) => ({ path: f.path, change: f.change, added: f.added, removed: f.removed })), added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0), commits: 1, flags: [], claims: [], startHere: [], voided: false });
      return row;
    });
    if (taskId) {
      once(ctx, `undo:${taskId}`);
      // No agent is needed for this, so it goes through the first steps at once and starts at the checks.
      for (const e of [{ type: 'approved' }, { type: 'slot.granted' }, { type: 'candidate.submitted', candidateId }] as const) moveTask(ctx, taskId, e, { type: `task.${e.type}`, text: 'The merge is being reversed' });
    }
    talk(ctx, { id: was.jobId, projectId: project.id }, was.id, CREWLINE, `${by.name} asked to undo this. It is being taken back out in a job of its own.`);
    also?.(job);
    ctx.wake();
    return job;
  });
}
