import { attachmentParts } from './attach.ts';
import { gaveUp, launch, opKey, tooSoon, type Ctx, type LiveRun } from './context.ts';
import { chat } from './chat.ts';
import { actorOf } from './decisions.ts';
import { CREWLINE, isClosed, moveTask, once, talk, tasksOf, tell } from './rows.ts';
import { takeNotes } from './runs.ts';
import type { Decision, Message, PromptPart, Task } from './types.ts';

/**
 * Passes a person's words on. To a running agent at once if its engine can take them, otherwise with its next tool
 * answer or turn. Words never approve or merge anything: only an answer to a decision does.
 */
export async function say(ctx: Ctx, jobId: string, taskId: string | null, messageId: string): Promise<void> {
  const { store } = ctx, message = store.must('message', messageId), text = message.text, more = await attachmentParts(ctx, message.attachments), job = store.must('job', jobId);
  const words = { from: 'person' as const, text, ...(message.attachments.length ? { files: message.attachments } : {}) };
  if (!once(ctx, `said:${messageId}`)) return;
  const live = [...ctx.live.values()].filter((l) => l.run.jobId === jobId && l.run.kind !== 'review' && l.run.kind !== 'chat' && !l.stopping && !l.handedIn && (!taskId || l.run.taskId === taskId));
  const open = tasksOf(ctx, jobId).filter((t) => !isClosed(t) && (!taskId || t.id === taskId));

  if (live.length) {
    // Kept with every task it is about: the run may end before its agent has dealt with it, and others may not have begun.
    for (const t of open) if (t.phase !== 'approving') tell(ctx, t.id, words);
    await Promise.all(live.map((l) => pass(ctx, l, message.id, text, more)));
    return;
  }
  const waiting = open.filter((t) => t.hold && ['question', 'stuck', 'paused'].includes(t.hold.kind));
  if (waiting.length === 1) return answer(ctx, waiting[0]!, message);
  if (job.state === 'planning') { mark(ctx, message, 'next-turn'); ctx.wake(); return; }
  // What is being put on the branch right now can't be called back, and what waits for a yes is changed by saying no.
  const working = open.filter((t) => t.phase !== 'approving' && !store.one(`select 1 from landing where taskId = ? and status = 'pushing'`, t.id));
  if (working.length) {
    for (const t of working) tell(ctx, t.id, words);
    mark(ctx, message, 'next-turn');
    ctx.wake();
    return;
  }
  // Nobody is working on it, so it's a question about what was done. Written down first: somebody may be answering another one.
  store.planEffect(chatKey(messageId), 'chat', { jobId, messageId });
  stepChats(ctx);
}

const chatKey = (messageId: string): string => `chat:${messageId}`;
/** Answers what people asked, one at a time for each job, also what was asked just before a crash. */
export function stepChats(ctx: Ctx): void {
  const seen = new Set<string>();
  for (const { key, doc } of ctx.store.all<{ key: string; doc: string }>(`select key, doc from effect where status = 'planned' and kind = 'chat' order by at, key`)) {
    const { jobId, messageId } = JSON.parse(doc) as { jobId: string; messageId: string }, op = opKey('chat', jobId);
    if (seen.has(jobId)) continue;
    seen.add(jobId);
    const trouble = gaveUp(ctx, op, 3, messageId);
    if (trouble) { ctx.store.finishEffect(key, null); talk(ctx, ctx.store.must('job', jobId), null, CREWLINE, `Nobody could answer that. ${trouble}`); }
    else if (!tooSoon(ctx, op)) launch(ctx, 'chat', jobId, async (signal) => { await chat(ctx, jobId, messageId, signal); if (!signal.aborted && !ctx.stopping) ctx.store.finishEffect(key, null); }, messageId);
  }
}

export async function pass(ctx: Ctx, l: LiveRun, messageId: string | null, text: string, more: PromptPart[] = []): Promise<void> {
  l.notes.push({ messageId, text, more });
  const steer = l.session?.steer;
  if (!steer) { const m = messageId && ctx.store.get('message', messageId); if (m) mark(ctx, m, 'next-turn'); return; }
  const words = takeNotes(ctx, l);
  try { await steer.call(l.session, [{ type: 'text', text: words.text }, ...words.images]); } catch {
    // It didn't arrive after all. It goes along with the next turn instead.
    l.notes.push({ messageId, text, more });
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
    moveTask(ctx, task.id, { type: 'released', to: 'same', byPerson: true }, { type: 'task.released', text: 'It carries on', actor: actorOf(ctx, m.from.id), feedback: [{ from: 'person', text: m.text, ...(m.attachments.length ? { files: m.attachments } : {}) }] });
  } else {
    if (m.attachments.length) tell(ctx, task.id, { from: 'person', text: `This goes with the answer: ${m.attachments.map((f) => f.name).join(', ')}`, files: m.attachments });
    const d = store.list('decision', `taskId = ? and status = 'open' order by id desc`, task.id).find((x: Decision) => x.kind === kind);
    if (d) store.commit({ type: 'decision.answered', text: `Answered: ${d.title}`, actor: actorOf(ctx, m.from.id), ...scope }, (w) => w.set('decision', d, { status: 'answered', answer: { option: kind === 'stuck' ? 'hint' : 'text', text: m.text, by: m.from.id, at: store.now().toISOString() } }));
    else tell(ctx, task.id, { from: 'person', text: m.text });
  }
  mark(ctx, m, 'next-turn');
  ctx.wake();
}
