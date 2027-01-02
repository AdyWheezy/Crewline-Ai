import type { Agent, State, Task } from '@crewline/protocol';
import type { CSSProperties } from 'react';
import { cx } from '../../lib/cx.ts';
import { useApp } from '../../state/hooks.ts';
import { engineName, memo } from '../../state/select.ts';
import { STEPS, stepOf, stepWord } from './feed.ts';

const HUES = ['#ff7a59', '#5aa9ff', '#a78bfa', '#3ddbb0', '#ffd166', '#ff6fae', '#5fe1f2', '#9ad95a'];
/** Each agent keeps one colour for as long as it is on the crew: the order they joined in, which never changes. */
const hues = memo((s) => [s.agent] as const, (agents): Record<string, string> => Object.fromEntries(Object.keys(agents).sort().map((id, i) => [id, HUES[i % HUES.length]!])));
export const hueOf = (s: State, agentId: string | null | undefined): string => (agentId && hues(s)[agentId]) || '#8b93a7';
export const useHue = (agentId: string | null | undefined): string => useApp((s) => hueOf(s.data, agentId));
export const tint = (c: string): CSSProperties => ({ '--c': c }) as CSSProperties;

const SIZE = { lg: 'size-9 rounded-[10px] text-[15px]', md: 'size-6 rounded-[7px] text-key', sm: 'size-4.5 rounded-[5px] text-[10px]' };
/** A coloured square with a letter for an agent, a plain one for a person, and the mark for Crewline itself. */
export function Avatar({ name, hue, size = 'md', className }: { name: string; /** Left out for a person. */ hue?: string | null; size?: keyof typeof SIZE; className?: string }) {
  return <span aria-hidden style={hue ? tint(hue) : undefined} className={cx('grid shrink-0 place-items-center font-strong leading-none select-none', SIZE[size], hue ? 'bg-(--c) text-[#0a0b0e]' : 'bg-ink text-field', className)}>{name.charAt(0).toUpperCase()}</span>;
}
export function Mark({ size = 24, className }: { size?: number; className?: string }) {
  return <svg aria-hidden width={size} height={size} viewBox="0 0 28 28" className={cx('shrink-0', className)}><circle cx={10} cy={10} r={8} fill="#ff6a3d" /><rect x={11} y={11} width={14} height={14} rx={4} className="fill-ink" /></svg>;
}

/** Seven small steps, lit up to where the task is. The word beside it says the same, so colour is never the only clue. */
export function PhaseBar({ task, hue }: { task: Pick<Task, 'phase' | 'hold'>; hue: string }) {
  const { at, held } = stepOf(task);
  return <span aria-hidden className="phase" style={tint(held ? 'var(--you)' : hue)}>{STEPS.map((p, i) => <i key={p} className={i < at ? 'was' : i === at ? 'now' : ''} />)}</span>;
}
export const ROLE: Record<Agent['role'], string> = { builder: 'Builder', reviewer: 'Reviewer', planner: 'Planner' };
/** "Builder · Claude" */
export const useRoleLine = (agentId: string | null | undefined): string | null => useApp((s) => { const a = agentId ? s.data.agent[agentId] : undefined; return a ? `${ROLE[a.role]} · ${engineName(s.data, a.engine)}` : null; });

/** One task: its name, who has it, how far it is. */
export function TaskRow({ task, href, onOpen, dense }: { task: Task; href: string; onOpen: (href: string) => void; dense?: boolean }) {
  const who = useApp((s) => s.data.agent[task.builderId]?.name), hue = useHue(task.builderId), word = stepWord(task), held = stepOf(task).held, done = task.phase === 'done';
  return (
    <a href={href} onClick={(e) => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); onOpen(href); } }}
      className={cx('flex border-t first:border-t-0 hover:bg-hover focus-visible:-outline-offset-2', dense ? 'flex-col gap-1.5 px-2.5 py-2' : 'min-h-10 flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-1.5', held && 'shadow-[inset_2px_0_var(--you)]')}>
      <span className={cx('flex-1', dense ? 'min-w-0 text-small leading-snug' : 'min-w-48 truncate')}>{task.title}</span>
      <span className="flex shrink-0 items-center gap-2">
        {who ? <><Avatar name={who} hue={hue} size="sm" /><span className={cx('text-small font-mid', dense && 'flex-1')}>{who}</span></> : <span className={cx('text-small text-ink-3', dense && 'flex-1')}>No agent yet</span>}
        <PhaseBar task={task} hue={hue} />
        <span className={cx('text-small whitespace-nowrap', !dense && 'w-24', held ? 'text-you-text' : done ? 'text-pass' : 'text-ink-2')}>{word}</span>
      </span>
    </a>
  );
}
