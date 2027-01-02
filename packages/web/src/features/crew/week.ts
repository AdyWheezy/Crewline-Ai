import type { Agent, State, Task, UsageReport } from '@crewline/protocol';
import { count } from '../../lib/time.ts';

const WEEK = 7 * 86_400_000;
/** What came of someone's last seven days, in a few words. Merges are read from the tasks, the rest from the usage report. */
export function weekWords(s: State, agent: Agent, report: UsageReport | undefined, now: number): string {
  const since = now - WEEK, recent = (at: string | null): boolean => !!at && Date.parse(at) >= since;
  const said: (string | null)[] = [], some = (n: number, one: string, many?: string): string | null => (n ? count(n, one, many) : null);
  if (agent.role === 'builder') {
    // Taking something back out is Crewline's own work, whoever it is filed under.
    const undoing = new Set(Object.values(s.landing).map((l) => l.revertedBy));
    const mine = Object.values(s.task).filter((t: Task) => t.builderId === agent.id && !undoing.has(t.jobId));
    const merged = mine.filter((t) => t.phase === 'done' && recent(t.doneAt)).length, stopped = mine.filter((t) => t.phase === 'dropped' && recent(t.updatedAt)).length;
    const back = mine.filter((t) => t.counters.reviews + t.counters.repairs > 0 && (recent(t.doneAt) || (t.phase !== 'done' && t.phase !== 'dropped'))).length;
    said.push(merged ? `${merged} merged` : null, back ? `${back} sent back` : null, stopped ? `${stopped} stopped` : null);
  } else if (agent.role === 'reviewer') {
    const mine = report?.pairs.filter((p) => p.reviewer === agent.name) ?? [], sum = (f: 'reviews' | 'findings'): number => mine.reduce((n, p) => n + p[f], 0);
    said.push(some(sum('reviews'), 'review'), some(sum('findings'), 'finding'));
  }
  const words = said.filter(Boolean).join(', ');
  if (words) return words;
  const runs = report?.byAgent.find((l) => l.key === agent.id)?.runs ?? 0;
  return runs ? (agent.role === 'planner' ? count(runs, 'plan') : `Worked ${count(runs, 'time')}`) : report ? 'Nothing yet' : '';
}
