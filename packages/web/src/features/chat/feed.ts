import type { Decision, Job, Message, Phase, Run, State, Step, Task } from '@crewline/protocol';
import { face } from '@crewline/protocol';
import { routine } from '../job/work/logLines.ts';

/** One thing in a project's chat. Everything here is something that happened: a request, words, work going on, or a question for a person. */
export type FeedItem =
  | { kind: 'ask'; key: string; at: string; jobId: string; /** Show the job's tasks under it, because no planner wrote about them. */ tasks: boolean }
  | { kind: 'message'; key: string; at: string; jobId: string; id: string; tasks: boolean }
  | { kind: 'run'; key: string; at: string; jobId: string; id: string }
  | { kind: 'decision'; key: string; at: string; jobId: string | null; id: string };

const isPlanWords = (m: Message): boolean => m.from.kind === 'agent' && m.taskId === null;

/** A project's chat, oldest first. Pure, so it can be tested without a screen. */
export function feedOf(s: Pick<State, 'job' | 'message' | 'run' | 'decision' | 'task'>, projectId: string): FeedItem[] {
  const jobs = new Map<string, Job>();
  for (const j of Object.values(s.job)) if (j.projectId === projectId) jobs.set(j.id, j);
  const hasTasks = new Set<string>();
  for (const t of Object.values(s.task)) if (t.phase !== 'dropped') hasTasks.add(t.jobId);
  // An answer in words is also kept as a message. It belongs to its decision, so it is shown once.
  const answers = new Set<string>();
  for (const d of Object.values(s.decision)) if (d.answer?.text?.trim()) answers.add(`${d.jobId}\n${d.answer.text.trim()}`);
  const said: Message[] = Object.values(s.message).filter((m) => {
    const job = jobs.get(m.jobId);
    return !!job && !(m.from.kind === 'person' && (m.text.trim() === job.ask.trim() || (m.delivery === null && answers.has(`${m.jobId}\n${m.text.trim()}`))));
  }).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
  const planned = new Map<string, string>();
  for (const m of said) if (isPlanWords(m) && !planned.has(m.jobId) && (jobs.get(m.jobId)!.plan || hasTasks.has(m.jobId))) planned.set(m.jobId, m.id);

  const out: FeedItem[] = [];
  for (const j of jobs.values()) out.push({ kind: 'ask', key: `a${j.id}`, at: j.createdAt, jobId: j.id, tasks: !planned.has(j.id) && (hasTasks.has(j.id) || !!j.plan) });
  for (const m of said) out.push({ kind: 'message', key: `m${m.id}`, at: m.createdAt, jobId: m.jobId, id: m.id, tasks: planned.get(m.jobId) === m.id });
  for (const r of Object.values(s.run)) if (jobs.has(r.jobId) && isLive(r)) out.push({ kind: 'run', key: `r${r.id}`, at: r.startedAt ?? r.createdAt, jobId: r.jobId, id: r.id });
  for (const d of Object.values(s.decision)) if (d.projectId === projectId && d.status !== 'expired' && (!d.jobId || jobs.has(d.jobId))) out.push({ kind: 'decision', key: `d${d.id}`, at: d.createdAt, jobId: d.jobId, id: d.id });
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : 1));
}
export const isLive = (r: Pick<Run, 'status'>): boolean => r.status === 'running' || r.status === 'starting';

/** The seven steps a task goes through, as the bar draws them. */
export const STEPS: readonly Phase[] = ['ready', 'building', 'proving', 'reviewing', 'approving', 'landing', 'done'];
/** How many steps are behind a task, and whether the one it is on waits for a person. */
export function stepOf(task: Pick<Task, 'phase' | 'hold'>): { at: number; held: boolean } {
  return { at: task.phase === 'done' ? STEPS.length : Math.max(0, STEPS.indexOf(task.phase)), held: face(task) === 'needs_you' };
}
const WORD: Record<Phase, string> = { draft: 'planned', ready: 'ready', building: 'building', proving: 'proving', reviewing: 'reviewing', approving: 'ready to merge', landing: 'merging', done: 'merged', dropped: 'left out' };
/** One or two words for where a task is. */
export function stepWord(task: Pick<Task, 'phase' | 'hold' | 'counters'>): string {
  if (task.phase === 'done' || task.phase === 'dropped') return WORD[task.phase];
  if (task.hold) return task.hold.kind === 'paused' ? 'paused' : task.hold.kind === 'limit' ? 'waiting for a limit' : 'needs you';
  if (task.phase === 'approving') return 'needs you';
  return task.phase === 'building' && task.counters.attempts > 1 ? `building, attempt ${task.counters.attempts}` : WORD[task.phase];
}
const DOING: Record<Run['kind'], string> = { plan: 'planning', build: 'building', review: 'reviewing', chat: 'answering' };
export const runWord = (r: Pick<Run, 'kind'>): string => DOING[r.kind];

