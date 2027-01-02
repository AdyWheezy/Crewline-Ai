import { FLAG_TEXT, face, reach, type Decision, type DecisionKind, type Job, type Landing, type Phase, type State, type Task } from '@crewline/protocol';
import { ago, count, span, until } from '../lib/time.ts';
import { firstLine } from '../lib/format.ts';
import { isSending } from './guess.ts';
import { isAside, landingsByTask, openIn, settings, tasksOf } from './select.ts';

/** How a strand ends. The shape says it as well as the colour. */
export type End = 'none' | 'you' | 'fail' | 'queued' | 'stop' | 'main';
export interface Stroke { at: number; end: End }

export function strokeOf(task: Pick<Task, 'phase' | 'hold' | 'counters'>): Stroke {
  if (task.phase === 'done') return { at: 4, end: 'main' };
  const at = reach(task), f = face(task);
  if (f === 'needs_you') return { at, end: 'you' };
  if (f === 'stopped') return { at, end: 'stop' };
  if (task.phase === 'draft' || task.phase === 'ready') return { at: 0, end: 'queued' };
  // Sent back by a check or by a merge that didn't work: drawn where it broke, until the repair is handed in.
  if (task.phase === 'building' && task.counters.ejects) return { at: 3.5, end: 'fail' };
  if (task.phase === 'building' && task.counters.repairs) return { at: 2.3, end: 'fail' };
  return { at, end: 'none' };
}
/** One stroke for each task. Before there are tasks, one for the plan. */
export function strokesOf(job: Pick<Job, 'state' | 'paused'>, tasks: readonly Task[], asking: boolean): Stroke[] {
  const live = tasks.filter((t) => t.phase !== 'dropped');
  if (live.length) return live.map(strokeOf);
  if (job.state === 'done') return [{ at: 4, end: 'main' }];
  if (job.state === 'dropped') return [{ at: 0.5, end: 'stop' }];
  if (job.state === 'plan_ready') return [{ at: 1, end: 'you' }];
  return [{ at: 0.5, end: asking ? 'you' : job.paused ? 'stop' : 'none' }];
}

/** The word on the yellow button. Opening is not deciding: none of these does anything by itself. */
export const VERB: Record<DecisionKind, string> = {
  plan: 'Decide', question: 'Answer', permission: 'Allow', land: 'Decide', budget: 'Decide', stuck: 'Unblock', dispute: 'Decide', environment: 'Unblock', check: 'Decide', frozen: 'Unblock',
};
/** These can be settled from the list. The others need the plan or the evidence on screen first. */
const SIMPLE: readonly DecisionKind[] = ['question', 'permission', 'budget', 'environment', 'check', 'frozen'];
export const isSimple = (d: Pick<Decision, 'kind'>): boolean => SIMPLE.includes(d.kind);

/** Why it needs you, in one sentence. */
export function decisionLine(s: State, d: Decision): string {
  const task = d.taskId ? s.task[d.taskId] : undefined, single = !d.jobId || tasksOf(s, d.jobId).filter((t) => t.phase !== 'dropped').length < 2;
  if (d.kind === 'land') {
    const flag = d.candidateId ? s.candidate[d.candidateId]?.flags[0] : undefined;
    return `${single || !task ? 'Ready to merge' : `“${firstLine(task.title, 80)}” is ready to merge`}${flag ? `. ${FLAG_TEXT[flag]}` : ''}`;
  }
  if (['stuck', 'environment', 'budget'].includes(d.kind) && task?.hold) return `${single || !task ? '' : `“${firstLine(task.title, 60)}” needs help. `}${firstLine(task.hold.reason, 160).replace(/\.$/, '')}`;
  // The job's own name is already in the row, so the plan says what is in it.
  if (d.kind === 'plan') { const n = d.jobId ? s.job[d.jobId]?.plan?.tasks.length ?? 0 : 0; return `The plan is ready${n > 1 ? `: ${count(n, 'task')}` : ''}`; }
  return d.title || firstLine(d.detail, 140);
}

