import { checksState } from '@crewline/protocol';
import type { Ctx } from './context.ts';
import { where } from './rows.ts';
import type { Candidate, CheckDef, CheckResult, Project, Task } from './types.ts';

export interface Place { on: CheckResult['on']; sha: string; /** What the result is filed under: the tree, so that the same files are never checked twice. */ tree: string;
  /** For the new tests without the change: the whole work. It has to pass again right after they failed, or the failure says nothing. */ whole?: string }

/** For the default branch results are filed under the commit, because that is all we know it by. A commit is never also a tree. */
export const baseOf = (sha: string): Place => ({ on: 'base', sha, tree: sha });
export const required = (project: Project): CheckDef[] => project.checks.filter((c) => c.required && c.approvedBy);

/** Changes when a person changes what has to pass, so results are never mixed up with those of other checks. */
export const checksKey = (project: Project): string => JSON.stringify([project.setup?.command ?? null, ...required(project).map((c) => [c.id, c.version])]);
/** The checks as they are now haven't been run on this candidate. */
export function isStale(ctx: Ctx, project: Project, candidate: Candidate): boolean {
  return checksState(candidate, project.checks, ctx.store.list('check_result', 'taskId = ?', candidate.taskId)).state === 'pending';
}

const same = (ctx: Ctx, project: Project, check: CheckDef, tree: string): CheckResult[] =>
  ctx.store.list('check_result', 'treeSha = ? and checkId = ? order by id desc', tree, check.id).filter((r) => r.projectId === project.id && r.checkVersion === check.version);

/**
 * Runs one check on one exact commit. A pass on the same files counts again. A failure is tried once more, and a pass then counts but is marked.
 * That a branch itself fails is only remembered while merging has stopped for it: once somebody says it works again, it is looked at afresh.
 */
export async function check(ctx: Ctx, project: Project, task: Task, def: CheckDef, at: Place, signal: AbortSignal): Promise<CheckResult> {
  const { store } = ctx, had = same(ctx, project, def, at.tree), known = had.find((r) => r.status === 'pass') ?? (at.on === 'without' || (at.on === 'base' && store.get('project', project.id)?.frozenReason) ? had.find((r) => r.status === 'fail' || r.status === 'timeout') : undefined);
  const scope = where(task), called = at.on === 'without' ? `${def.name} without the change` : def.name, what = { projectId: project.id, taskId: task.id, checkId: def.id, checkVersion: def.version, name: def.name, treeSha: at.tree, on: at.on };
  if (known) {
    if (known.taskId === task.id && known.on === at.on) return known;
    return store.commit({ type: 'check.reused', text: `${called} already ${known.status === 'pass' ? 'passed' : 'failed'} on exactly these files`, ...scope }, (w) => w.add('check_result', { ...what, status: known.status, flaky: known.flaky, reused: true, exitCode: known.exitCode, ms: known.ms, tail: known.tail, logId: known.logId }));
  }
  let row = store.commit({ type: 'check.started', text: `${called} started`, ...scope }, (w) => w.add('check_result', { ...what, status: 'running', flaky: false, reused: false, exitCode: null, ms: null, tail: null, logId: null }));
  for (let go = 1; ; go++) {
    const logId = go === 1 ? row.id : `${row.id}-2`;
    const r = await ctx.s.checks.run(project, def, at.sha, { signal, logId });
    if (signal.aborted) { r.status = 'error'; r.tail = 'This was stopped before it finished.'; }
    // A test that leaves something behind elsewhere fails every time but the first, with the change as well as without it.
    if (at.whole && r.status === 'fail' && !signal.aborted) {
      const again = await ctx.s.checks.run(project, def, at.whole, { signal, logId: `${row.id}-3` });
      if (again.status !== 'pass') { r.status = 'error'; r.tail = `It failed without the change, but then it didn't pass with the change any more either, so this says nothing.\n\n${again.tail}`; }
    } else if (go === 1 && r.status !== 'pass' && !signal.aborted) continue;
    const flaky = go === 2 && r.status === 'pass', words = { pass: flaky ? 'passed on the second try' : 'passed', fail: 'failed', timeout: 'took too long', error: "couldn't run" }[r.status];
    row = store.commit({ type: 'check.finished', text: `${called} ${words}`, ...scope }, (w) => w.set('check_result', store.must('check_result', row.id), { status: r.status, flaky, exitCode: r.exitCode, ms: r.ms, tail: ctx.s.vault.redact(r.tail), logId }));
    return row;
  }
}
export const failedText = (r: CheckResult): string => `${r.name} ${r.status === 'timeout' ? 'took too long' : `failed${r.exitCode === null ? '' : ` (exit code ${r.exitCode})`}`}:\n${r.tail ?? ''}`;
