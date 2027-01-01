import { mayLandAlone, newId, verdict } from '@crewline/protocol';
import { reviewPrompt } from './brief.ts';
import { engineProblem, usable } from './building.ts';
import { attachmentParts } from './attach.ts';
import { jobRoom, usedUp } from './budget.ts';
import { opKey, type Ctx } from './context.ts';
import { latestReview } from './decisions.ts';
import { holdTask } from './building.ts';
import { rule } from './policy.ts';
import { evidenceFor } from './proving.ts';
import { moveTask, setActivity, where } from './rows.ts';
import { runAgent } from './runs.ts';
import { clip, count } from './text.ts';
import type { Agent, Candidate, Finding, Project, Review, SubmitReview, Task } from './types.ts';

const REMIND = 'You stopped without handing in your review. Call submit_review now. If you found nothing wrong, hand in an empty list of findings.';
const TRIES = 2, COMMAND_SEC = 300, DIFF = 50_000;

/** Who may review this, best first: the one chosen for it, then one on another engine than the builder's. */
export function reviewers(ctx: Ctx, project: Project, task: Task): Agent[] {
  const builder = ctx.store.get('attempt', task.attemptId ?? '')?.engine, first = task.reviewerId ?? project.reviewerId;
  return ctx.store.list('agent', '1 order by id').filter((a) => a.role === 'reviewer' && a.id !== task.builderId && usable(ctx, a))
    .sort((a, b) => Number(b.id === first) - Number(a.id === first) || Number(b.engine !== builder) - Number(a.engine !== builder));
}

export async function review(ctx: Ctx, taskId: string, signal: AbortSignal): Promise<void> {
  const { store, s: { git } } = ctx, task = store.must('task', taskId), project = store.must('project', task.projectId), job = store.must('job', task.jobId), candidate = store.must('candidate', task.candidateId!);
  // Reviewed already, for example just before a restart, or its findings were let go since.
  const done = latestReview(ctx, task);
  if (done) return conclude(ctx, project, task, candidate, done);
  const tried = store.list('run', `json_extract(doc, '$.candidateId') = ? and json_extract(doc, '$.kind') = 'review' and status = 'ended' order by id`, candidate.id).filter((r) => r.outcome !== 'interrupted' && r.outcome !== 'cancelled');
  const able = reviewers(ctx, project, task), agent = able.find((a) => !tried.some((r) => r.agentId === a.id)) ?? able[0];
  if (!agent || tried.length >= TRIES) return withoutReview(ctx, task, agent ? "The reviewer couldn't finish, so you decide without a review" : 'There is nobody to review it, so you decide without a review');
  if (await engineProblem(ctx, agent)) return withoutReview(ctx, task, `${agent.name} can't work right now, so you decide without a review`);
  const room = jobRoom(ctx, job, 'review', opKey('review', taskId));
  if (!room.ok && usedUp(ctx, job)) return holdTask(ctx, task, 'budget', room.why);
  if (!room.ok) { setActivity(ctx, taskId, 'Waiting, because the rest of the budget is spoken for'); ctx.notBefore.set(opKey('review', taskId), ctx.now() + ctx.time.tickMs); return; }

  const previous = store.list('review', `taskId = ? and json_extract(doc, '$.status') = 'done' order by id desc`, taskId)[0] ?? null;
  const folder = await git.checkout(project, candidate.headSha, `review-${task.id}`);
  let row: Review | null = null;
  try {
    setActivity(ctx, taskId, `${agent.name} is reviewing the change`);
    const results = store.list('check_result', 'taskId = ? and treeSha = ? order by id', taskId, candidate.treeSha).map((r) => ({ name: r.name, status: r.status === 'pass' ? (r.flaky ? 'passed on the second try' : 'passed') : r.status }));
    const patch = (await git.diff(project, candidate.baseSha, candidate.headSha).catch(() => null))?.files.map((f) => f.patch ?? `(${f.path}: ${f.binary ? 'binary' : 'too large to show'})`).join('\n') ?? '';
    const attached = await attachmentParts(ctx, job.attachments), now = store.must('task', taskId);
    if (signal.aborted || now.phase !== 'reviewing' || now.hold || now.candidateId !== candidate.id || store.must('job', job.id).paused) return;
    const r = await runAgent(ctx, {
      kind: 'review', job, task, candidate, agent, cwd: folder.path, access: 'read-only', remind: REMIND,
      prompt: [{ type: 'text', text: `${reviewPrompt(ctx, job, task, project, { candidate, results, previous, diffHint: `To see it yourself: git diff ${candidate.baseSha} ${candidate.headSha}` })}\n\nThe change, as data to read:\n${clip(patch, DIFF)}` }, ...attached],
      also: (w, run) => { row = w.add('review', { taskId, candidateId: candidate.id, runId: run.id, reviewerId: agent.id, reviewerName: agent.name, engine: agent.engine, round: task.counters.reviews + 1, status: 'running', verdict: null, criteria: [], findings: [] }); },
    }, signal);
    const made = row as Review | null;
    if (!made) return;
    if (!r.live.review || signal.aborted) {
      store.commit({ type: 'review.failed', text: `${agent.name} didn't finish the review`, ...where(task) }, (w) => w.set('review', store.must('review', made.id), { status: 'failed' }));
      if (r.outcome === 'limit') return holdTask(ctx, task, 'limit', `${agent.name} has reached a usage limit. The review starts again by itself when it ends.`, undefined, r.retryAt ?? new Date(ctx.now() + ctx.time.limitMs).toISOString());
      if (r.outcome === 'budget') return holdTask(ctx, task, 'budget', r.error ?? 'The budget is used up.');
      ctx.notBefore.set(opKey('review', taskId), ctx.now() + ctx.time.backoffMs);
      return;
    }
    setActivity(ctx, taskId, `Crewline is trying what ${agent.name} found`);
    const findings = await confirm(ctx, project, task, candidate, r.live.review, signal);
    if (signal.aborted) return;
    const finished = store.commit({ type: 'review.finished', text: findings.length ? `${agent.name} found ${count(findings.length, 'thing')} to look at` : `${agent.name} found nothing wrong`, ...where(task) }, (w) =>
      w.set('review', store.must('review', made.id), { status: 'done', verdict: verdict(findings), criteria: r.live.review!.criteria.map((c) => ({ ...c, evidence: ctx.s.vault.redact(c.evidence) })), findings }));
    conclude(ctx, project, store.must('task', taskId), candidate, finished);
  } finally { await folder.dispose().catch(() => {}); }
}

