import { checksState, evidence, mayLandAlone, runsTests, testsIn, withoutTree, type EvidenceRow } from '@crewline/protocol';
import { baseOf, check, checksKey, failedText, required } from './checking.ts';
import type { Ctx } from './context.ts';
import { OPT, latestReview } from './decisions.ts';
import { lookAgain } from './flags.ts';
import { isUndo, moveTask, setActivity, wasDone } from './rows.ts';
import { reviewers } from './reviewing.ts';
import { list, oneLine, problem } from './text.ts';
import type { Candidate, CheckDef, CheckResult, Project, Task } from './types.ts';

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

  // Reversing a merge is exactly what a person asked for, so passing the checks is all it needs.
  const undo = isUndo(ctx, candidate.id);
  if (!undo) {
    await tryWithout(ctx, project, task, candidate, signal);
    if (signal.aborted) return;
    await lookAgain(ctx, candidate.id);
    if (signal.aborted || !stillProving(ctx, candidate) || checksKey(store.must('project', project.id)) !== checksKey(project)) return;
  }
  const now = store.must('project', project.id), made = store.must('candidate', candidate.id), alone = undo ? { ok: true } : landsAlone(ctx, now, task, made);
  // A small change that was seen to fail without the work and pass with it doesn't need a second opinion. Anything less does, if somebody is there to give one.
  const plain = task.contract.risk === 'low' && !made.flags.length && evidenceFor(ctx, now, task, made).every((r) => r.state === 'shown' && r.proven);
  const review = !undo && !plain && reviewers(ctx, now, task).length > 0;
  moveTask(ctx, taskId, { type: 'checks.passed', review, autoLand: alone.ok }, {
    type: 'checks.passed', text: state === 'none' ? 'There are no checks to run' : `${results.length === 1 ? `${results[0]!.name} passed` : 'Every check passed'}${results.some((r) => r.flaky) ? ', on the second try' : ''}`,
    patch: { activity: review ? 'Waiting for the review' : alone.ok ? 'Waiting to be merged' : 'Ready for you', activityAt: store.now().toISOString() },
  });
}

export function evidenceFor(ctx: Ctx, project: Project, task: Task, candidate: Candidate): EvidenceRow[] {
  return evidence(task.contract, candidate, project.checks, ctx.store.list('check_result', 'taskId = ? order by id', task.id), ctx.store.list('review', 'candidateId = ? order by id', candidate.id), project.testPaths);
}
/** Whether this exact work may merge with nobody asked, as far as Crewline has seen for itself by now. */
export const landsAlone = (ctx: Ctx, project: Project, task: Task, candidate: Candidate): { ok: boolean; why: string } =>
  mayLandAlone(project, task, candidate, evidenceFor(ctx, project, task, candidate), latestReview(ctx, { id: task.id, candidateId: candidate.id }));

/**
 * A test that passes without the work shows nothing about it. So the same checks run on the code as it was, by itself and with only
 * the new tests added. Once somebody has to look anyway, this is only worth the time where a test was asked for.
 */
async function tryWithout(ctx: Ctx, project: Project, task: Task, candidate: Candidate, signal: AbortSignal): Promise<void> {
  const tests = testsIn(candidate, project.testPaths), wanted = task.contract.acceptance.map((c) => c.proof), alone = project.checkWith.preset !== 'everything' && task.contract.risk !== 'high' && !candidate.flags.length;
  const base = (def: CheckDef): Promise<CheckResult> => check(ctx, project, task, def, baseOf(candidate.baseSha), signal);
  let only: Promise<string> | null = null;
  const needsWork = async (def: CheckDef): Promise<boolean> => {
    const sha = await (only ??= ctx.s.git.overlay(project, candidate.baseSha, candidate.headSha, tests));
    if (signal.aborted) return false;
    setActivity(ctx, task.id, 'Crewline is trying the new test without the change');
    return (await check(ctx, project, task, def, { on: 'without', sha, tree: withoutTree(candidate, project.testPaths), whole: candidate.headSha }, signal)).status === 'fail';
  };
  try {
    for (const def of required(project)) {
      const runs = tests.length > 0 && runsTests(def);
      if (wanted.includes('test') && runs ? await needsWork(def) : alone && wanted.includes(`check:${def.id}`)) {
        // What failed has to be the new test, and not something that was failing already.
        const before = await base(def);
        if (!signal.aborted && before.status === 'pass' && runs && !wanted.includes('test')) await needsWork(def);
      }
      if (signal.aborted) return;
    }
  } catch (err) {
    // Then nobody can tell, and the evidence says so.
    ctx.s.log('warn', 'The new tests could not be tried without the change', { task: task.id, error: problem(err) });
  }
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
