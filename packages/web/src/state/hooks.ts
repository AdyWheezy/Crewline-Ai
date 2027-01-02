import type { Step } from '@crewline/protocol';
import type { CommandInput, CommandName, CommandOutput } from '@crewline/protocol/commands';
import { keepPreviousData, QueryClient, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { ApiError, call } from '../lib/api.ts';
import { useNow } from '../lib/clock.ts';
import { watchRun } from './boot.ts';
import { prefs, type Prefs } from './prefs.ts';
import { addSteps, app, put, type App } from './store.ts';

/** Reads from the store. Pick rows by id: a component then redraws only when that row changes. */
export const useApp = <T>(pick: (s: App) => T): T => useStore(app, pick);
/** Works out a sentence or a number from the store and the time. Redraws only when the answer itself changes. */
export function useTold<T extends string | number | boolean | null | undefined>(read: (s: App, now: number) => T): T {
  const at = useNow((now) => Math.floor(now / 10_000)) * 10_000;
  return useApp((s) => read(s, Math.max(at, Date.now())));
}
/** For a selector that builds a new array or object of rows: compares one level deep. */
export const useAppList = <T>(pick: (s: App) => T): T => useStore(app, useShallow(pick));
export const usePrefs = <T>(pick: (p: Prefs) => T): T => useStore(prefs, pick);

export const queries = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: (n, err) => n < 2 && err instanceof ApiError && err.code === 'offline' } },
});
/**
 * For what isn't in the store: logs, diffs, search, usage. `forever` is for answers that can't change, like the diff of a frozen candidate.
 * Pass null as the input to wait.
 */
export function useAsk<N extends CommandName>(name: N, input: CommandInput<N> | null, opts: { forever?: boolean; keep?: boolean; /** Asks again after this many milliseconds, for what changes without telling. */ every?: (last: CommandOutput<N> | undefined) => number | false } = {}): UseQueryResult<CommandOutput<N>, ApiError> {
  return useQuery<CommandOutput<N>, ApiError>({
    queryKey: [name, input], queryFn: ({ signal }) => call(name, input!, signal), enabled: input !== null,
    ...(opts.forever ? { staleTime: Infinity } : {}), ...(opts.keep ? { placeholderData: keepPreviousData as never } : {}),
    ...(opts.every ? { refetchInterval: (q) => opts.every!(q.state.data) } : {}),
  });
}

/** Brings in everything about one job: its talk, reviews, candidates and runs. The rows then live in the store and stay up to date by themselves. */
export function useJobRows(id: string | null): { loading: boolean; error: ApiError | null; again: () => void } {
  const epoch = useApp((s) => s.epoch);
  const asked = useQuery({ queryKey: ['job.load', id, epoch], queryFn: async ({ signal }) => { put((await call('job.load', { id: id! }, signal)).changes); return true; }, enabled: !!id, staleTime: Infinity, gcTime: 0 });
  return { loading: asked.isPending, error: asked.error as ApiError | null, again: () => void asked.refetch() };
}

const NONE: Step[] = [];
/** The steps of one run, live while the component is on screen, and the text it is writing now. */
export function useRun(runId: string | null): { steps: Step[]; writing: string; more: boolean; loading: boolean; older: () => Promise<void> } {
  const steps = useApp((s) => (runId ? s.steps[runId] : undefined)) ?? NONE;
  const writing = useApp((s) => (runId ? s.writing[runId] : undefined)) ?? '';
  useEffect(() => (runId ? watchRun(runId) : undefined), [runId]);
  const first = useAsk('run.steps', runId ? { runId } : null, { forever: true });
  const page = first.data;
  useEffect(() => { if (runId && page) addSteps(runId, page.steps); }, [runId, page]);
  const low = steps[0]?.n ?? 0;
  return {
    steps, writing, loading: first.isPending && !steps.length, more: !!page?.more && low > 1,
    older: async () => { if (runId && low > 1) addSteps(runId, (await call('run.steps', { runId, before: low })).steps); },
  };
}