const DOING: Record<Phase, string> = {
  draft: 'Waiting for the plan', ready: 'Waiting for a free agent', building: 'Being built', proving: 'Checks are running', reviewing: 'Being reviewed', approving: 'Ready to merge',
  landing: 'Merging', done: 'Merged', dropped: 'Stopped',
};
/** What is happening with one task, from the latest real event. */
export function taskLine(task: Task, now: number): string {
  if (task.hold?.kind === 'limit') return task.hold.until ? `Waiting for a usage limit to reset ${until(task.hold.until, now)}` : 'Waiting for a usage limit to reset';
  if (task.hold?.kind === 'paused') return 'Paused';
  if (task.hold) return task.hold.reason;
  if (task.phase === 'ready' && task.dependsOn.length) return task.activity ?? 'Waiting for another task to merge';
  return face(task) === 'working' && task.activity ? task.activity : DOING[task.phase];
}
export interface JobLine { text: string; /** Nothing real has happened for a while. */ quiet: boolean }
/** One sentence for a job in a list. */
export function jobLine(s: State, job: Job, now: number, meId?: string): JobLine {
  const say = (text: string, quiet = false): JobLine => ({ text, quiet });
  if (isSending(job)) return say('Sending');
  const tasks = tasksOf(s, job.id).filter((t) => t.phase !== 'dropped');
  if (job.state === 'done') return say(mergedLine(s, job, tasks, meId));
  if (job.state === 'dropped') return say('Stopped');
  if (job.paused) return say('Paused');
  const open = openIn(s, job.id), asks = open.find((d) => !isAside(d, now));
  if (asks) return say(decisionLine(s, asks));
  if (open.length && !tasks.some((t) => face(t) === 'working')) return say('Set aside, waiting for you');
  if (!tasks.length) return say(job.state === 'plan_ready' ? 'The plan is ready' : 'Working out a plan');
  const working = tasks.filter((t) => face(t) === 'working').sort((a, b) => ((a.activityAt ?? '') < (b.activityAt ?? '') ? 1 : -1));
  const lead = working[0];
  if (!lead) return say(taskLine(tasks.find((t) => face(t) === 'waiting') ?? tasks[0]!, now));
  const part = tasks.length === 1 ? '' : partLine(tasks);
  const silent = lead.activityAt ? now - Date.parse(lead.activityAt) : 0;
  if (silent > (settings(s)?.quietMinutes ?? 10) * 60_000) return say(`Quiet for ${count(Math.floor(silent / 60_000), 'minute')}. Last: ${taskLine(lead, now)}${part}`, true);
  return say(taskLine(lead, now) + part);
}
const lowerFirst = (t: string): string => (/^(I|[A-Z][a-z]+ (is|has|was)|[A-Z]{2})\b/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1));
function partLine(tasks: readonly Task[]): string {
  const merged = tasks.filter((t) => t.phase === 'done').length, started = tasks.filter((t) => t.phase !== 'draft' && t.phase !== 'ready').length;
  return merged ? `. ${merged} of ${tasks.length} tasks merged` : `. ${started} of ${tasks.length} tasks started`;
}

/** What merged, and who or what allowed it. */
export function mergedLine(s: State, job: Job, tasks: readonly Task[], meId?: string): string {
  const landed = tasks.flatMap((t) => (landingsByTask(s)[t.id] ?? []).filter((l) => l.status === 'landed'));
  let added = 0, removed = 0;
  for (const l of landed) { const c = s.candidate[l.candidateId]; added += c?.added ?? 0; removed += c?.removed ?? 0; }
  const size = [tasks.length > 1 ? count(tasks.length, 'task') : null, added || removed ? `+${added} −${removed}` : null].filter(Boolean).join(', ');
  const why = whyMerged(s, landed, meId);
  return [size, why].filter(Boolean).join('. ') || job.summary || 'Finished';
}
const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
/** How far undoing a merge is. Null while nobody asked for it, and also when that job was stopped, because then the work is still in. */
export function undoing(s: State, l: Pick<Landing, 'revertedBy'> | undefined): 'going' | 'done' | null {
  if (!l?.revertedBy) return null;
  const state = s.job[l.revertedBy]?.state;
  return state === 'dropped' ? null : !state || state === 'done' ? 'done' : 'going';
}
function whyMerged(s: State, landed: readonly Landing[], meId?: string): string {
  if (!landed.length) return '';
  const back = landed.map((l) => undoing(s, l)).filter((b) => b), gone = back.filter((b) => b === 'done').length, some = (n: number): string => (landed.length > 1 && n < landed.length ? `${n} of ${landed.length} ` : '');
  if (back.length) return cap(gone ? `${some(gone)}undone since` : `${some(back.length)}being undone`);
  const by = [...new Set(landed.map((l) => l.approvedBy))];
  if (by.length === 1 && by[0]) return `${by[0] === meId ? 'You' : s.member[by[0]]?.name ?? 'Someone'} approved it`;
  if (by.some(Boolean)) return 'Partly on its own';
  return landed[0]!.rule ? `Merged on its own: ${lowerFirst(landed[0]!.rule)}` : 'Merged on its own';
}

/** The words a person sees for a job, worked out from its parts. */
export type JobFace = 'needs_you' | 'working' | 'waiting' | 'paused' | 'done' | 'stopped';
const JOB_FACE: Record<JobFace, string> = { needs_you: 'Needs you', working: 'Working', waiting: 'Waiting', paused: 'Paused', done: 'Merged', stopped: 'Stopped' };
/** Somebody who may only look isn't the one a job waits for. */
export const faceWord = (face: JobFace, can: boolean): string => (face === 'needs_you' && !can ? 'Needs a decision' : JOB_FACE[face]);
export function jobFace(s: State, job: Job): JobFace {
  if (job.state === 'done') return 'done';
  if (job.state === 'dropped') return 'stopped';
  if (openIn(s, job.id).length) return 'needs_you';
  if (job.paused) return 'paused';
  const tasks = tasksOf(s, job.id);
  return !tasks.length || tasks.some((t) => face(t) === 'working') ? 'working' : 'waiting';
}
export const jobKey = (s: State, job: Job): string => (isSending(job) ? '' : `${s.project[job.projectId]?.key ?? 'JOB'}-${job.num}`);
export const spent = (job: Job, now: number): string => { const ms = (job.doneAt ? Date.parse(job.doneAt) : now) - Date.parse(job.createdAt); return ms < 60_000 && !job.doneAt ? 'now' : span(ms); };
export { ago };
