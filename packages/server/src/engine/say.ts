import { attachmentParts } from './attach.ts';
import { chat } from './chat.ts';
import { gaveUp, keepsDying, launch, opKey, tooSoon, type Ctx, type LiveRun } from './context.ts';
import { actorOf } from './decisions.ts';
import { CREWLINE, isClosed, moveTask, once, talk, tasksOf, tell } from './rows.ts';
import { give } from './runs.ts';
import { isGoOn, isThanks } from './text.ts';
import type { Decision, Job, Message, PromptPart, Task } from './types.ts';

/**
 * Passes a person's words on. To a running agent at once if its engine can take them, otherwise with its next tool
 * answer or turn. Words never approve or merge anything: only an answer to a decision does.
 */
export async function say(ctx: Ctx, jobId: string, taskId: string | null, messageId: string): Promise<void> {
  const { store } = ctx, m = store.must('message', messageId);
  // Everything that has to outlive a crash is written down in one go, before anything is waited for.
  const now = store.tx(() => (once(ctx, `said:${messageId}`) ? hand(ctx, store.must('job', jobId), taskId, m) : []));
  ctx.wake();
  if (!now.length) return;
  const more = await attachmentParts(ctx, m.attachments);
  await Promise.all(now.filter((l) => !l.stopping && !l.handedIn).map((l) => pass(ctx, l, m.id, m.text, more)));
}

/** Writes the words down for everybody who needs them. Returns the agents that can hear them now. */
function hand(ctx: Ctx, job: Job, taskId: string | null, m: Message): LiveRun[] {
  const { store } = ctx, bare = !m.intent && !m.attachments.length, note = m.intent === 'note' || (bare && isGoOn(m.text)), change = m.intent === 'change';
  const live = [...ctx.live.values()].filter((l) => l.run.jobId === job.id && l.run.kind !== 'review' && l.run.kind !== 'chat' && !l.stopping && !l.handedIn && (!taskId || l.run.taskId === taskId));
  const open = tasksOf(ctx, job.id).filter((t) => !isClosed(t) && (!taskId || t.id === taskId)), only = open.length === 1 ? open[0]! : null;
  if (bare && isThanks(m.text)) {
    const now = live.filter((l) => l.session?.steer);
    if (!now.length) mark(ctx, m, null);
    return now;
  }
  // With several tasks nobody can know which one was meant, so a question stays open until it is answered itself.
  if (!live.length && m.intent !== 'note' && only?.hold && ['question', 'stuck', 'paused'].includes(only.hold.kind)) { answer(ctx, only, m, note); return []; }

  if (job.state === 'planning' || (job.state === 'plan_ready' && change)) {
    const kind = job.state === 'planning' ? 'question' : 'plan', asked = live.length || m.intent === 'note' ? null : store.list('decision', `jobId = ? and status = 'open' order by id desc`, job.id).find((d) => !d.taskId && d.kind === kind);
    if (asked) settle(ctx, asked, m, kind === 'plan' ? 'changes' : 'text');
    if (!live.length) mark(ctx, m, 'next-turn');
    return live;
  }

  // What is being put on the branch right now can't be called back, and what waits for a yes is changed by saying no, or by asking for a change.
  const hears = open.filter((t) => (t.phase !== 'approving' || change) && !store.one(`select 1 from landing where taskId = ? and status = 'pushing'`, t.id));
  if (live.length || hears.length) {
    // Kept with every task it is about: a run may end before its agent has dealt with it, and others may not have begun.
    for (const t of open) tell(ctx, t.id, { ...words(m), ...(note || !hears.includes(t) ? { note: true as const } : {}) });
    if (!live.length) mark(ctx, m, 'next-turn');
    return live;
  }
  // Nobody is working on it, so it's a question about what was done. Written down first: somebody may be answering another one.
  store.planEffect(chatKey(m.id), 'chat', { jobId: job.id, messageId: m.id });
  return [];
}
const words = (m: Message) => ({ from: 'person' as const, text: m.text, ...(m.attachments.length ? { files: m.attachments } : {}) });

