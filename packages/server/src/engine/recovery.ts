import { existsSync } from 'node:fs';
import { snapshotRef } from './building.ts';
import { CUT_OFF, RESTARTS, keepsDying, type Ctx } from './context.ts';
import { OPT } from './decisions.ts';
import { holdTask } from './building.ts';
import { decisionsFor, wasDone, where } from './rows.ts';
import { say } from './say.ts';
import { problem } from './text.ts';
import type { Run } from './types.ts';

/**
 * Puts the records right after a stop or a crash, before anything new starts. Nothing here guesses: runs that were
 * going are over, checks that were going never finished, and merges are settled later by asking the branch itself.
 * The programs a crash left behind have been ended before this, by whoever started them.
 */
export async function recover(ctx: Ctx): Promise<void> {
  // First what may be in the way of a person: a merge into their own folder that was cut off.
  for (const p of ctx.store.list('project')) await ctx.s.git.settle(p).catch((err: unknown) => ctx.s.log('warn', 'Could not clear up after an interrupted merge', { project: p.id, error: problem(err) }));
  const { store } = ctx, cut = store.list('run', `status != 'ended'`), at = store.now().toISOString();
  store.tx(() => {
    for (const run of cut) store.commit({ type: 'run.ended', text: `${run.agentName} was cut off`, projectId: run.projectId, jobId: run.jobId, taskId: run.taskId }, (w) => {
      w.set('run', run, { status: 'ended', outcome: 'interrupted', error: CUT_OFF, endedAt: at, leaseUntil: null });
      const attempt = run.attemptId ? store.get('attempt', run.attemptId) : null;
      // From here on nothing that still carries the old number is listened to.
      if (attempt) w.set('attempt', attempt, { epoch: attempt.epoch + 1, ...(run.session && !attempt.session ? { session: run.session } : {}) });
    });
    for (const r of store.list('check_result', `json_extract(doc, '$.status') in ('queued', 'running')`)) store.commit({ type: 'check.cut_off', text: `${r.name} was cut off and runs again`, projectId: r.projectId, taskId: r.taskId }, (w) => w.set('check_result', r, { status: 'error', tail: CUT_OFF }));
    for (const r of store.list('review', `json_extract(doc, '$.status') = 'running'`)) store.commit({ type: 'review.cut_off', text: 'A review was cut off and starts again', taskId: r.taskId }, (w) => w.set('review', r, { status: 'failed' }));
  });
  for (const run of cut) if (run.kind === 'build') await saveWork(ctx, run);
  for (const run of cut) if (run.kind === 'build') limitRestarts(ctx, run);
  // Words that were written down but not passed on yet.
  for (const m of store.list('message', `json_extract(doc, '$.delivery') = 'queued'`)) {
    if (!wasDone(ctx, `said:${m.id}`)) await say(ctx, m.jobId, m.taskId, m.id);
    else if (!store.one(`select 1 from effect where key = ? and status = 'planned'`, `chat:${m.id}`)) store.commit({ type: 'message.delivery', text: '', jobId: m.jobId, taskId: m.taskId }, (w) => w.set('message', store.must('message', m.id), { delivery: 'next-turn' }));
  }
  if (cut.length) store.commit({ type: 'system.recovered', text: 'Crewline is back and carries on where it was' }, () => {});
}

async function saveWork(ctx: Ctx, run: Run): Promise<void> {
  const { store } = ctx, attempt = store.get('attempt', run.attemptId ?? ''), task = store.get('task', run.taskId ?? '');
  if (!attempt?.worktree || !task || !existsSync(attempt.worktree)) return;
  const project = store.must('project', run.projectId), ref = snapshotRef(attempt.id);
  try {
    if (await ctx.s.git.snapshot(project, attempt.worktree, ref)) store.commit({ type: 'snapshot.saved', text: 'The unfinished work was saved', ...where(task) }, (w) => { const a = store.must('attempt', attempt.id); w.set('attempt', a, { snapshots: a.snapshots + 1 }); });
  } catch (err) {
    ctx.s.log('warn', 'The folder could not be saved, so the last snapshot is put back', { attempt: attempt.id, error: problem(err) });
    if (attempt.snapshots) await ctx.s.git.restore(project, attempt.worktree, ref).catch((e: unknown) => ctx.s.log('error', 'The last snapshot could not be put back', { attempt: attempt.id, error: problem(e) }));
  }
}

/** Work that is running each time Crewline dies may be what kills it. Counted from the last time a person said to try again. */
function limitRestarts(ctx: Ctx, run: Run): void {
  const task = ctx.store.get('task', run.taskId ?? '');
  if (!task || task.phase !== 'building' || task.hold) return;
  const since = decisionsFor(ctx, task.id, 'stuck').find((d) => d.status === 'answered')?.answer?.at ?? '';
  if (keepsDying(ctx.store.list('run', `taskId = ? and json_extract(doc, '$.kind') = 'build' order by id desc limit ?`, task.id, RESTARTS).filter((r) => (r.startedAt ?? '') > since)))
    holdTask(ctx, task, 'stuck', `Crewline stopped ${RESTARTS} times in a row while this was running, so it may be the cause.`, { kind: 'stuck', title: `Try “${task.title}” again?`, detail: `Crewline stopped ${RESTARTS} times in a row while this was running, so it may be the cause. The work so far is saved.`, options: [OPT.retry, OPT.hint, OPT.drop], allowText: true });
}
