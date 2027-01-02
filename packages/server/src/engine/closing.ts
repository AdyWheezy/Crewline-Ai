import type { Ctx } from './context.ts';
import { CREWLINE, addMessage, isClosed, tasksOf } from './rows.ts';
import { count, oneLine } from './text.ts';
import type { Job, Task } from './types.ts';

/** When its last task ends, so does the job, with a few plain words about what came of it. All of it from the records. */
export function closeJob(ctx: Ctx, job: Job): void {
  const tasks = tasksOf(ctx, job.id);
  if (job.state !== 'active' || !tasks.length || !tasks.every(isClosed)) return;
  const done = tasks.filter((t) => t.phase === 'done'), text = summary(ctx, tasks);
  ctx.store.commit({ type: done.length ? 'job.done' : 'job.dropped', text: done.length ? `“${job.title}” is done` : `“${job.title}” was stopped`, projectId: job.projectId, jobId: job.id }, (w) => {
    w.set('job', job, { state: done.length ? 'done' : 'dropped', summary: text, doneAt: ctx.store.now().toISOString() });
    // There is no next turn any more.
    for (const m of ctx.store.list('message', `jobId = ? and json_extract(doc, '$.delivery') = 'next-turn'`, job.id)) w.set('message', m, { delivery: null });
    addMessage(w, job.id, null, CREWLINE, text);
  });
}

function summary(ctx: Ctx, tasks: Task[]): string {
  const done = tasks.filter((t) => t.phase === 'done'), left = tasks.filter((t) => t.phase === 'dropped');
  if (!done.length) return 'This was stopped before anything was merged.';
  const about = done.map((t) => {
    const c = ctx.store.get('candidate', t.candidateId ?? ''), checks = c ? new Set(ctx.store.list('check_result', `taskId = ? and json_extract(doc, '$.on') = 'combined'`, t.id).filter((r) => r.status === 'pass').map((r) => r.name)) : new Set<string>();
    const proof = checks.size ? `${[...checks].join(' and ')} passed on the merged version.` : 'There was no check to run on it.';
    return { title: t.title, text: `${oneLine(c?.summary ?? t.title, 500)}${c ? ` ${count(c.files.length, 'file')} changed.` : ''} ${proof}` };
  });
  const target = ctx.store.list('landing', `taskId = ? and status = 'landed'`, done[0]!.id)[0]?.target ?? 'the main branch';
  return [done.length === 1 ? `Merged into ${target}. ${about[0]!.text}` : `Merged ${count(done.length, 'task')} into ${target}:\n${about.map((a) => `- ${a.title}: ${a.text}`).join('\n')}`,
    left.length ? `Left out: ${left.map((t) => t.title).join(', ')}.` : ''].filter(Boolean).join('\n\n');
}

/** While a job is open, its summary says what is ready to look at. */
export function describeJob(ctx: Ctx, job: Job): void {
  const ready = tasksOf(ctx, job.id).filter((t) => t.phase === 'approving' || t.phase === 'landing').flatMap((t) => ctx.store.get('candidate', t.candidateId ?? '')?.summary ?? []);
  const text = ready.length ? ready.join('\n\n') : job.summary;
  if (job.state === 'active' && text !== job.summary) ctx.store.commit({ type: 'job.summary', text: 'There is something ready to look at', projectId: job.projectId, jobId: job.id }, (w) => w.set('job', job, { summary: text }));
}
