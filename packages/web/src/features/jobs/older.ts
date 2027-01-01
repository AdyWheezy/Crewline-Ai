import type { Change } from '@crewline/protocol';
import { useState } from 'react';
import { call, sayError } from '../../lib/api.ts';
import { useApp, useAsk } from '../../state/hooks.ts';
import { app, put, type App } from '../../state/store.ts';
import type { Filter } from './filter.ts';

const PAGE = 50;
/** Finished jobs that are too old to come with the page. Asked for a page at a time, and kept until it is closed. */
export function useOlder(projectId: string | null, filter: Filter): { more: boolean; busy: boolean; error: string | null; load: () => Promise<void> } {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const state = filter === 'done' ? 'done' as const : filter === 'stopped' ? 'dropped' as const : undefined, asks = filter !== 'open' && filter !== 'needs_you';
  const oldest = (s: App): string | undefined => Object.values(s.truth.job).reduce<string | undefined>((first, j) => ((!projectId || j.projectId === projectId) && (state ? j.state === state : j.state === 'done' || j.state === 'dropped') && (!first || j.createdAt < first) ? j.createdAt : first), undefined);
  // A quick look for just a few, so the button is only there when it brings something.
  const before = useApp(oldest), look = useAsk('jobs.list', asks ? { projectId: projectId ?? undefined, state, before, limit: 5 } : null, { keep: true }).data;
  const more = useApp((s) => asks && !!look && (look.more || look.jobs.some((j) => !s.truth.job[j.id])));
  const load = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const { jobs, tasks } = await call('jobs.list', { projectId: projectId ?? undefined, state, before: oldest(app.getState()), limit: PAGE });
      put([...jobs.map((row): Change => ({ table: 'job', row })), ...tasks.map((row): Change => ({ table: 'task', row }))]);

    } catch (e) { setError(sayError(e)); } finally { setBusy(false); }
  };
  return { more, busy, error, load };
}
