import type { Change } from '@crewline/protocol';
import { useState } from 'react';
import { call, sayError } from '../../lib/api.ts';
import { app, put } from '../../state/store.ts';
import type { Filter } from './filter.ts';

const PAGE = 50;
/** Finished jobs that are too old to come with the page. Asked for a page at a time, and kept until it is closed. */
export function useOlder(projectId: string | null, filter: Filter): { more: boolean; busy: boolean; error: string | null; load: () => Promise<void> } {
  const [ended, setEnded] = useState<string[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const state = filter === 'done' ? 'done' as const : filter === 'stopped' ? 'dropped' as const : undefined, key = `${projectId} ${state}`;
  const load = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const had = Object.values(app.getState().truth.job).filter((j) => (!projectId || j.projectId === projectId) && (state ? j.state === state : j.state === 'done' || j.state === 'dropped')).map((j) => j.createdAt).sort();
      const { jobs, tasks, more } = await call('jobs.list', { projectId: projectId ?? undefined, state, before: had[0], limit: PAGE });
      put([...jobs.map((row): Change => ({ table: 'job', row })), ...tasks.map((row): Change => ({ table: 'task', row }))]);
      if (!more) setEnded((e) => [...e, key]);
    } catch (e) { setError(sayError(e)); } finally { setBusy(false); }
  };
  return { more: filter !== 'open' && filter !== 'needs_you' && !ended.includes(key), busy, error, load };
}
