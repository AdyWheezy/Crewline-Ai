import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { safeUrl } from '../../../lib/markdown.ts';
import { list } from '../../../lib/format.ts';
import { to } from '../../../routes.ts';
import { act } from '../../../state/act.ts';
import { useApp, useTold } from '../../../state/hooks.ts';
import { decisionLine, taskLine } from '../../../state/say.ts';
import { toast } from '../../../state/toast.ts';
import { Button } from '../../../ui/Button.tsx';
import { confirm } from '../../../ui/confirm.ts';
import { RelativeTime } from '../../../ui/RelativeTime.tsx';
import { useNowLists } from '../../now/lists.ts';
import { useView } from '../view.ts';
import { mergeState, standsInTheWay } from '../words.ts';
import { Frame } from './Frame.tsx';
import { Others } from './Others.tsx';

/** Another task of this job waits for you while you look at this one. */
function Elsewhere() {
  const { focus, turnTo, can } = useView(), next = focus.others[0], line = useApp((s) => (next ? decisionLine(s.data, next) : ''));
  return next && can ? <Frame you label="Decide" title={next.taskId ? `“${focus.tasks.find((t) => t.id === next.taskId)?.title ?? 'Another task'}” needs you` : 'This job needs you'} about={line} actions={<Button look="main" onClick={() => turnTo(next.id)}>Show it</Button>} /> : null;
}

/** What waits for you in another job, once nothing does in this one. A link and not a button, so it is never where Merge just was. */
function NextJob() {
  const { job, can } = useView(), mine = useNowLists().mine, id = useApp((s) => mine.map((d) => s.data.decision[d]?.jobId).find((j) => j && j !== job.id)), title = useApp((s) => (id ? s.data.job[id]?.title : undefined));
  return can && id && title ? <span className="block"><Link href={to.job(id)} className="text-link underline underline-offset-2 pointer-coarse:py-2">Next: “{title}” needs you</Link></span> : null;
}

/** When nothing waits for you: how far the merge is, what it still waits for, and how to undo it. */
export function StateBar() {
  const { job, project, focus, shown, tab, tabs, can, go } = useView(), task = focus.task, [, visit] = useLocation(), [busy, setBusy] = useState(false);
  const merge = useApp((s) => { const m = task && mergeState(s.data, task, Date.now(), s.me?.id); return m ? JSON.stringify([m.title, m.about]) : ''; });
  const landing = useApp((s) => (task ? mergeState(s.data, task, Date.now(), s.me?.id)?.landing : undefined));
  const line = useTold((s, now) => (task ? taskLine(task, now) : '')), ways = useApp((s) => (task ? list(standsInTheWay(s.data, task, shown.candidate, project)) : ''));
  if (job.state === 'dropped' || !task) return <Elsewhere />;
  const carryOn = async (): Promise<void> => { setBusy(true); const r = await act('job.pause', { id: job.id, paused: false }); setBusy(false); if (r.ok) toast('It carries on'); };
  if (job.paused || task.hold?.kind === 'paused') return <Frame label="Paused" title={job.paused ? 'This job is paused' : 'This task is stopped'} about="The work so far is kept." actions={can && <Button look="main" busy={busy} onClick={() => void carryOn()}>Carry on</Button>} />;

  const aboutWork = tab === 'review' || tab === 'changes';
  if (merge && (aboutWork || task.phase === 'landing')) {
    const [title, about] = JSON.parse(merge) as [string, string | null], pr = landing?.prUrl ? safeUrl(landing.prUrl) : null;
    const undo = async (): Promise<void> => {
      if (!landing || !(await confirm({ title: 'Undo this merge?', about: `Crewline makes a new commit that reverses it, as a job of its own. It is checked like any other work, and ${landing.target} keeps its history.`, yes: 'Undo the merge' }))) return;
      setBusy(true);
      const r = await act('landing.revert', { landingId: landing.id });
      setBusy(false);
      if (r.ok) toast('Undoing it is a job of its own', { action: { label: 'Open it', run: () => visit(to.job(r.value.id)) } });
    };
    const undoable = task.phase === 'done' && landing && !landing.revertedBy && can;
    return (
      <Frame label="Merge" title={<>{title}{landing?.landedAt && <RelativeTime at={landing.landedAt} as="ago" className="ml-1.5 font-normal text-ink-3" />}</>} about={<>{about}{undoable && <> <button type="button" disabled={busy} onClick={() => void undo()} className="text-link underline underline-offset-2 pointer-coarse:py-2">Undo it</button></>}{can && focus.others.length ? <span className="block"><Others /></span> : <NextJob />}</>}
        actions={pr ? <a href={pr} target="_blank" rel="noreferrer noopener" className="inline-flex h-9 items-center rounded-control border border-line-strong px-3.5 font-mid hover:bg-hover pointer-coarse:min-h-11">Open the pull request</a>
          : landing?.revertedBy ? <Link href={to.job(landing.revertedBy)} className="text-link underline underline-offset-2">See the job that undid it</Link> : null} />
    );
  }
  // Between the last review and the question there is a moment in which nothing stands in the way.
  if (!aboutWork || task.phase === 'approving' || task.phase === 'done' || task.phase === 'dropped') return <Elsewhere />;
  return <Frame label="Not ready to merge" title="Not ready to merge yet" about={<>{`${ways ? `${ways}. ` : ''}${line}${/[.!?]$/.test(line) ? '' : '.'}`}{can && <Others />}</>} actions={tabs.includes('work') && <Button onClick={() => go('work')}>See the work</Button>} />;
}
