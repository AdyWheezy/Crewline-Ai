import { memo, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { openIn, tasksOf } from '../../state/select.ts';
import { decisionLine, isSimple, strokesOf, VERB } from '../../state/say.ts';
import { toast } from '../../state/toast.ts';
import { useCan } from '../../state/ui.ts';
import { RelativeTime } from '../../ui/RelativeTime.tsx';
import { Row } from '../../ui/Row.tsx';
import { DecideInline } from './DecideInline.tsx';
import { Where } from './JobRow.tsx';
import { RowStrand } from './RowStrand.tsx';

/** Sets a decision aside, and offers to bring it back. `until` null means until something about it changes. */
export async function setAside(id: string, until: string | null, said: string): Promise<void> {
  const done = await act('decision.snooze', { id, until });
  if (done.ok) toast(said, { undo: () => void act('decision.snooze', { id, until: new Date().toISOString() }) });
}

/** One thing waiting for a person. Simple ones open under the row; a plan or a merge opens the job, where the evidence is. */
export const DecisionRow = memo(function DecisionRow({ id, selected, named, aside }: { id: string; selected: string | null; named?: boolean; aside?: boolean }) {
  const d = useApp((s) => s.data.decision[id]), jobId = d?.jobId ?? null;
  const job = useApp((s) => (jobId ? s.data.job[jobId] : undefined)), tasks = useApp((s) => (jobId ? tasksOf(s.data, jobId) : NONE)), asking = useApp((s) => !!jobId && openIn(s.data, jobId).length > 0);
  const line = useApp((s) => (d ? decisionLine(s.data, d) : ''));
  const project = useApp((s) => (named && d ? s.data.project[d.projectId]?.name : undefined));
  const [open, setOpen] = useState(false), [, go] = useLocation(), can = useCan('member');
  const search = useSearch();
  if (!d) return null;
  const strokes = job ? strokesOf(job, tasks, asking) : [], simple = isSimple(d), settled = d.status !== 'open';
  const several = tasks.filter((t) => t.phase !== 'dropped').length > 1, href = jobId ? to.job(jobId, null, several && d.taskId ? { task: d.taskId } : {}) : undefined;
  // Two rows of one job can both wait. Only the one that is being read is marked.
  const asked = new URLSearchParams(search).get('task'), here = !!jobId && selected === jobId && (!asked || !d.taskId || asked === d.taskId);
  return (
    <Row id={id} href={href} onOpen={href || !can ? undefined : () => setOpen(!open)} selected={here} title={<>{job?.title ?? line}<Where name={project} /></>}
      line={settled ? answered(d.answer?.option, d.options) : job ? line : d.detail}
      lead={<RowStrand strokes={strokes} />} foot={strokes.length ? <RowStrand strokes={strokes} fill /> : undefined}
      aside={settled ? null : <>
        {can && <button type="button" aria-expanded={simple ? open : undefined} onClick={() => (simple ? setOpen(!open) : href && go(href))}
          className={cx("relative h-6 rounded-control border px-2 text-ui font-strong after:absolute after:-inset-x-3 after:-inset-y-3 after:content-[''] hover:opacity-85 active:opacity-70", aside ? 'border-line-strong font-mid' : 'border-you bg-you text-you-ink')}>{VERB[d.kind]}</button>}
        <RelativeTime at={d.createdAt} className="num" />
      </>}
      onKeyDown={(e) => { if (e.key === 'h' && !e.ctrlKey && !e.metaKey && !e.altKey && !settled && can && (e.target as HTMLElement).matches('[data-row]')) { e.preventDefault(); void setAside(id, null, 'Set aside until it changes'); } }}
    >{open && can && !settled && <DecideInline id={id} onClose={() => setOpen(false)} />}</Row>
  );
});
const NONE: never[] = [];
const answered = (option: string | undefined, options: readonly { id: string; label: string }[]): string => {
  const label = options.find((o) => o.id === option)?.label;
  return label ? `You chose “${label}”` : 'Answered';
};
