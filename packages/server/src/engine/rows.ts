import { move, type Move, type TaskEvent } from '@crewline/protocol';
import { SYSTEM, type Actor, type Store, type Writer } from '../store/store.ts';
import type { Ctx } from './context.ts';
import type { Agent, Decision, DecisionKind, Engine, Feedback, Job, Message, Project, Task } from './types.ts';

export const isClosed = (t: Pick<Task, 'phase'>): boolean => t.phase === 'done' || t.phase === 'dropped';
export const agentActor = (a: Pick<Agent, 'id' | 'name'>): Actor => ({ kind: 'agent', id: a.id, name: a.name });
export const personActor = (p: { id: string; name: string }): Actor => ({ kind: 'person', id: p.id, name: p.name });
export const where = (t: Task) => ({ projectId: t.projectId, jobId: t.jobId, taskId: t.id });

export type NewDecision = Pick<Decision, 'kind' | 'title' | 'detail' | 'options'> & Partial<Decision>;
export function raise(w: Writer, scope: { projectId: string; jobId?: string | null; taskId?: string | null }, d: NewDecision): Decision {
  return w.add('decision', { jobId: null, taskId: null, runId: null, candidateId: null, suggested: null, allowText: false, payload: null, ...scope, ...d, status: 'open', snoozedUntil: null, answer: null });
}

export interface MoveOptions {
  type: string; text: string | ((to: Move) => string); actor?: Actor;
  /** Other fields of the task, worked out from where it ended up. */
  patch?: Partial<Task> | ((to: Move, task: Task) => Partial<Task>);
  feedback?: Omit<Feedback, 'at'>[];
  /** The question to put to a person if this ends in a hold. */
  decision?: (task: Task) => NewDecision | null;
  also?: (w: Writer, task: Task) => void;
}

/** What to ask when a task is held and the caller had nothing more precise. Set by decisions.ts, which knows the words. */
let standard: (ctx: Ctx, task: Task) => NewDecision | null = () => null;
export const setStandardDecision = (fn: typeof standard): void => { standard = fn; };

const LEFT: Partial<Record<Task['phase'], string>> = { dropped: 'It was left out.', building: 'It went back to the agent.', proving: 'The checks changed, so they run again first.', approving: 'A person has to approve it first.' };
/**
 * The only way a task changes state: the pure transition, the row, the event and the decision in one transaction.
 * Throws IllegalMove when the task is no longer where the caller thought it was.
 */
export function moveTask(ctx: Ctx, id: string, event: TaskEvent, o: MoveOptions): Task {
  return ctx.store.tx(() => {
    const task = ctx.store.must('task', id), to = move(task, event), at = ctx.store.now().toISOString();
    return ctx.store.commit({ type: o.type, text: typeof o.text === 'string' ? o.text : o.text(to), actor: o.actor ?? SYSTEM, ...where(task) }, (w) => {
      const more = typeof o.patch === 'function' ? o.patch(to, task) : o.patch ?? {};
      const feedback = [...(more.feedback ?? task.feedback), ...(o.feedback ?? []).map((f) => ({ ...f, at }))];
      const closed = to.phase === 'done' || to.phase === 'dropped';
      const next = w.set('task', task, {
        ...more, phase: to.phase, counters: to.counters, candidateId: to.candidateId, feedback,
        hold: to.hold ? { ...to.hold, since: at } : null, ...(closed ? { doneAt: at } : {}),
      });
      // A question that didn't stop the work stays open while the work goes on. The one that did ends with the hold.
      const blocking = task.hold?.kind === 'question' ? decisionsFor(ctx, id, 'question')[0]?.id : null;
      for (const d of ctx.store.list('decision', `taskId = ? and status = 'open'`, id))
        if (closed || d.kind !== 'question' || d.id === blocking) w.set('decision', d, { status: 'expired' });
      // Nothing keeps a place in the queue once its task has left it.
      if (task.phase === 'landing' && to.phase !== 'landing')
        for (const l of ctx.store.list('landing', `taskId = ? and status not in ('landed', 'ejected')`, id)) w.set('landing', l, { status: 'ejected', reason: LEFT[to.phase] ?? 'It left the queue.' });
      if (to.hold) {
        const ask = o.decision?.(next) ?? standard(ctx, next);
        if (ask) raise(w, where(next), { candidateId: next.candidateId, ...ask });
      }
      o.also?.(w, next);
      return next;
    });
  });
}

