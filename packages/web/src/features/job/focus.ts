import { face, type Decision, type Job, type State, type Task } from '@crewline/protocol';
import type { JobTab } from '../../routes.ts';
import { isAside, openIn, runsOf, tasksOf } from '../../state/select.ts';

export interface Focus {
  /** Every task that still counts. When all were left out, those. */
  tasks: Task[];
  /** The one that Review, Work and Changes are about. */
  task: Task | null;
  /** What waits for a person about it, or about the whole job. */
  decision: Decision | null;
  /** Other things in this job that wait for a person. */
  others: Decision[];
}

/** What the page is about: the task somebody asked to see, else the one that needs a person, else the one where most is going on. */
export function focusOf(s: State, jobId: string, wanted: string | null, now: number): Focus {
  const all = tasksOf(s, jobId), live = all.filter((t) => t.phase !== 'dropped'), tasks = live.length ? live : all;
  const open = [...openIn(s, jobId)].sort((a, b) => Number(isAside(a, now)) - Number(isAside(b, now)));
  const asked = wanted ? tasks.find((t) => t.id === wanted) : undefined;
  const decision = asked ? open.find((d) => d.taskId === asked.id) ?? open.find((d) => !d.taskId) : open[0];
  const task = asked ?? tasks.find((t) => t.id === decision?.taskId) ?? busiest(tasks);
  return { tasks, task: task ?? null, decision: decision ?? null, others: open.filter((d) => d !== decision) };
}
const ORDER = { needs_you: 0, working: 1, waiting: 2, stopped: 3, done: 4 } as const;
function busiest(tasks: readonly Task[]): Task | undefined {
  const at = (t: Task): string => t.activityAt ?? t.doneAt ?? '';
  return [...tasks].sort((a, b) => ORDER[face(a)] - ORDER[face(b)] || (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0))[0];
}

/** A plan that says no more than the request itself has no use of its own. */
export const planMatters = (job: Job): boolean => !!job.plan && (job.state === 'plan_ready' || job.plan.tasks.length > 1 || job.plan.notDoing.length > 0 || job.plan.decisions.length > 0);

/** Only the tabs that have something in them. */
export function tabsOf(s: State, job: Job, tasks: readonly Task[]): JobTab[] {
  const handedIn = tasks.some((t) => t.candidateId), worked = tasks.length > 0 || runsOf(s, job.id).length > 0 || job.state === 'planning';
  return [...(handedIn ? ['review' as const] : []), ...(planMatters(job) ? ['plan' as const] : []), ...(worked ? ['work' as const] : []), ...(handedIn ? ['changes' as const] : []), 'talk'];
}

/** The tab that matters now. */
export function firstTab(tabs: readonly JobTab[], job: Job, f: Pick<Focus, 'decision' | 'task'>): JobTab {
  const has = (t: JobTab): JobTab | null => (tabs.includes(t) ? t : null), d = f.decision;
  const pick = d?.kind === 'plan' ? has('plan')
    : d?.kind === 'land' || d?.kind === 'dispute' || (!d && f.task && ['proving', 'reviewing', 'approving', 'landing', 'done'].includes(f.task.phase)) ? has('review')
      : job.state === 'plan_ready' ? has('plan') : has('work');
  return pick ?? has('review') ?? has('work') ?? 'talk';
}
