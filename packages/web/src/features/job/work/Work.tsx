import { face, type Run } from '@crewline/protocol';
import { useMemo, useState } from 'react';
import { useSearch } from 'wouter';
import { useApp, useAppList, useTold } from '../../../state/hooks.ts';
import { crew, engineName, runsOf } from '../../../state/select.ts';
import { act } from '../../../state/act.ts';
import { clock, span } from '../../../lib/time.ts';
import { toast } from '../../../state/toast.ts';
import { Button } from '../../../ui/Button.tsx';
import { cx } from '../../../lib/cx.ts';
import { Menu, MenuItem } from '../../../ui/Menu.tsx';
import { EmptyLine } from '../../../ui/Quiet.tsx';
import { Select } from '../../../ui/Select.tsx';
import { useView } from '../view.ts';
import { Lanes } from './Lanes.tsx';
import { Log } from './Log.tsx';
import { LEVELS, type Level } from './logLines.ts';

const LEVEL: Record<Level, string> = { summary: 'Summary', steps: 'Steps', everything: 'Everything' }, KEY = 'crewline.log';
const remembered = (): Level => { try { return LEVELS.find((l) => l === localStorage.getItem(KEY)) ?? 'summary'; } catch { return 'summary'; } };

/** Who is doing what right now, and everything they did. */
export function Work({ framed }: { framed: boolean }) {
  const { job, focus, can, go } = useView(), task = focus.task, asked = new URLSearchParams(useSearch()).get('run'), [level, setLevel] = useState(remembered);
  const all = useApp((s) => runsOf(s.data, job.id)), runs = useMemo(() => (focus.tasks.length > 1 ? all.filter((r) => r.taskId === task?.id || !r.taskId) : all), [all, focus.tasks.length, task?.id]);
  const mine = runs.filter((r) => r.taskId === task?.id), run = runs.find((r) => r.id === asked) ?? mine.findLast((r) => r.status !== 'ended') ?? mine.at(-1) ?? runs.at(-1);
  const choose = (l: Level): void => { setLevel(l); try { localStorage.setItem(KEY, l); } catch { /* it still works until the page closes */ } };
  return (
    <div className={cx('flex min-h-0 flex-1 flex-col', framed && 'pb-0')}>
      <Lanes />
      {!run ? <EmptyLine className="mt-4">There is no log for this yet.</EmptyLine> : (
        <>
          <div className="mt-3 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b pb-2">
            <div className="min-w-0 flex-1 basis-40">{runs.length > 1 ? <Runs runs={runs} run={run} onPick={(id) => go('work', { run: id })} /> : <RunName run={run} />}</div>
            <div role="group" aria-label="How much to show" className="flex overflow-hidden rounded-control border border-line-strong">
              {LEVELS.map((l) => <button key={l} type="button" aria-pressed={level === l} onClick={() => choose(l)} className={cx('h-7 px-2.5 text-small focus-visible:-outline-offset-2 pointer-coarse:min-h-11', level === l ? 'bg-act text-act-ink' : 'text-ink-2 hover:bg-hover hover:text-ink')}>{LEVEL[l]}</button>)}
            </div>
            {can && <Steer run={run} />}
          </div>
          <Log key={`${run.id} ${framed}`} run={run} level={level} framed={framed} />
        </>
      )}
    </div>
  );
}

const DOES: Record<Run['kind'], [now: string, past: string]> = { plan: ['is making the plan', 'made the plan'], build: ['is building', 'built'], review: ['is reviewing', 'reviewed'], chat: ['is answering', 'answered'] };
const CUT: Partial<Record<NonNullable<Run['outcome']>, string>> = { cancelled: 'was stopped', interrupted: 'was interrupted', stalled: 'went quiet and was stopped', infra: 'broke off', limit: 'reached a usage limit', budget: 'reached the budget', auth: 'was signed out' };
const does = (r: Run): string => (r.status === 'queued' ? 'starts soon' : r.status !== 'ended' ? DOES[r.kind][0] : CUT[r.outcome ?? 'completed'] ?? DOES[r.kind][1]);

function RunName({ run }: { run: Run }) {
  const engine = useApp((s) => engineName(s.data, run.engine)), time = useTold((_, now) => (run.startedAt ? span((run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt)) : ''));
  return <p className="min-w-0"><strong>{run.agentName}</strong> <span className="text-ink-3">({engine})</span> {does(run)}{time && <span className="text-ink-3">{run.status === 'ended' ? ` in ${time}` : `, ${time} so far`}</span>}</p>;
}
/** Every time an agent worked on this, newest first. */
function Runs({ runs, run, onPick }: { runs: Run[]; run: Run; onPick: (id: string) => void }) {
  const choices = useMemo(() => [...runs].reverse().map((r) => ({ value: r.id, label: `${r.agentName} ${does(r)}`, hint: `${clock(r.startedAt ?? r.createdAt)}${r.startedAt && r.endedAt ? `, ${span(Date.parse(r.endedAt) - Date.parse(r.startedAt))}` : ''}` })), [runs]);
  return <div className="flex flex-wrap items-baseline gap-x-2"><RunName run={run} /><Select small quiet label="Which part of the work" value={run.id} onChange={onPick} choices={choices} className="text-ink-3 [&>span:first-child]:sr-only" /></div>;
}

/** Stop it, or hand it to somebody else. The work done so far is kept either way. */
function Steer({ run }: { run: Run }) {
  const { job, focus } = useView(), task = focus.task, [busy, setBusy] = useState(false), several = focus.tasks.length > 1, live = run.status !== 'ended';
  const others = useAppList((s) => crew(s.data).filter((a) => a.role === 'builder' && !a.paused && a.id !== task?.builderId)), engines = useApp((s) => s.data), held = task?.hold?.kind;
  const open = !!task && task.phase !== 'done' && task.phase !== 'dropped' && task.phase !== 'landing', running = open && live && !task.hold && run.taskId === task.id;
  // While it is being checked or reviewed there is nothing for a builder to do.
  const canMove = open && (held ? ['stuck', 'environment', 'limit', 'paused'].includes(held) : ['draft', 'ready', 'building'].includes(task.phase));
  const go = async (send: () => Promise<{ ok: boolean }>, said: string): Promise<void> => { setBusy(true); const r = await send(); setBusy(false); if (r.ok) toast(said); };
  const pause = (): Promise<void> => go(() => act('job.pause', { id: job.id, paused: true }), 'Paused. The work so far is kept');
  const over = job.state === 'done' || job.state === 'dropped';
  // With nothing running there is nothing to pause: the job waits for you, or is about to start.
  const moving = focus.tasks.some((t) => face(t) === 'working' || t.phase === 'ready') || (!task && live);
  if (over) return null;
  return (
    <>
      {running && <Button size="sm" busy={busy} onClick={() => void go(() => act('task.stop', { id: task.id }), 'Stopped. The work so far is kept')}>Stop</Button>}
      {moving && !job.paused && held !== 'paused' && (several || !task) && <Button size="sm" busy={busy} onClick={() => void pause()} className={several ? 'max-sm:hidden' : undefined}>{several ? 'Pause all' : 'Pause'}</Button>}
      {canMove && others.length > 0 && (
        <Menu align="end" trigger={<Button size="sm" busy={busy}>Give to another agent</Button>}>
          {others.map((a) => <MenuItem key={a.id} hint={[engineName(engines, a.engine), a.model].filter(Boolean).join(', ')} onClick={() => void go(() => act('task.reassign', { id: task.id, builderId: a.id }), `${a.name} carries on from the same work`)}>{a.name}</MenuItem>)}
        </Menu>
      )}
    </>
  );
}