/** What each agent is busy with right now: its run, or the open question it asked. */
export function busyWith(s: Pick<State, 'run' | 'decision' | 'task'>): Map<string, { run: Run | null; asking: Decision | null }> {
  const out = new Map<string, { run: Run | null; asking: Decision | null }>();
  for (const r of Object.values(s.run)) if (isLive(r)) out.set(r.agentId, { run: r, asking: null });
  for (const d of Object.values(s.decision)) {
    if (d.status !== 'open' || (d.kind !== 'question' && d.kind !== 'permission')) continue;
    const who = (d.runId && s.run[d.runId]?.agentId) || (d.taskId && s.task[d.taskId]?.builderId) || null;
    if (who) out.set(who, { run: out.get(who)?.run ?? null, asking: d });
  }
  return out;
}

export interface TermLine { key: string; look: 'say' | 'run' | 'ok' | 'bad' | 'dim' | ''; text: string }
const VERB: Record<NonNullable<Step['tool']>, string> = { read: 'read', edit: 'edit', search: 'search', execute: '', fetch: 'open', mcp: 'use', subagent: 'ask', other: 'use' };
const bare = (title: string): string => title.replace(/^(Read|Edit|Write|Run|Search|Fetch)(ing)?:? (?=\S)/, '');
/** The last lines of what an agent did, the way a terminal would show them. Only what the agent really said and ran. */
export function termLines(steps: readonly Step[], writing: string, rows: number): TermLine[] {
  const out: TermLine[] = [];
  for (const s of steps.slice(-rows * 3)) {
    if (s.kind === 'reasoning' || s.kind === 'plan' || routine(s)) continue;
    if (s.kind === 'tool') {
      const what = bare(s.title), bad = s.status === 'failed' || s.status === 'denied';
      if (s.tool === 'execute') out.push({ key: `s${s.n}`, look: bad ? 'bad' : s.status === 'ok' ? 'ok' : 'run', text: `${bad ? '✕' : s.status === 'ok' ? '✓' : '›'} ${what}` });
      else out.push({ key: `s${s.n}`, look: bad ? 'bad' : s.tool === 'edit' ? '' : 'dim', text: `${VERB[s.tool ?? 'other']} ${what}${bad ? ' ✕' : ''}` });
      continue;
    }
    const words = (s.body || s.title).split('\n').map((l) => l.trim()).filter(Boolean);
    words.slice(-2).forEach((text, i) => out.push({ key: `s${s.n}.${i}`, look: s.kind === 'notice' ? 'dim' : 'say', text }));
  }
  const now = writing.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
  if (now) out.push({ key: 'now', look: 'say', text: now });
  return out.slice(-rows);
}

export interface Wire { key: string; from: string; to: string; held: boolean }
/** The row on the map a run belongs to: its task, or the job itself while that is still being planned. */
export const rowOf = (r: Pick<Run, 'taskId' | 'jobId'>): string => r.taskId ?? `job:${r.jobId}`;
/** Which agent is joined to which task. A solid line is an agent working; a dashed one is work that waits for a person. */
export function wiresOf(s: Pick<State, 'run' | 'decision' | 'task' | 'agent'>): Wire[] {
  const out: Wire[] = [], joined = new Set<string>();
  for (const [agentId, b] of busyWith(s)) if (b.run) { const key = `${agentId}>${rowOf(b.run)}`; joined.add(key); out.push({ key, from: agentId, to: rowOf(b.run), held: false }); }
  for (const t of Object.values(s.task)) {
    const key = `${t.builderId}>${t.id}`;
    if (face(t) === 'needs_you' && s.agent[t.builderId] && !joined.has(key)) out.push({ key, from: t.builderId, to: t.id, held: true });
  }
  return out;
}
