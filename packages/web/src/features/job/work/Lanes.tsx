import { face, type Task } from '@crewline/protocol';
import { cx } from '../../../lib/cx.ts';
import { useApp, useTold } from '../../../state/hooks.ts';
import { openIn } from '../../../state/select.ts';
import { strokeOf, strokesOf } from '../../../state/say.ts';
import { StateMark } from '../../../ui/StateMark.tsx';
import { Strand } from '../../../ui/Strand.tsx';
import { MARK } from '../TaskLine.tsx';
import { useView } from '../view.ts';
import { taskState } from '../words.ts';

const STAGES = ['Plan', 'Build', 'Check', 'Merge'];
/** The job's strand, large, with the stages named. Each task has a line of its own, which also picks whose log is shown. */
export function Lanes() {
  const { job, focus, project } = useView(), several = focus.tasks.length > 1, asking = useApp((s) => openIn(s.data, job.id).length > 0);
  return (
    <div className="shrink-0 pt-4">
      <div className={cx('grid gap-x-4', several ? '@min-[760px]:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]' : '')}>
        <div aria-hidden className={cx('flex justify-between text-small text-ink-3', several && '@min-[760px]:col-start-2 @max-[760px]:hidden')}>
          <span className="grid flex-1 grid-cols-4">{STAGES.map((s) => <span key={s} className="pl-1.5">{s}</span>)}</span><code className="leading-5">{project?.defaultBranch ?? 'main'}</code>
        </div>
      </div>
      {several ? <ul className="max-h-[34dvh] overflow-y-auto border-b">{focus.tasks.map((t) => <Lane key={t.id} t={t} on={t.id === focus.task?.id} />)}</ul> : <><Strand width="fill" strokes={strokesOf(job, focus.tasks, asking)} className="mt-1" /><Now /></>}
    </div>
  );
}
function Lane({ t, on }: { t: Task; on: boolean }) {
  const { go } = useView(), line = useTold((_, now) => taskState(t, now)), stroke = strokeOf(t);
  return (
    <li className="border-t">
      <button type="button" aria-current={on || undefined} onClick={() => go('work', { task: t.id, run: null })} className={cx('grid w-full items-center gap-x-4 gap-y-0.5 py-1.5 text-left focus-visible:-outline-offset-2 @min-[760px]:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] pointer-coarse:min-h-11', on ? 'bg-hover shadow-[inset_2px_0_var(--ink)]' : 'hover:bg-sunk')}>
        <span className="min-w-0 px-1.5"><span className={cx('block truncate', on && 'font-strong')}>{t.title}</span><span className="flex items-center gap-1.5 text-small text-ink-3"><StateMark mark={MARK[face(t)]} /><span className="truncate">{line}</span></span></span>
        <Strand width="fill" strokes={[stroke]} className="@max-[760px]:hidden" />
      </button>
    </li>
  );
}
/** What is going on, in the agent's latest real step. */
function Now() {
  const { focus, job } = useView(), task = focus.task, line = useTold((_, now) => (task && !job.paused ? taskState(task, now) : ''));
  const list = task?.checklist ?? [], done = list.filter((x) => x.done).length;
  // The bar below already says why it waits.
  if (!task || !line || focus.decision?.taskId === task.id) return null;
  return <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-ui"><StateMark mark={MARK[face(task)]} className="self-center" /><span className="min-w-0">{line}</span>{list.length > 1 && face(task) === 'working' && <span className="text-small text-ink-3" title={list.map((x) => `${x.done ? 'Done' : 'To do'}: ${x.text}`).join('\n')}>{done} of {list.length} done, by its own list</span>}</p>;
}
