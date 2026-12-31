import { face, type Face } from '@crewline/protocol';
import { IconSelector } from '@tabler/icons-react';
import { useApp } from '../../state/hooks.ts';
import { Menu, MenuChoices } from '../../ui/Menu.tsx';
import type { Mark } from '../../ui/StateMark.tsx';
import { useView } from './view.ts';
import { taskState } from './words.ts';

export const MARK: Record<Face, Mark> = { needs_you: 'you', working: 'working', waiting: 'waiting', done: 'pass', stopped: 'stopped' };

/** Which of several tasks this is about, and the way to the others. A job with one task doesn't need to hear of it. */
export function TaskLine() {
  const { focus, go, tab } = useView(), task = focus.task, lines = useApp((s) => focus.tasks.map((t) => (s.data.task[t.id] ? taskState(s.data.task[t.id]!, Date.now()) : '')).join('\n')).split('\n');
  if (!task || focus.tasks.length < 2) return null;
  const at = focus.tasks.indexOf(task);
  return (
    <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
      <Menu trigger={<button type="button" aria-label={`Task ${at + 1} of ${focus.tasks.length}: ${task.title}. Choose another`} className="-mx-1.5 inline-flex min-w-0 items-center gap-1.5 rounded-control px-1.5 py-0.5 text-left text-read font-strong hover:bg-hover pointer-coarse:min-h-11"><span className="min-w-0">{task.title}</span><IconSelector size={14} className="shrink-0 text-ink-3" /></button>}>
        <MenuChoices label="Task" value={task.id} onChange={(id) => go(tab, { task: id })} choices={focus.tasks.map((t, i) => ({ value: t.id, label: t.title, hint: lines[i] }))} />
      </Menu>
      <span className="text-small text-ink-3">Task {at + 1} of {focus.tasks.length}{face(task) === 'done' ? ', merged' : ''}</span>
    </div>
  );
}
