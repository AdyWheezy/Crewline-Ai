import type { Ctx } from './context.ts';
import { actorOf } from './decisions.ts';
import { moveTask } from './rows.ts';
import type { Decision, Task } from './types.ts';

/** What a person decided about finished work. Saying yes also settles what they said before. The transition refuses anything that isn't about the current candidate. */
export function apply(ctx: Ctx, task: Task, d: Decision): void {
  const { option, text, by } = d.answer!, actor = actorOf(ctx, by), at = ctx.store.now().toISOString();
  if (option === 'merge') moveTask(ctx, task.id, { type: 'person.approved', candidateId: d.candidateId ?? '' }, { type: 'task.approved_to_merge', text: `Approved “${task.title}”`, actor, patch: (_, t) => ({ activity: 'Waiting to be merged', activityAt: at, feedback: t.feedback.filter((f) => f.from !== 'person') }) });
  else if (option === 'drop') moveTask(ctx, task.id, { type: 'dropped' }, { type: 'task.dropped', text: `“${task.title}” was left out`, actor });
  else moveTask(ctx, task.id, { type: 'person.requested_changes' }, { type: 'task.changes_requested', text: `Asked for changes to “${task.title}”`, actor, feedback: [{ from: 'person', text: text || 'The person wants something changed, but did not say what. Ask them.' }] });
}
