import type { Ctx, LiveRun } from './context.ts';
import { launch } from './context.ts';
import { chat } from './chat.ts';
import { actorOf } from './decisions.ts';
import { isClosed, moveTask, once, tasksOf, tell } from './rows.ts';
import { takeNotes } from './runs.ts';
import type { Decision, Message, Task } from './types.ts';

/**
 * Passes a person's words on. To a running agent at once if its engine can take them, otherwise with its next tool
 * answer or turn. Words never approve or merge anything: only an answer to a decision does.
 */
export async function say(ctx: Ctx, jobId: string, taskId: string | null, messageId: string): Promise<void> {
  const { store } = ctx, job = store.must('job', jobId), message = store.must('message', messageId), text = message.text;
  if (!once(ctx, `said:${messageId}`)) return;
  const live = [...ctx.live.values()].filter((l) => l.run.jobId === jobId && l.run.kind !== 'review' && !l.stopping && !l.handedIn && (!taskId || l.run.taskId === taskId));
  const open = tasksOf(ctx, jobId).filter((t) => !isClosed(t) && (!taskId || t.id === taskId));

  if (live.length) {
    // Also kept with the task, in case the run ends before the agent has dealt with it.
    for (const l of live) if (l.run.taskId) tell(ctx, l.run.taskId, { from: 'person', text });
    mark(ctx, message, 'queued');
    await Promise.all(live.map((l) => pass(ctx, l, message.id, text)));
    return;
  }
  const waiting = open.filter((t) => t.hold && ['question', 'stuck', 'paused'].includes(t.hold.kind));
  if (waiting.length === 1) return answer(ctx, waiting[0]!, message);
  if (job.state === 'planning') { mark(ctx, message, 'next-turn'); ctx.wake(); return; }
  const working = open.filter((t) => t.phase !== 'approving');
  if (working.length) {
    for (const t of working) tell(ctx, t.id, { from: 'person', text });
    mark(ctx, message, 'next-turn');
    ctx.wake();
    return;
  }
  // Nobody is working on it, so it's a question about what was done.
  launch(ctx, 'chat', jobId, (signal) => chat(ctx, jobId, messageId, signal));
}

export async function pass(ctx: Ctx, l: LiveRun, messageId: string | null, text: string): Promise<void> {
  l.notes.push({ messageId, text });
  const steer = l.session?.steer;
  if (!steer) { const m = messageId && ctx.store.get('message', messageId); if (m) mark(ctx, m, 'next-turn'); return; }
  const words = takeNotes(ctx, l);
  try { await steer.call(l.session, [{ type: 'text', text: words }]); } catch {
    // It didn't arrive after all. It goes along with the next turn instead.
    l.notes.push({ messageId, text });
    const m = messageId && ctx.store.get('message', messageId);
    if (m) mark(ctx, m, 'next-turn');
  }
}
function mark(ctx: Ctx, m: Message, delivery: Message['delivery']): void {
  const now = ctx.store.must('message', m.id), job = ctx.store.must('job', m.jobId);
  if (now.delivery !== delivery) ctx.store.commit({ type: 'message.delivery', text: 'A message is on its way', projectId: job.projectId, jobId: job.id, taskId: m.taskId }, (w) => w.set('message', now, { delivery }));
}

/** Words for a task that waits for a person are the answer it waits for. */
function answer(ctx: Ctx, task: Task, m: Message): void {
  const { store } = ctx, kind = task.hold!.kind, scope = { projectId: task.projectId, jobId: task.jobId, taskId: task.id };
  if (kind === 'paused') {
    moveTask(ctx, task.id, { type: 'released', to: 'same', byPerson: true }, { type: 'task.released', text: 'It carries on', actor: actorOf(ctx, m.from.id), feedback: [{ from: 'person', text: m.text }] });
  } else {
    const d = store.list('decision', `taskId = ? and status = 'open' order by id desc`, task.id).find((x: Decision) => x.kind === kind);
    if (d) store.commit({ type: 'decision.answered', text: `Answered: ${d.title}`, actor: actorOf(ctx, m.from.id), ...scope }, (w) => w.set('decision', d, { status: 'answered', answer: { option: kind === 'stuck' ? 'hint' : 'text', text: m.text, by: m.from.id, at: store.now().toISOString() } }));
    else tell(ctx, task.id, { from: 'person', text: m.text });
  }
  mark(ctx, m, 'next-turn');
  ctx.wake();
}
