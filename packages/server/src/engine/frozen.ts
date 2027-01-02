import { ZERO, newId } from '@crewline/protocol';
import { failedText } from './checking.ts';
import { gaveUp, launch, opKey, tooSoon, type Ctx } from './context.ts';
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
  ctx.store.commit({ type: 'project.frozen', text: reason, projectId: project.id }, (w) => { w.set('project', now, { frozenReason: reason }); raise(w, { projectId: project.id }, ask(ctx, now, branch, `${reason}\n\n${failed.map(failedText).join('\n\n')}`)); });
}
/** Undoing it was asked for, that job wasn't stopped before it got there, and it hasn't been undone itself. */
function undone(ctx: Ctx, l: Landing): boolean {
  if (l.revertedBy === null || ctx.store.get('job', l.revertedBy)?.state === 'dropped') return false;
  const back = ctx.store.list('landing', `projectId = ? and status = 'landed'`, l.projectId).find((x) => ctx.store.get('task', x.taskId)?.jobId === l.revertedBy);
  return !back || !undone(ctx, back);
}
const lastLanding = (ctx: Ctx, projectId: string, branch: string): Landing | undefined => ctx.store.list('landing', `projectId = ? and status = 'landed' order by id desc limit 50`, projectId).filter((l) => l.target === branch && !undone(ctx, l) && l.combinedSha).sort((a, b) => ((a.landedAt ?? '') < (b.landedAt ?? '') ? 1 : -1))[0];
const ask = (ctx: Ctx, project: Project, branch: string, detail: string) => ({
  kind: 'frozen' as const, title: `${branch} is broken in ${project.name}`, detail, payload: { branch },
  options: [OPT.fixJob, ...(lastLanding(ctx, project.id, branch) ? [OPT.revert] : []), OPT.unfreeze], suggested: 'fix',
});

const frozenDecision = (ctx: Ctx, projectId: string): Decision | undefined => ctx.store.list('decision', `json_extract(doc, '$.projectId') = ? and json_extract(doc, '$.kind') = 'frozen' order by id desc limit 1`, projectId)[0];

