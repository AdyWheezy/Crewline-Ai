import { isBlocking, type Project, type Task } from '@crewline/protocol';
import type { Ctx, LiveRun } from './context.ts';
import { latestReview } from './decisions.ts';
import { flagsFor } from './flags.ts';
import { addMessage, agentActor, moveTask } from './rows.ts';
import { takeNotes } from './runs.ts';
import { count } from './text.ts';
import type { SubmitWork } from './types.ts';

export interface Reply { text: string; isError?: boolean; endTurn?: boolean; images?: { mime: string; data: string }[] }
export const refuse = (text: string): Reply => ({ text, isError: true });

function readFirst(ctx: Ctx, live: LiveRun): Reply { const { text, images } = takeNotes(ctx, live); return { ...refuse(`Read this before you hand in, then call submit again:\n\n${text}`), images }; }

/** An id nobody knows would quietly show nothing later on, when it is too late for the agent to say what it meant. */
function unknownIds(task: Task, project: Project, input: SubmitWork): string | null {
  const checks = project.checks.filter((c) => c.approvedBy), ids = task.contract.acceptance.map((c) => c.id);
  const check = input.claims.find((c) => c.checkId && !checks.some((k) => k.id === c.checkId)), criterion = input.claims.find((c) => !ids.includes(c.criterionId));
  return [check && `There is no check with the id ${check.checkId}. ${checks.length ? `Use one of these, or leave checkId out: ${checks.map((k) => `${k.id} (${k.name})`).join(', ')}.` : 'This project has none, so leave checkId out.'}`,
    criterion && `There is no criterion with the id ${criterion.criterionId}. Use one of these: ${ids.join(', ')}.`].filter(Boolean).join('\n') || null;
}

/** Freezes committed work as a candidate. Every reason to say no is something the agent can fix now. */
export async function submitWork(ctx: Ctx, live: LiveRun, input: SubmitWork): Promise<Reply> {
  const { store, s: { git } } = ctx, { run } = live, taskId = run.taskId!;
  if (live.notes.length) return readFirst(ctx, live);
  const task = store.must('task', taskId), attempt = store.must('attempt', run.attemptId!), project = store.must('project', run.projectId);
  const last = task.candidateId ? store.get('candidate', task.candidateId) : null, review = last ? latestReview(ctx, task) : null;
  const open = (review?.findings ?? []).filter((f) => isBlocking(f) && !f.waivedBy && !f.answer), sentBack = task.feedback.some((f) => f.from === 'review');
  const unknown = unknownIds(task, project, input);
  if (unknown) return refuse(`Not handed in yet. ${unknown}`);
  const missing = sentBack ? open.filter((f) => !input.answers.some((a) => a.findingId === f.id)) : [];
  if (missing.length) return refuse(`Say what you did about every blocking finding, under answers: ${missing.map((f) => `${f.id} (${f.claim})`).join('; ')}`);

  const sub = await git.submit(project, attempt.worktree, attempt.baseSha ?? '');
  if (sub.problems.length) return refuse(`Not handed in yet:\n${sub.problems.map((p) => `- ${p}`).join('\n')}\n\nFix that and call submit again.`);
  if (last && !last.voided && last.treeSha === sub.treeSha && task.feedback.some((f) => f.from === 'check' || f.from === 'landing')) return refuse('This is exactly the work that was sent back, with nothing changed. Fix the problem first. If the problem is somewhere else, use report_blocked and say where.');
  const { flags, flagged } = await flagsFor(ctx, store.must('project', project.id), sub);

  return store.tx((): Reply => {
    // Things may have moved while git was working.
    const now = store.must('task', taskId), a = store.must('attempt', attempt.id);
    if (a.epoch !== run.epoch || now.attemptId !== a.id || now.phase !== 'building' || now.hold || live.stopping) return { ...refuse('This task has moved on without you, so nothing was handed in. Stop here.'), endTurn: true };
    if (live.notes.length) return readFirst(ctx, live);
    const candidate = store.commit({ type: 'candidate.made', text: `${run.agentName} handed in ${count(sub.files.length, 'changed file')}`, actor: agentActor(live.agent), projectId: run.projectId, jobId: run.jobId, taskId }, (w) => {
      if (review && input.answers.length) w.set('review', store.must('review', review.id), { findings: review.findings.map((f) => { const said = input.answers.find((x) => x.findingId === f.id); return said ? { ...f, answer: { kind: said.answer, why: said.why } } : f; }) });
      w.set('attempt', a, { status: 'submitted' });
      addMessage(w, run.jobId, taskId, { kind: 'agent', id: live.agent.id, name: live.agent.name }, input.summary);
      return w.add('candidate', {
        taskId, jobId: run.jobId, attemptId: a.id, n: store.list('candidate', 'taskId = ?', taskId).length + 1, baseSha: sub.baseSha, headSha: sub.headSha, treeSha: sub.treeSha, contractVersion: now.contractVersion,
        summary: input.summary, files: sub.files, added: sub.added, removed: sub.removed, commits: sub.commits, flags, flagged,
        claims: input.claims.map((c) => ({ criterionId: c.criterionId, checkId: c.checkId || null, files: c.files.map((f) => f.replaceAll('\\', '/').replace(/^\.\//, '')), note: c.note })), startHere: input.startHere, voided: false,
      });
    });
    if (input.notes.length) { const key = `notes:${candidate.id}`; store.planEffect(key, 'notes', input.notes); }
    moveTask(ctx, taskId, { type: 'candidate.submitted', candidateId: candidate.id }, {
      type: 'candidate.submitted', text: 'The work is handed in and the checks start', actor: agentActor(live.agent),
      patch: { feedback: now.feedback.filter((f) => !live.told.has(f.text)), activity: 'Waiting for the checks', activityAt: store.now().toISOString() },
    });
    return { text: 'Handed in. Crewline runs the checks now. Stop here: you will be started again if something has to change.', endTurn: true };
  });
}
