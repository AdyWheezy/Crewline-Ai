import { face, type Agent, type CheckResult, type Decision, type Engine, type Job, type Landing, type Project, type Run, type Settings, type State, type Task } from '@crewline/protocol';

/** Remembers the last answer, and gives it back while the tables it read are the same objects. */
export function memo<A extends unknown[], T>(read: (s: State) => readonly [...A], make: (...parts: A) => T): (s: State) => T {
  let last: readonly [...A] | undefined, out: T;
  return (s) => {
    const next = read(s);
    if (!last || next.some((x, i) => x !== last![i])) { out = make(...next); last = next; }
    return out;
  };
}
/** Groups rows by a key. A group whose rows didn't change stays the same array, so whoever shows it doesn't redraw. */
export function grouped<R extends { id: string }>(table: (s: State) => Record<string, R>, key: (r: R) => string | null, order: (a: R, b: R) => number): (s: State) => Record<string, R[]> {
  let had: Record<string, R[]> = {};
  return memo((s) => [table(s)] as const, (rows) => {
    const next: Record<string, R[]> = {};
    for (const r of Object.values(rows)) { const k = key(r); if (k) (next[k] ??= []).push(r); }
    for (const k in next) {
      const list = next[k]!.sort(order), old = had[k];
      if (old && old.length === list.length && old.every((r, i) => r === list[i])) next[k] = old;
    }
    return (had = next);
  });
}
const byNum = (a: { num: number }, b: { num: number }): number => a.num - b.num;
const oldest = (a: { createdAt: string }, b: { createdAt: string }): number => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
const NONE: never[] = [];

export const tasksByJob = grouped<Task>((s) => s.task, (t) => t.jobId, byNum);
export const runsByJob = grouped<Run>((s) => s.run, (r) => r.jobId, oldest);
export const landingsByTask = grouped<Landing>((s) => s.landing, (l) => l.taskId, oldest);
export const resultsByTask = grouped<CheckResult>((s) => s.check_result, (r) => r.taskId, oldest);
export const tasksOf = (s: State, jobId: string): Task[] => tasksByJob(s)[jobId] ?? NONE;
export const runsOf = (s: State, jobId: string): Run[] => runsByJob(s)[jobId] ?? NONE;
const openByJob = grouped<Decision>((s) => s.decision, (d) => (d.status === 'open' ? d.jobId : null), oldest);
/** Everything in a job that waits for a person, set aside or not. */
export const openIn = (s: State, jobId: string): Decision[] => openByJob(s)[jobId] ?? NONE;

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);
export const projects = memo((s) => [s.project] as const, (p): Project[] => Object.values(p).filter((x) => !x.archivedAt).sort(byName));
export const crew = memo((s) => [s.agent] as const, (a): Agent[] => Object.values(a).filter((x) => !x.archivedAt).sort(byName));
export const settings = memo((s) => [s.settings] as const, (t): Settings | null => Object.values(t)[0] ?? null);
export const engineOf = (s: State, id: string): Engine | undefined => s.engine[id] ?? Object.values(s.engine).find((e) => e.engine === id);
/** "Claude", "Codex": the engine's own name, or its id when it's gone. */
export const engineName = (s: State, id: string): string => engineOf(s, id)?.label ?? id;
/** The runs that hold an agent right now. */
export const activeRuns = memo((s) => [s.run] as const, (r): Run[] => Object.values(r).filter((x) => x.status === 'running' || x.status === 'starting'));

export const isAside = (d: Decision, now: number): boolean => !!d.snoozedUntil && Date.parse(d.snoozedUntil) > now;

export interface NowLists {
  /** Decisions, most useful first. `mine` and `anyone` only differ when a team shares the server. */
  mine: string[]; anyone: string[]; aside: string[];
  /** Job ids. */
  moving: string[]; merged: string[]; lately: string[];
}

/** How much other work can't go on until this is decided. */
function holdsUp(d: Decision, s: State): number {
  if (d.kind === 'frozen') return Object.values(s.task).filter((t) => t.projectId === d.projectId && face(t) !== 'done' && face(t) !== 'stopped').length + 1;
  if (!d.jobId) return 0;
  const tasks = tasksOf(s, d.jobId);
  if (!d.taskId) return Math.max(1, tasks.length);
  const seen = new Set([d.taskId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const t of tasks) if (!seen.has(t.id) && t.dependsOn.some((x) => seen.has(x))) { seen.add(t.id); grew = true; }
  }
  return seen.size;
}

export function nowLists(s: State, opts: { projectId: string | null; meId: string | null; team: boolean; since: string | null; now: number }): NowLists {
  const here = (r: { projectId: string }): boolean => (!opts.projectId || r.projectId === opts.projectId) && !s.project[r.projectId]?.archivedAt;
  const open = Object.values(s.decision).filter((d) => d.status === 'open' && here(d));
  const weight = new Map(open.map((d) => [d.id, holdsUp(d, s)]));
  open.sort((a, b) => weight.get(b.id)! - weight.get(a.id)! || oldest(a, b));
  const shown = open.filter((d) => !isAside(d, opts.now));
  const isMine = (d: Decision): boolean => !opts.team || !d.jobId || s.job[d.jobId]?.ownerId === opts.meId;
  const asking = new Set(shown.map((d) => d.jobId));
  const jobs = Object.values(s.job).filter(here);
  const latest = (j: Job): string => j.doneAt ?? j.updatedAt;
  const done = jobs.filter((j) => j.state === 'done').sort((a, b) => (latest(a) < latest(b) ? 1 : -1));
  const merged = done.filter((j) => opts.since && latest(j) > opts.since);
  return {
    mine: shown.filter(isMine).map((d) => d.id), anyone: shown.filter((d) => !isMine(d)).map((d) => d.id),
    aside: open.filter((d) => isAside(d, opts.now)).map((d) => d.id),
    // Newest first, by when it was asked for: that never changes, so rows don't jump about while agents work.
    moving: jobs.filter((j) => j.state !== 'done' && j.state !== 'dropped' && !asking.has(j.id)).sort((a, b) => oldest(b, a)).map((j) => j.id),
    merged: merged.map((j) => j.id),
    lately: merged.length ? [] : done.slice(0, 5).map((j) => j.id),
  };
}
export const needsCount = (s: State, now: number): number => Object.values(s.decision).filter((d) => d.status === 'open' && !isAside(d, now) && !s.project[d.projectId]?.archivedAt).length;