/** Acts on what a person chose about a broken branch, and makes sure they were asked. */
export function stepFrozen(ctx: Ctx, project: Project): void {
  const d = frozenDecision(ctx, project.id);
  if (!project.frozenReason) { if (d?.status === 'open') ctx.store.commit({ type: 'decision.expired', text: 'The project is merging again', projectId: project.id }, (w) => w.set('decision', d, { status: 'expired' })); return; }
  const branch = d?.payload?.branch ?? project.defaultBranch, again = (why: string): void => { ctx.store.commit({ type: 'decision.requested', text: `${branch} is still broken`, projectId: project.id }, (w) => raise(w, { projectId: project.id }, ask(ctx, project, branch, [why, project.frozenReason].filter(Boolean).join('\n\n')))); };
  if (!d || d.status === 'expired') return again('');
  if (d.status !== 'answered') return;
  const key = `frozen:${d.id}`;
  if (wasDone(ctx, key)) {
    // What was meant to mend it has ended, and it still isn't mended. Nobody may be left waiting for nothing.
    const mending = ctx.store.one<{ result: string | null }>('select result from effect where key = ?', key)?.result, job = mending && ctx.store.get('job', JSON.parse(mending) as string);
    if (!job || job.state === 'done' || job.state === 'dropped') again(job ? `“${job.title}” ended without getting it to work.` : '');
    return;
  }
  const trouble = gaveUp(ctx, opKey('mend', project.id));
  if (trouble) { once(ctx, key); return again(`That didn't work: ${trouble}`); }
  if (tooSoon(ctx, opKey('mend', project.id))) return;
  /** Its work may be merged while everything else waits. */
  const mends = (job: Job): void => { once(ctx, key); ctx.store.finishEffect(key, job.id); once(ctx, `mends:${job.id}`); };
  const member = ctx.store.get('member', d.answer!.by), by = { id: d.answer!.by, name: member?.name ?? 'Someone' };
  if (d.answer!.option === 'unfreeze') { once(ctx, key); unfreeze(ctx, project.id, 'Merging starts again', by.id); return; }
  const last = lastLanding(ctx, project.id, branch);
  if (d.answer!.option === 'revert' && last) { launch(ctx, 'mend', project.id, async () => { await undo(ctx, last.id, by, mends); }); return; }
  ctx.store.tx(() => {
    mends(ctx.store.commit({ type: 'job.created', text: 'A fix for the broken branch starts', actor: actorOf(ctx, by.id), projectId: project.id }, (w) =>
      newJob(ctx, w, project, by.id, `Get ${branch} working again`, [`${d.detail}`, d.answer!.text ?? ''].filter(Boolean).join('\n\n'), { baseBranch: branch })));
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
  if (undone(ctx, l)) throw new Refused(409, 'That was undone already.');
  const builder = store.get('agent', was.builderId) ?? store.list('agent').find((a) => a.role === 'builder');
  const { baseSha, headSha } = store.must('candidate', l.candidateId), made = await git.revertCommit(project, l.combinedSha, `${title}\n\nThis reverses ${l.combinedSha}.`, l.target, { base: baseSha, head: headSha }), files = made.ok ? (await git.diff(project, made.base, made.sha)).files : [];
  return store.tx(() => {
    if (undone(ctx, store.must('landing', l.id))) throw new Refused(409, 'That was undone already.');
    let taskId: string | null = null, attemptId = '', candidateId = '';
    const job = store.commit({ type: 'job.created', text: `${by.name} asked to undo “${was.title}”`, actor: personActor(by), projectId: project.id, jobId: was.jobId, taskId: was.id }, (w) => {
      const goal = `Take “${was.title}” back out of ${l.target}, and keep everything that was merged after it.`;
      const row = newJob(ctx, w, project, by.id, title, made.ok ? goal : `${goal}\n\nIt can't be reversed automatically, because later work changed the same places: ${made.conflict.join(', ')}. ${l.combinedSha === headSha ? `To see what to reverse, run: git diff ${baseSha} ${headSha}` : l.prUrl ? `It came in with the pull request ${l.prUrl}, up to commit ${l.combinedSha}.` : `The merge to reverse is ${l.combinedSha}.`}`, made.ok && builder ? { state: 'active', baseBranch: l.target } : { baseBranch: l.target, planMode: 'never' });
      w.set('landing', store.must('landing', l.id), { revertedBy: row.id });
      if (!made.ok || !builder) return row;
      const acceptance = [{ id: 'A1', text: goal, proof: 'person' as const }], contract = { goal, acceptance, outOfScope: [], expectedPaths: [], provides: [], consumes: [], risk: 'normal' as const };
      attemptId = newId('attempt', ctx.now()); candidateId = newId('candidate', ctx.now());
      const task = w.add('task', { projectId: project.id, jobId: row.id, num: 1, title, contract, contractVersion: 1, phase: 'draft', hold: null, counters: { ...ZERO }, dependsOn: [], builderId: builder.id, reviewerId: null, attemptId, candidateId: null,
        branch: `crewline/${project.key}-${row.num}-1`.toLowerCase(), checklist: [], activity: null, activityAt: null, feedback: [], doneAt: null, landedSha: null });
      taskId = task.id;
      w.add('attempt', { id: attemptId, taskId, n: 1, branch: task.branch!, worktree: '', builderId: builder.id, engine: builder.engine, baseSha: made.base, status: 'submitted', epoch: 1, session: null, handoff: null, snapshots: 0 });
      w.add('candidate', { id: candidateId, taskId, jobId: row.id, attemptId, n: 1, baseSha: made.base, headSha: made.sha, treeSha: made.treeSha, contractVersion: 1, summary: `Reverses “${was.title}”. Everything merged after it stays.`,
        files: files.map((f) => ({ path: f.path, change: f.change, added: f.added, removed: f.removed })), added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0), commits: 1, flags: [], claims: [], startHere: [], voided: false });
      return row;
    });
    if (taskId) {
      // A yes to exactly this reversal. If an agent has to change it, somebody looks at it first.
      once(ctx, `undo:${candidateId}`);
      // No agent is needed for this, so it goes through the first steps at once and starts at the checks.
      for (const e of [{ type: 'approved' }, { type: 'slot.granted' }, { type: 'candidate.submitted', candidateId }] as const) moveTask(ctx, taskId, e, { type: `task.${e.type}`, text: 'The merge is being reversed' });
    }
    talk(ctx, { id: was.jobId, projectId: project.id }, was.id, CREWLINE, `${by.name} asked to undo this. It is being taken back out in a job of its own.`);
    // While the branch is broken, taking something back out is a way to mend it.
    if (store.must('project', project.id).frozenReason) once(ctx, `mends:${job.id}`);
    also?.(job);
    ctx.wake();
    return job;
  });
}
