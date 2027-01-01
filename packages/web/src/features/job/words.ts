import { checksState, face, FLAG_TEXT, isBlocking, isDoubt, type Candidate, type Decision, type EvidenceRow, type Finding, type Job, type Landing, type Project, type State, type Task } from '@crewline/protocol';
import { list } from '../../lib/format.ts';
import { count } from '../../lib/time.ts';
import { engineName, landingsByTask, resultsByTask, tasksOf } from '../../state/select.ts';
import { taskLine, undoing } from '../../state/say.ts';

export const personName = (s: State, id: string | null | undefined, meId: string | undefined): string => (id === meId ? 'you' : (id && s.member[id]?.name) || 'someone');
const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
/** "Atlas (Claude)": no agent is named without the engine behind it. */
export const agentWords = (s: State, id: string | null | undefined): string | null => { const a = id ? s.agent[id] : undefined; return a ? `${a.name} (${engineName(s, a.engine)})` : null; };

/** Who is on it: "Built by Atlas (Claude), reviewed by Quill (Codex)". */
export function crewLine(s: State, job: Job, tasks: readonly Task[]): string {
  const names = (ids: (string | null)[]): string => list([...new Set(ids)].map((id) => agentWords(s, id)).filter((x): x is string => !!x));
  const build = names(tasks.length ? tasks.map((t) => t.builderId) : [job.builderId]), review = names(tasks.map((t) => t.reviewerId ?? Object.values(s.review).findLast((r) => r.taskId === t.id)?.reviewerId ?? null)), done = tasks.some((t) => t.candidateId);
  return cap([build && (done ? `built by ${build}` : `${build} ${build.includes(' and ') ? 'build' : 'builds'} it`), review && (done ? `reviewed by ${review}` : `${review} ${review.includes(' and ') ? 'review' : 'reviews'} it`)].filter(Boolean).join(', '));
}

/** What a person should know before merging. None of these stops it. */
export function caveats(rows: readonly EvidenceRow[], candidate: Candidate, project: Project | undefined, s: State): string[] {
  const missing = rows.filter((r) => r.state !== 'shown').length;
  const failed = Object.values(s.check_result).filter((r) => r.taskId === candidate.taskId && r.treeSha === candidate.treeSha && (r.status === 'fail' || r.status === 'timeout') && !project?.checks.find((c) => c.id === r.checkId)?.required).map((r) => r.name);
  return [missing ? (rows.length === 1 ? "What you asked for isn't shown to work" : missing === rows.length ? `None of the ${rows.length} things you asked for is shown to work` : `${missing} of the ${rows.length} things you asked for ${missing === 1 ? "isn't" : "aren't"} shown to work`) : '',
    failed.length ? `${list([...new Set(failed)])} failed, but isn't required` : ''].filter(Boolean);
}
export const flagWords = (c: Candidate): string[] => c.flags.map((f) => FLAG_TEXT[f]);
/** Which files a flag is about. Not for the size, where naming them says nothing. */
export const flagFiles = (c: Candidate, flag: Candidate['flags'][number]): string[] => (flag === 'large' ? [] : c.flagged?.[flag] ?? []);

/** What a reviewer said, in one sentence that agrees with why the work waits. */
export function remarks(findings: readonly Finding[]): string {
  if (!findings.length) return 'Nothing to remark on.';
  const stop = findings.filter((f) => isBlocking(f) && !f.waivedBy).length, judge = findings.filter(isDoubt).length;
  const rest = [stop && `${stop} in the way of merging`, judge && (findings.length === 1 ? 'for you to judge' : `${judge} for you to judge`)].filter(Boolean);
  return `${count(findings.length, 'remark')}, ${rest.length ? rest.join(', ') : 'none in the way of merging'}.`;
}

