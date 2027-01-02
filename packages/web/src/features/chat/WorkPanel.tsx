import type { Job } from '@crewline/protocol';
import { memo } from 'react';
import { Link, useLocation } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { to } from '../../routes.ts';
import { useApp, useAppList, useTold } from '../../state/hooks.ts';
import { jobKey, jobLine } from '../../state/say.ts';
import { openIn, tasksOf } from '../../state/select.ts';
import { RelativeTime } from '../../ui/RelativeTime.tsx';
import { StateMark } from '../../ui/StateMark.tsx';
import { TaskRow } from './parts.tsx';

const newest = (a: Job, b: Job): number => (a.createdAt < b.createdAt ? 1 : -1);
/** Beside the chat: every job that is open in this project with its tasks, and what merged lately. */
export function WorkPanel({ projectId, className }: { projectId: string; className?: string }) {
  const open = useAppList((s) => Object.values(s.data.job).filter((j) => j.projectId === projectId && j.state !== 'done' && j.state !== 'dropped').sort(newest));
  const merged = useAppList((s) => Object.values(s.data.job).filter((j) => j.projectId === projectId && j.state === 'done' && j.doneAt).sort((a, b) => (a.doneAt! < b.doneAt! ? 1 : -1)).slice(0, 6));
  const name = useApp((s) => s.data.project[projectId]?.name);
  return (
    <aside aria-label={`Work in ${name}`} className={cx('w-87 shrink-0 overflow-y-auto border-l bg-sunk px-3.5 pb-5', className)}>
      <h2 className="flex items-baseline justify-between px-0.5 pt-4 pb-2 text-ui font-strong">Work in {name}<span className="text-small font-normal text-ink-3">{open.length ? `${open.length} open` : ''}</span></h2>
      {open.map((j) => <JobCard key={j.id} job={j} />)}
      {!open.length && <p className="px-0.5 text-small text-ink-3">Nothing is open. Ask for something in the chat.</p>}
      {merged.length > 0 && <>
        <h2 className="flex items-baseline justify-between px-0.5 pt-5 pb-1.5 text-ui font-strong">Merged lately</h2>
        <ul>{merged.map((j) => <li key={j.id}><Link href={to.job(j.id)} className="flex min-h-8 items-center gap-2 rounded-control px-1 text-small text-ink-2 hover:bg-hover hover:text-ink"><StateMark mark="pass" /><span className="min-w-0 flex-1 truncate">{j.title}</span><RelativeTime at={j.doneAt!} as="ago" className="shrink-0 text-key text-ink-3" /></Link></li>)}</ul>
      </>}
    </aside>
  );
}

const JobCard = memo(function JobCard({ job }: { job: Job }) {
  const tasks = useApp((s) => tasksOf(s.data, job.id)), key = useApp((s) => jobKey(s.data, job)), asks = useApp((s) => openIn(s.data, job.id).length > 0), [, go] = useLocation();
  const line = useTold((s, now) => jobLine(s.data, job, now, s.me?.id).text), live = tasks.filter((t) => t.phase !== 'dropped');
  return (
    <section aria-label={job.title} className="mb-2 overflow-hidden rounded-card border bg-sheet">
      <Link href={to.job(job.id)} className="flex items-baseline gap-2 px-2.5 pt-2 pb-1.5 text-small text-ink-2 hover:text-ink focus-visible:-outline-offset-2"><code className="shrink-0 text-ink-3">{key}</code><span className="min-w-0 flex-1 truncate font-mid">{job.title}</span></Link>
      {live.length ? <div className="border-t">{live.map((t) => <TaskRow key={t.id} dense task={t} href={to.job(job.id, null, { task: t.id })} onOpen={go} />)}</div>
        : <p className={cx('border-t px-2.5 py-2 text-small', asks ? 'text-you-text shadow-[inset_2px_0_var(--you)]' : 'text-ink-2')}>{line}</p>}
    </section>
  );
});
