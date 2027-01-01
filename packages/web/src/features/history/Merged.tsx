import type { Change, Landing, State } from '@crewline/protocol';
import { useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { call, sayError } from '../../lib/api.ts';
import { clock, date } from '../../lib/time.ts';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { projects } from '../../state/select.ts';
import { jobKey } from '../../state/say.ts';
import { app, put } from '../../state/store.ts';
import { toast } from '../../state/toast.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { confirm } from '../../ui/confirm.ts';
import { Section } from '../../ui/Page.tsx';
import { EmptyLine, Problem } from '../../ui/Quiet.tsx';
import { Out } from '../settings/parts.tsx';
import { byDay, mergedList } from './merged.ts';

/** Everything that reached a project, who or what allowed it, and a way back for each. */
export function Merged({ projectId }: { projectId: string | null }) {
  const data = useApp((s) => s.data), list = useMemo(() => mergedList(data, projectId), [data, projectId]), older = useOlderMerges(projectId);
  return (
    <>
      {list.length ? byDay(list, Date.now(), date).map(([day, rows]) => (
        <Section key={day} title={day} className="mt-6 first:mt-4"><ul aria-label={`Merged ${day}`} className="border-b">{rows.map((l) => <MergedRow key={l.id} landing={l} named={!projectId && projects(data).length > 1} />)}</ul></Section>
      )) : <EmptyLine>Nothing has merged yet. When work is good and allowed to, it shows up here, with a way to undo it.</EmptyLine>}
      {older.error && <Problem onRetry={() => void older.load()}>{older.error}</Problem>}
      {older.more && list.length > 0 && <Button look="quiet" className="mt-3" busy={older.busy} onClick={() => void older.load()}>Show older</Button>}
    </>
  );
}

/** How many finished jobs every page starts with. With fewer than that, there is nothing older to ask for. */
const FIRST = 60;
function useOlderMerges(projectId: string | null): { more: boolean; busy: boolean; error: string | null; load: () => Promise<void> } {
  const [ended, setEnded] = useState<(string | null)[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const known = useApp((s) => Object.values(s.data.job).filter((j) => j.state === 'done' || j.state === 'dropped').length);
  const load = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const dates = Object.values(app.getState().truth.job).filter((j) => j.state === 'done' && (!projectId || j.projectId === projectId)).map((j) => j.createdAt).sort();
      const { jobs, tasks, more } = await call('jobs.list', { projectId: projectId ?? undefined, state: 'done', before: dates[0], limit: 20 });
      put([...jobs.map((row): Change => ({ table: 'job', row })), ...tasks.map((row): Change => ({ table: 'task', row }))]);
      // The list has no merges in it, so each job is opened once.
      for (const one of await Promise.all(jobs.map((j) => call('job.load', { id: j.id })))) put(one.changes);
      if (!more) setEnded((e) => [...e, projectId]);
    } catch (e) { setError(sayError(e)); } finally { setBusy(false); }
  };
  return { more: !ended.includes(projectId) && known >= FIRST, busy, error, load };
}

/** Who said yes, or which rule did. */
function allowed(s: State, l: Landing, meId: string | null): string {
  if (l.approvedBy) return `${l.approvedBy === meId ? 'You' : s.member[l.approvedBy]?.name ?? 'Someone who left'} approved it`;
  return `Merged by itself${l.rule ? `. ${l.rule.replace(/\.$/, '')}` : ''}`;
}
function MergedRow({ landing: l, named }: { landing: Landing; named: boolean }) {
  const data = useApp((s) => s.data), me = useApp((s) => s.me?.id ?? null), can = useCan('member'), [, go] = useLocation(), [busy, setBusy] = useState(false);
  const task = data.task[l.taskId], job = task && data.job[task.jobId], size = data.candidate[l.candidateId], back = l.revertedBy ? data.job[l.revertedBy] : undefined, builder = task?.builderId ? data.agent[task.builderId]?.name : undefined;
  if (!task || !job) return null;
  const undo = async (): Promise<void> => {
    if (!(await confirm({ title: `Undo “${task.title}”?`, about: `Crewline makes the opposite change, runs the checks, and merges that into ${l.target}. Nothing is erased from the history.`, yes: 'Undo it' }))) return;
    setBusy(true);
    const r = await act('landing.revert', { landingId: l.id });
    setBusy(false);
    if (r.ok) toast(`Undoing “${task.title}”`, { action: { label: 'Open it', run: () => go(to.job(r.value.id)) } });
  };
  return (
    <li className="flex items-start gap-4 border-t py-3">
      <div className="min-w-0 flex-1">
        <Link href={to.job(job.id, 'changes', { task: task.id })} className="font-mid hover:underline pointer-coarse:py-1">{task.title}</Link>
        <p className="text-small text-ink-3"><span className="sm:hidden">{clock(l.landedAt ?? l.updatedAt)}, </span>{[named && data.project[l.projectId]?.name, jobKey(data, job), builder && `built by ${builder}`].filter(Boolean).join(', ')}{size && <span className="ml-2"><span className="text-pass">+{size.added}</span> <span className="text-fail">−{size.removed}</span></span>}</p>
        <p className="text-small text-ink-2">{l.status === 'pr_open' ? 'Waiting for you to merge it on GitHub' : allowed(data, l, me)}{l.prUrl && <>. <Out href={l.prUrl}>Open the pull request</Out></>}</p>
        {l.revertedBy && <p className="text-small text-ink-2">{back?.state === 'done' ? 'Undone' : back?.state === 'dropped' ? 'Undoing it was stopped' : 'Being undone'}{back && <> in <Link href={to.job(back.id)} className="underline underline-offset-2">{jobKey(data, back)}</Link></>}</p>}
      </div>
      <time dateTime={l.landedAt ?? l.updatedAt} className="shrink-0 pt-1 text-small text-ink-3 max-sm:hidden">{clock(l.landedAt ?? l.updatedAt)}</time>
      <span className="flex w-14 shrink-0 justify-end">{can && l.status === 'landed' && (!l.revertedBy || back?.state === 'dropped') && <Button size="sm" busy={busy} onClick={() => void undo()}>Undo</Button>}</span>
    </li>
  );
}
