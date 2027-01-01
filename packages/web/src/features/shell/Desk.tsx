import { lazy, Suspense, useState } from 'react';
import { cx } from '../../lib/cx.ts';
import { useMedia, WIDE } from '../../lib/media.ts';
import type { JobPageProps } from '../../routes.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { isSending } from '../../state/guess.ts';
import { ErrorBoundary } from '../../ui/ErrorBoundary.tsx';
import { useNowLists } from '../now/lists.ts';
import { NowList } from '../now/NowList.tsx';
import { BackRow } from './Bars.tsx';

const JobPage = lazy(() => import('../job/JobPage.tsx'));
const JobsBeside = lazy(() => import('../jobs/JobsBeside.tsx'));

/**
 * A list, and the job you picked beside it. On a narrow screen the job covers the list, which stays where it was underneath.
 * With nothing picked, a wide screen opens the job that needs you most, and keeps it there until you pick another.
 */
export function Desk({ id, tab }: Partial<JobPageProps>) {
  const wide = useMedia(WIDE), hidden = usePrefs((p) => p.listHidden) && wide && !!id, beside = usePrefs((p) => p.list) === 'jobs' && !!id;
  const first = useFirstJob(wide && !id);
  const open = id ?? first;
  return (
    <div className="flex min-h-0 flex-1">
      <section role={open ? undefined : 'main'} aria-label={beside ? 'Jobs' : 'Now'} className={cx('min-h-0 overflow-x-hidden overflow-y-auto', wide && open ? 'w-[41.7vw] max-w-150 min-w-105 shrink-0' : 'flex-1', id && 'max-lg:hidden', hidden && 'hidden')} {...(id ? {} : { id: 'main', tabIndex: -1 })}>
        {beside ? <Suspense fallback={null}><JobsBeside selected={open ?? null} /></Suspense> : <NowList selected={open ?? null} />}
      </section>
      {open && (
        <main {...(id ? { id: 'main', tabIndex: -1 } : {})} className="flex min-h-0 min-w-0 flex-1 flex-col bg-sheet">
          {id && <BackRow />}
          <ErrorBoundary key={open}><Suspense fallback={null}><JobPage key={open} id={open} tab={id ? tab : undefined} /></Suspense></ErrorBoundary>
        </main>
      )}
    </div>
  );
}

function useFirstJob(on: boolean): string | null {
  const lists = useNowLists(), decisions = useApp((s) => s.data.decision), jobs = useApp((s) => s.data.job), [kept, keep] = useState<string | null>(null);
  // A job still being sent has an id of our own that goes away, so it can't be opened yet.
  const real = (id: string | null | undefined): id is string => !!id && !!jobs[id] && !isSending(jobs[id]);
  const next = !on ? null : [kept, ...[...lists.mine, ...lists.anyone].map((d) => decisions[d]?.jobId), ...lists.moving, ...lists.merged, ...lists.lately].find(real) ?? null;
  if (next !== kept) keep(next);
  return next;
}
