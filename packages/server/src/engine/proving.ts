import { checksState, evidence, mayLandAlone, type EvidenceRow } from '@crewline/protocol';
import { baseOf, check, checksKey, failedText, required } from './checking.ts';
import type { Ctx } from './context.ts';
import { OPT } from './decisions.ts';
import { isUndo, moveTask, setActivity, wasDone } from './rows.ts';
import { reviewers } from './reviewing.ts';
import { list, oneLine } from './text.ts';
import type { Candidate, CheckResult, Project, Task } from './types.ts';

/** The task can be dropped, stopped or sent back at any moment while its checks run. */
function stillProving(ctx: Ctx, candidate: Candidate): boolean {
  const t = ctx.store.must('task', candidate.taskId);
  return t.phase === 'proving' && !t.hold && t.candidateId === candidate.id;
}

/** Runs every required check on exactly what was handed in, then decides where the work goes. */
export async function prove(ctx: Ctx, taskId: string, signal: AbortSignal): Promise<void> {
  const { store } = ctx, task = store.must('task', taskId), project = store.must('project', task.projectId), candidate = store.must('candidate', task.candidateId!);
  const results: CheckResult[] = [];
  for (const def of required(project)) {
    setActivity(ctx, taskId, `Crewline is running ${def.name}`);
    results.push(await check(ctx, project, task, def, { on: 'candidate', sha: candidate.headSha, tree: candidate.treeSha }, signal));
    if (signal.aborted) return;
  }
  if (!stillProving(ctx, candidate)) return;
  // Somebody changed the checks meanwhile. The next look runs the ones that are new.
  if (checksKey(store.must('project', project.id)) !== checksKey(project)) return;
  const { state, failed } = checksState(candidate, project.checks, results);
  if (state === 'pending') throw new Error('The checks ended without a result.');
  if (state === 'unrunnable') {
    const why = `${list(failed.map((f) => f.name))} couldn't run, so nobody knows whether this works.`;
    moveTask(ctx, taskId, { type: 'checks.unrunnable', reason: why }, { type: 'checks.unrunnable', text: why,
      decision: () => ({ kind: 'environment', title: `A check couldn't run for “${task.title}”`, detail: `${why} This is not the agent's fault.\n\n${failed[0]!.tail ?? ''}`, options: [{ ...OPT.retry, label: 'Run it again' }, OPT.drop], suggested: 'retry' }) });
    return;
  }
  if (state === 'fail') return failedChecks(ctx, project, task, candidate, failed, signal);

  const rows = evidenceFor(ctx, project, task, candidate);
  // Reversing a merge is exactly what a person asked for, so passing the checks is all it needs.
  const undo = isUndo(ctx, candidate.id), alone = undo ? { ok: true } : mayLandAlone(project, task, candidate, rows);
  // A small change that is shown to work doesn't need a second opinion. Neither does one that nobody is there to give.
  const plain = task.contract.risk === 'low' && !candidate.flags.length && rows.every((r) => r.state === 'shown');
  const review = !undo && !plain && reviewers(ctx, project, task).length > 0;
  moveTask(ctx, taskId, { type: 'checks.passed', review, autoLand: alone.ok }, {
    type: 'checks.passed', text: state === 'none' ? 'There are no checks to run' : `${results.length === 1 ? `${results[0]!.name} passed` : 'Every check passed'}${results.some((r) => r.flaky) ? ', on the second try' : ''}`,
    patch: { activity: review ? 'Waiting for the review' : alone.ok ? 'Waiting to be merged' : 'Ready for you', activityAt: store.now().toISOString() },
  });
}

export function evidenceFor(ctx: Ctx, project: Project, task: Task, candidate: Candidate): EvidenceRow[] {
  return evidence(task.contract, candidate, project.checks, ctx.store.list('check_result', 'taskId = ? order by id', task.id), ctx.store.list('review', 'candidateId = ? order by id', candidate.id));
}

/** A check that fails without the change too says nothing about the change. */
async function failedChecks(ctx: Ctx, project: Project, task: Task, candidate: Candidate, failed: CheckResult[], signal: AbortSignal): Promise<void> {
  setActivity(ctx, task.id, 'Crewline is looking whether it failed before the change too');
  const already: CheckResult[] = [];
  for (const f of failed) {
    const base = await check(ctx, project, task, project.checks.find((c) => c.id === f.checkId)!, baseOf(candidate.baseSha), signal);
    if (signal.aborted || !stillProving(ctx, candidate)) return;
    if (base.status === 'fail' || base.status === 'timeout') already.push(f);
  }
  const mends = wasDone(ctx, `mends:${task.jobId}`), toFix = (id: string): boolean => mends || task.contract.acceptance.some((c) => c.proof === `check:${id}`), notTheirs = already.filter((f) => !toFix(f.checkId)), theirs = failed.filter((f) => !notTheirs.includes(f));
  if (!theirs.length) {
    const names = list(notTheirs.map((f) => f.name)), why = `${names} ${notTheirs.length > 1 ? 'fail' : 'fails'} without this change too, so it can't say whether the change is good.`;
    moveTask(ctx, task.id, { type: 'checks.unrunnable', reason: why }, { type: 'checks.unrunnable', text: why,
      decision: () => ({ kind: 'environment', title: `${names} was failing before “${oneLine(task.title, 60)}”`, detail: `${why}\n\n${failedText(notTheirs[0]!)}`, options: [{ ...OPT.retry, label: 'Run it again' }, OPT.fix, OPT.drop], suggested: 'fix', payload: { checkId: notTheirs.map((f) => f.checkId).join(',') } }) });
    return;
  }
  const words = theirs.map((f) => `${failedText(f)}${already.includes(f) ? '\n(This already failed before your change. Fixing it is part of this task.)' : ''}`).join('\n\n');
  moveTask(ctx, task.id, { type: 'checks.failed' }, { type: 'checks.failed', text: (to) => (to.hold ? to.hold.reason : `${list(theirs.map((f) => f.name))} failed, so it goes back to the agent`), feedback: [{ from: 'check', text: words }] });
}
