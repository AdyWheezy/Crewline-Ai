import { opKey, type Ctx } from './context.ts';
import { OPT } from './decisions.ts';
import { blocked, landed } from './landing.ts';
import { evidenceFor } from './proving.ts';
import { CREWLINE, moveTask, setActivity, talk, where } from './rows.ts';
import type { Landing } from './types.ts';

/** For projects whose host does the merging: push the task's branch, open a pull request with the proof, and wait. */
export async function openPull(ctx: Ctx, l: Landing, signal: AbortSignal): Promise<void> {
  const { store, s: { git, pulls } } = ctx, task = store.must('task', l.taskId), job = store.must('job', task.jobId), project = store.must('project', l.projectId), candidate = store.must('candidate', l.candidateId);
  if (!(await pulls.available(project))) return blocked(ctx, l, "Crewline can't open pull requests for this project yet.", 'Add a GitHub token under Settings, or have this project merge directly.');
  setActivity(ctx, task.id, 'Crewline is opening a pull request');
  const pushed = await git.pushBranch(project, candidate.headSha, task.branch!);
  if (signal.aborted) return;
  if (!pushed.ok) { if (pushed.reason === 'offline') throw new Error(pushed.detail); return blocked(ctx, l, "The branch couldn't be pushed.", pushed.detail); }
  // The marker is written in the pull request, so after a crash the same one is found again.
  const key = `pull:${l.id}`;
  store.planEffect(key, 'pull', { branch: task.branch });
  const pr = await pulls.open(project, task.branch!, l.target, task.title, body(ctx, l), key);
  store.tx(() => {
    store.finishEffect(key, pr);
    // Opening it takes a moment, and people don't stand still meanwhile.
    if (store.must('landing', l.id).status === 'ejected') {
      if (store.must('task', task.id).phase === 'dropped') talk(ctx, job, task.id, CREWLINE, `A pull request for “${task.title}” had just been opened when it was left out: ${pr.url}. Close it there if you don't want it.`);
      return;
    }
    store.commit({ type: 'landing.pr_open', text: `Opened a pull request for “${task.title}”`, ...where(task) }, (w) => {
      w.set('landing', store.must('landing', l.id), { status: 'pr_open', prUrl: pr.url });
      w.set('task', store.must('task', task.id), { activity: 'Waiting for the pull request to be merged', activityAt: store.now().toISOString() });
    });
  });
  ctx.s.log('info', 'Opened a pull request', { job: job.id });
}

function body(ctx: Ctx, l: Landing): string {
  const task = ctx.store.must('task', l.taskId), project = ctx.store.must('project', l.projectId), candidate = ctx.store.must('candidate', l.candidateId);
  const mark = { shown: 'x', not_shown: ' ', broken: ' ' };
  const rows = evidenceFor(ctx, project, task, candidate).map((r) => `- [${mark[r.state]}] ${r.criterion.text} (${r.why})`);
  return `${candidate.summary}\n\n### What was asked, and what shows it\n${rows.join('\n')}\n\n${l.rule}. Made with Crewline.`;
}

export async function watchPull(ctx: Ctx, landingId: string): Promise<void> {
  const l = ctx.store.must('landing', landingId), project = ctx.store.must('project', l.projectId), task = ctx.store.must('task', l.taskId);
  ctx.notBefore.set(opKey('pull', l.id), ctx.now() + ctx.time.pullMs);
  const { state, sha } = await ctx.s.pulls.state(project, l.prUrl!);
  if (state === 'open') return;
  if (ctx.store.must('landing', l.id).status !== 'pr_open') return;
  if (state === 'merged') { await ctx.s.git.sync(project, l.target).catch(() => {}); return landed(ctx, l, sha ?? ctx.store.must('candidate', l.candidateId).headSha); }
  const now = ctx.store.must('task', task.id);
  if (now.phase !== 'landing' || now.hold) return;
  const reason = 'The pull request was closed without merging it.';
  ctx.store.tx(() => {
    ctx.store.commit({ type: 'landing.ejected', text: reason, ...where(task) }, (w) => w.set('landing', ctx.store.must('landing', l.id), { status: 'ejected', reason }));
    moveTask(ctx, task.id, { type: 'held', hold: 'stuck', reason }, { type: 'task.held', text: reason, decision: () => ({ kind: 'stuck', title: `The pull request for “${task.title}” was closed`, detail: 'What should happen with the work?', options: [{ ...OPT.retry, label: 'Open a new one' }, { ...OPT.hint, label: 'Ask for changes' }, OPT.drop], allowText: true }) });
  });
}