/** What stands between a task and a merge, one line for each thing. */
export function standsInTheWay(s: State, task: Task, candidate: Candidate | null, project: Project | undefined): string[] {
  const out: string[] = [], checks = candidate && project ? checksState(candidate, project.checks, resultsByTask(s)[task.id] ?? []) : null;
  if (checks?.failed.length) out.push(`${list(checks.failed.map((r) => r.name))} ${checks.state === 'unrunnable' ? "couldn't run" : 'failed'}`);
  if (checks?.state === 'pending' && task.phase === 'proving') out.push('The checks are still running');
  const review = candidate ? Object.values(s.review).filter((r) => r.candidateId === candidate.id).sort((a, b) => b.round - a.round)[0] : undefined;
  const open = review?.findings.filter((f) => isBlocking(f) && !f.waivedBy).length ?? 0;
  if (open) out.push(`${review!.reviewerName} found ${count(open, 'problem')}`);
  if (task.phase === 'reviewing') out.push(`${review?.reviewerName ?? s.agent[task.reviewerId ?? '']?.name ?? 'The reviewer'} is still reviewing it`);
  return out;
}

export interface Told { title: string; about: string | null; landing?: Landing }
const SINCE = { done: ', and undone since', going: ', and being undone' };
/** The state of a task's merge, for the bar at the bottom. */
export function mergeState(s: State, task: Task, now: number, meId: string | undefined): Told | null {
  const all = landingsByTask(s)[task.id] ?? [], last = all.at(-1), target = last?.target ?? s.project[task.projectId]?.defaultBranch ?? 'main';
  if (task.phase === 'done') {
    const landing = all.findLast((l) => l.status === 'landed'), back = undoing(s, landing);
    const by = landing ? (landing.approvedBy ? `${cap(personName(s, landing.approvedBy, meId))} approved it.` : `Merged on its own: ${landing.rule.charAt(0).toLowerCase()}${landing.rule.slice(1)}.`) : null;
    return { title: `Merged into ${target}${back ? SINCE[back] : ''}`, about: by, landing };
  }
  if (task.phase !== 'landing' || task.hold) return null;
  if (last?.status === 'pr_open') return { title: 'The pull request is open', about: 'It counts as merged once it is merged there.', landing: last };
  const doing = !last || last.status === 'queued' ? 'Waiting for its turn. One thing merges at a time.' : last.status === 'combining' || last.status === 'proving' ? `Checking it together with the latest ${target}.` : `Putting it on ${target}.`;
  return { title: `Merging into ${target}`, about: s.project[task.projectId]?.frozenReason ? `Merging is stopped for this project. ${s.project[task.projectId]!.frozenReason}` : doing, landing: last };
}

/** "Ready to merge", "Being built": a few words for a list of tasks. */
export const taskState = (task: Task, now: number): string => (face(task) === 'needs_you' && !task.hold ? 'Ready to merge' : taskLine(task, now));

/** A decision that was made, as one line in the talk. */
export function decidedLine(s: State, d: Decision, meId: string | undefined): string {
  if (d.status === 'expired' || !d.answer) return `No longer needed: ${d.title}`;
  const who = cap(personName(s, d.answer.by, meId)), o = d.answer.option, task = d.taskId ? s.task[d.taskId] : undefined, one = !task || tasksOf(s, task.jobId).length < 2, name = one ? 'it' : `“${task.title}”`;
  const label = d.options.find((x) => x.id === o)?.label;
  if (o === 'drop') return d.kind === 'plan' ? `${who} cancelled the job` : `${who} left ${name} out`;
  if (d.kind === 'land') return o === 'merge' ? `${who} approved ${one ? 'the merge' : `merging ${name}`}` : `${who} asked for changes`;
  if (d.kind === 'plan') return o === 'start' ? `${who} started the work` : `${who} asked for changes to the plan`;
  if (d.kind === 'permission') return o === 'deny' ? `${who} didn't allow it: ${d.payload?.command ?? d.title}` : `${who} allowed it${o === 'allow_task' ? ' for this task' : ' once'}: ${d.payload?.command ?? d.title}`;
  return label ? `${d.title} ${who} chose “${label}”` : `${d.title} ${who} answered`;
}