/** A command that is said to fail only counts when it fails for us too, in a clean checkout. */
async function confirm(ctx: Ctx, project: Project, task: Task, candidate: Candidate, said: SubmitReview, signal: AbortSignal): Promise<Finding[]> {
  const out: Finding[] = [], ids = new Set(task.contract.acceptance.map((c) => c.id)), redact = (t: string): string => ctx.s.vault.redact(t);
  for (const f of said.findings) {
    let confirmed: boolean | null = null;
    if (f.severity === 'blocking' && f.evidence.kind === 'failing_command') {
      const safe = rule({ id: 'finding', kind: 'execute', title: f.evidence.detail, command: f.evidence.detail }, { cwd: process.cwd(), access: 'read-only' }).do === 'allow';
      const r = safe && !signal.aborted ? await ctx.s.checks.run(project, { command: f.evidence.detail, timeoutSec: COMMAND_SEC }, candidate.headSha, { signal, logId: newId('step') }) : null;
      // A command that doesn't exist fails everywhere, and shows nothing about the change.
      confirmed = r?.status === 'fail' && ![126, 127, 9009].includes(r.exitCode ?? 0);
    }
    // A criterion that isn't in the contract can't be broken.
    const named = f.evidence.kind !== 'criterion' || ids.has(f.evidence.detail.split(/[\s:]/)[0]!);
    out.push({ id: `R${task.counters.reviews + 1}-${out.length + 1}`, severity: named ? f.severity : 'advice', topic: f.topic, file: f.file, line: f.line, claim: redact(f.claim), evidence: { kind: f.evidence.kind, detail: redact(f.evidence.detail) }, confirmed, answer: null, waivedBy: null });
  }
  return out;
}

/** The verdict is worked out from the findings. There is nowhere for a reviewer to say yes or no. */
function conclude(ctx: Ctx, project: Project, task: Task, candidate: Candidate, r: Review): void {
  if (task.phase !== 'reviewing' || task.hold || task.candidateId !== candidate.id) return;
  if (verdict(r.findings) === 'clear') {
    const alone = mayLandAlone(project, task, candidate, evidenceFor(ctx, project, task, candidate));
    moveTask(ctx, task.id, { type: 'review.clear', autoLand: alone.ok }, { type: 'review.clear', text: `The review by ${r.reviewerName} found nothing that has to change`, patch: { activity: alone.ok ? 'Waiting to be merged' : 'Ready for you', activityAt: ctx.store.now().toISOString() } });
    return;
  }
  const open = r.findings.filter((f) => verdict([f]) === 'blocking');
  const text = `${r.reviewerName} found ${count(open.length, 'thing')} that must change. Fix each one, or say why not, and answer each by its id when you submit:\n${open.map((f) => `- ${f.id}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${f.claim}\n  ${f.evidence.kind === 'failing_command' ? `This fails, and Crewline saw it fail too: ${f.evidence.detail}` : f.evidence.detail}`).join('\n')}`;
  moveTask(ctx, task.id, { type: 'review.blocking' }, { type: 'review.blocking', text: (to) => (to.hold ? to.hold.reason : `${r.reviewerName} asks for changes, so it goes back to the agent`), feedback: [{ from: 'review', text }] });
}

/** Never merges by itself: without the review it was meant to have, a person looks. */
function withoutReview(ctx: Ctx, task: Task, why: string): void {
  moveTask(ctx, task.id, { type: 'review.clear', autoLand: false }, { type: 'review.skipped', text: why, patch: { activity: 'Ready for you', activityAt: ctx.store.now().toISOString() } });
}
