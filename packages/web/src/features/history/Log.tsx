import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { ApiError, call } from '../../lib/api.ts';
import { clock, date } from '../../lib/time.ts';
import { to } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import { jobKey } from '../../state/say.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Page.tsx';
import { EmptyLine, Problem, Skeleton } from '../../ui/Quiet.tsx';
import { Select } from '../../ui/Select.tsx';
import { isKind, KINDS, type LogKind } from './kinds.ts';
import { byDay } from './merged.ts';

type Who = '' | 'person' | 'agent' | 'system';
/** Everything that happened, as it was written down at the time. Nothing here is ever changed afterwards. */
export function Log({ projectId }: { projectId: string | null }) {
  const [kind, setKind] = useState<LogKind>('important'), [who, setWho] = useState<Who>(''), data = useApp((s) => s.data);
  const pages = useInfiniteQuery({
    queryKey: ['history.list', projectId], staleTime: 0, initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => call('history.list', { limit: 200, before: pageParam, ...(projectId ? { projectId } : {}) }, signal),
    getNextPageParam: (last) => (last.more ? last.entries.at(-1)?.seq : undefined),
  });
  const read = pages.data?.pages.flatMap((p) => p.entries) ?? [], shown = read.filter((e) => isKind(kind, e.type) && (!who || e.actor.kind === who)), depth = pages.data?.pages.length ?? 0;
  const { hasNextPage, isFetching, fetchNextPage } = pages;
  // The rare kinds can be far apart, so look a few pages further before asking the person to.
  useEffect(() => { if (hasNextPage && !isFetching && shown.length < 20 && depth < 6) void fetchNextPage(); }, [hasNextPage, isFetching, fetchNextPage, shown.length, depth]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pt-3">
        <Select small label="What" value={kind} onChange={setKind} choices={(Object.keys(KINDS) as LogKind[]).map((value) => ({ value, label: KINDS[value].label }))} />
        <Select small label="Who" value={who} onChange={setWho} choices={[{ value: '', label: 'By anyone' }, { value: 'person', label: 'By people' }, { value: 'agent', label: 'By agents' }, { value: 'system', label: 'By Crewline' }]} />
      </div>
      {pages.isPending ? <Skeleton lines={6} /> : pages.error && !read.length ? <Problem onRetry={() => void pages.refetch()}>{pages.error instanceof ApiError ? pages.error.message : 'The history could not be loaded.'}</Problem>
        : !shown.length && !isFetching ? <EmptyLine>{read.length ? 'Nothing like that so far.' : 'Nothing has happened yet.'}</EmptyLine>
          : byDay(shown, Date.now(), date).map(([day, rows]) => (
            <Section key={day} title={day} className="mt-6 first:mt-0">
              <ul aria-label={`Log of ${day}`} className="border-b">{rows.map((e) => {
                const job = e.jobId ? data.job[e.jobId] : undefined, name = e.actor.name;
                return (
                  <li key={e.seq} className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-3 border-t py-1.5 sm:grid-cols-[4.75rem_8rem_minmax(0,1fr)_auto]">
                    <time dateTime={e.at} className="text-small leading-5 text-ink-3">{clock(e.at)}</time>
                    <span className="truncate text-small leading-5 text-ink-3 max-sm:hidden">{name}</span>
                    <span className="min-w-0">{e.text}</span>
                    {e.jobId && <Link href={to.job(e.jobId)} className="text-small leading-5 text-ink-2 underline decoration-line-strong underline-offset-2 hover:decoration-ink max-sm:col-start-2">{job ? jobKey(data, job) : 'Open the job'}</Link>}
                  </li>
                );
              })}</ul>
            </Section>
          ))}
      {hasNextPage && <Button look="quiet" className="mt-3" busy={isFetching} onClick={() => void fetchNextPage()}>Show older</Button>}
    </>
  );
}