const chatKey = (messageId: string): string => `chat:${messageId}`;
/** Answers what people asked, one at a time for each job, also what was asked just before a crash. */
export function stepChats(ctx: Ctx): void {
  const seen = new Set<string>();
  for (const { key, doc } of ctx.store.all<{ key: string; doc: string }>(`select key, doc from effect where status = 'planned' and kind = 'chat' order by at, key`)) {
    const { jobId, messageId } = JSON.parse(doc) as { jobId: string; messageId: string }, op = opKey('chat', jobId);
    if (seen.has(jobId)) continue;
    seen.add(jobId);
    const since = ctx.store.must('message', messageId).createdAt, before = ctx.ops.has(op) ? [] : ctx.store.list('run', `jobId = ? and json_extract(doc, '$.kind') = 'chat' order by id desc limit 5`, jobId).filter((r) => (r.startedAt ?? '') >= since);
    const trouble = gaveUp(ctx, op, 3, messageId) ?? (keepsDying(before) ? 'Crewline stopped each time somebody tried.' : null);
    if (trouble) { ctx.store.finishEffect(key, null); mark(ctx, ctx.store.must('message', messageId), null); talk(ctx, ctx.store.must('job', jobId), null, CREWLINE, `Nobody could answer that. ${trouble}`); }
    else if (!tooSoon(ctx, op)) launch(ctx, 'chat', jobId, async (signal) => { await chat(ctx, jobId, messageId, signal); if (!signal.aborted && !ctx.stopping) ctx.store.finishEffect(key, null); }, messageId);
  }
}

export async function pass(ctx: Ctx, l: LiveRun, messageId: string | null, text: string, more: PromptPart[] = []): Promise<void> {
  if (await give(ctx, l, { messageId, text, more }) || !messageId || ctx.stopping) return;
  const m = ctx.store.must('message', messageId);
  if (m.delivery === 'queued') mark(ctx, m, 'next-turn');
}
function mark(ctx: Ctx, m: Message, delivery: Message['delivery']): void {
  const now = ctx.store.must('message', m.id), job = ctx.store.must('job', m.jobId);
  if (now.delivery !== delivery) ctx.store.commit({ type: 'message.delivery', text: 'A message is on its way', projectId: job.projectId, jobId: job.id, taskId: m.taskId }, (w) => w.set('message', now, { delivery }));
}

/** Words for a task that waits for a person are the answer it waits for. */
function answer(ctx: Ctx, task: Task, m: Message, note: boolean): void {
  const kind = task.hold!.kind;
  if (kind === 'paused') {
    moveTask(ctx, task.id, { type: 'released', to: 'same', byPerson: true }, { type: 'task.released', text: 'It carries on', actor: actorOf(ctx, m.from.id), feedback: [{ ...words(m), ...(note ? { note: true as const } : {}) }] });
  } else {
    if (m.attachments.length) tell(ctx, task.id, { from: 'person', text: `This goes with the answer: ${m.attachments.map((f) => f.name).join(', ')}`, files: m.attachments });
    const d = ctx.store.list('decision', `taskId = ? and status = 'open' order by id desc`, task.id).find((x) => x.kind === kind);
    if (d) settle(ctx, d, m, kind === 'stuck' ? 'hint' : 'text'); else tell(ctx, task.id, words(m));
  }
  mark(ctx, m, 'next-turn');
}
const settle = (ctx: Ctx, d: Decision, m: Message, option: string): void => { ctx.store.commit({ type: 'decision.answered', text: `Answered: ${d.title}`, actor: actorOf(ctx, m.from.id), projectId: d.projectId, jobId: d.jobId, taskId: d.taskId }, (w) => w.set('decision', d, { status: 'answered', answer: { option, text: m.text, by: m.from.id, at: ctx.store.now().toISOString() } })); };
