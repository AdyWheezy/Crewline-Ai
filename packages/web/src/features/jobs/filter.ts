import type { Job, State } from '@crewline/protocol';
import { score } from '../../lib/match.ts';
import { jobFace, jobKey, type JobFace } from '../../state/say.ts';

export const FILTERS = [
  { value: 'all', label: 'All' }, { value: 'open', label: 'Open' }, { value: 'needs_you', label: 'Needs you' }, { value: 'done', label: 'Merged' }, { value: 'stopped', label: 'Stopped' },
] as const;
export type Filter = (typeof FILTERS)[number]['value'];
export const asFilter = (v: string | null): Filter => FILTERS.find((f) => f.value === v)?.value ?? 'all';

const fits = (face: JobFace, f: Filter): boolean => f === 'all' || (f === 'open' ? face !== 'done' && face !== 'stopped' : f === face);
/** Newest first. Words are looked for in the name, the number and what was asked. */
export function pickJobs(s: State, o: { filter: Filter; projectId: string | null; ownerId: string | null; q: string }): Job[] {
  return Object.values(s.job)
    .filter((j) => (!o.projectId || j.projectId === o.projectId) && (!o.ownerId || j.ownerId === o.ownerId) && !s.project[j.projectId]?.archivedAt && fits(jobFace(s, j), o.filter) && (!o.q || score(o.q, `${j.title} ${jobKey(s, j)} ${j.ask}`) > 0))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
export const countJobs = (s: State, f: Filter, projectId: string | null): number => pickJobs(s, { filter: f, projectId, ownerId: null, q: '' }).length;