/** Adds to what the builder will be told at its next turn. */
export function tell(ctx: Ctx, taskId: string, ...items: Omit<Feedback, 'at'>[]): void {
  const task = ctx.store.must('task', taskId), at = ctx.store.now().toISOString();
  ctx.store.commit({ type: 'task.told', text: 'Something was noted for the agent', ...where(task) }, (w) => w.set('task', task, { feedback: [...task.feedback, ...items.map((i) => ({ ...i, at }))] }));
}

export function setActivity(ctx: Ctx, taskId: string, activity: string): void {
  const task = ctx.store.get('task', taskId);
  if (!task || task.activity === activity) return;
  ctx.store.commit({ type: 'task.activity', text: activity, ...where(task) }, (w) => w.set('task', task, { activity, activityAt: ctx.store.now().toISOString() }));
}

export function addMessage(w: Writer, jobId: string, taskId: string | null, from: Message['from'], text: string): Message {
  return w.add('message', { jobId, taskId, from, text, attachments: [], delivery: null });
}
export const CREWLINE: Message['from'] = { kind: 'system', id: 'system', name: 'Crewline' };
export function talk(ctx: Ctx, job: Pick<Job, 'id' | 'projectId'>, taskId: string | null, from: Message['from'], text: string): void {
  ctx.store.commit({ type: 'job.message', text: `${from.name} wrote in the job`, actor: { kind: from.kind, id: from.id, name: from.name }, projectId: job.projectId, jobId: job.id, taskId }, (w) => addMessage(w, job.id, taskId, from, ctx.s.vault.redact(text)));
}

/** True the first time only, also across restarts. For things that must be said or done once. */
export function once(ctx: Ctx, key: string, doc: unknown = null): boolean {
  return ctx.store.tx(() => {
    if (ctx.store.planEffect(key, 'once', doc) !== 'new') return false;
    ctx.store.finishEffect(key, null);
    return true;
  });
}
export const wasDone = (ctx: Ctx, key: string): boolean => ctx.store.one<{ status: string }>('select status from effect where key = ?', key)?.status === 'done';

/** Found by the engine's name: how its row is numbered is for whoever makes it to know. */
export const engineRow = (store: Store, engine: string): Engine | null => store.list('engine').find((e) => e.engine === engine) ?? null;
export const tasksOf = (ctx: Ctx, jobId: string): Task[] => ctx.store.list('task', 'jobId = ? order by id', jobId);
export const decisionsFor = (ctx: Ctx, taskId: string, kind: DecisionKind): Decision[] => ctx.store.list('decision', `taskId = ? and json_extract(doc, '$.kind') = ? order by id desc`, taskId, kind);
export const settings = (ctx: Ctx) => ctx.store.list('settings')[0] ?? { maxRunning: 4, maxPerProject: 3, quietMinutes: 10, dailyBudgetUsd: null, instructions: '' };
/** Words the builder has not seen, in work it has already handed in. It hears them before that work goes any further, unless they are only good to know. */
export const unheard = (t: Pick<Task, 'phase' | 'feedback'>): boolean => ['proving', 'reviewing', 'approving', 'landing'].includes(t.phase) && t.feedback.some((f) => f.from === 'person' && !f.note);
/** Remembers which commit or candidate something was allowed for, so that it never counts for another one. */
export const isUndo = (ctx: Ctx, candidateId: string): boolean => wasDone(ctx, `undo:${candidateId}`);
export const targetOf = (project: Project, job: Pick<Job, 'baseBranch'>): string => job.baseBranch || project.defaultBranch;
