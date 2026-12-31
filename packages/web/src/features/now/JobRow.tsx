import { memo } from 'react';
import { useNow } from '../../lib/clock.ts';
import { cx } from '../../lib/cx.ts';
import { to } from '../../routes.ts';
import { useApp, useTold } from '../../state/hooks.ts';
import { openIn, tasksOf } from '../../state/select.ts';
import { isSending } from '../../state/guess.ts';
import { jobLine, spent, strokesOf } from '../../state/say.ts';
import { RelativeTime } from '../../ui/RelativeTime.tsx';
import { Row } from '../../ui/Row.tsx';
import { RowStrand } from './RowStrand.tsx';

/** One job in a list: its strand, its name, the latest real thing that happened, and how long it has been going. */
export const JobRow = memo(function JobRow({ id, selected, named }: { id: string; selected: string | null; /** Say which project, when more than one is on screen. */ named?: boolean }) {
  const job = useApp((s) => s.data.job[id]), tasks = useApp((s) => tasksOf(s.data, id)), asking = useApp((s) => openIn(s.data, id).length > 0);
  const project = useApp((s) => (named && job ? s.data.project[job.projectId]?.name : undefined));
  const owner = useApp((s) => (s.edition === 'team' && job && job.ownerId !== s.me?.id ? s.data.member[job.ownerId]?.name : undefined));
  const line = useTold((s, now) => (job ? jobLine(s.data, job, now, s.me?.id).text : '')), took = useNow((now) => (job ? spent(job, now) : ''));
  if (!job) return null;
  const strokes = strokesOf(job, tasks, asking), sending = isSending(job);
  return (
    <Row id={id} title={<>{job.title}<Where name={project} /></>} href={sending ? undefined : to.job(id)} selected={selected === id} line={line}
      lead={<RowStrand strokes={strokes} />} foot={<RowStrand strokes={strokes} fill />} className={cx(sending && 'opacity-70')}
      aside={sending ? null : <>{job.state === 'done' && job.doneAt ? <RelativeTime at={job.doneAt} as="moment" /> : <span className="num">{took}</span>}{owner && <span>{owner.split(' ')[0]}</span>}</>} />
  );
});
export const Where = ({ name }: { name: string | undefined }) => name ? <>{'\u2002'}<span className="text-small font-normal whitespace-nowrap text-ink-3">{name}</span></> : null;
