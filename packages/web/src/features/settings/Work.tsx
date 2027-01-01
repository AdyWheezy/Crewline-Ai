import type { Settings } from '@crewline/protocol';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { settings } from '../../state/select.ts';
import { useCan } from '../../state/ui.ts';
import { Skeleton } from '../../ui/Quiet.tsx';
import { Edit, Items } from './parts.tsx';

const between = (low: number, high: number) => (t: string): string | null => (/^\d+$/.test(t) && Number(t) >= low && Number(t) <= high ? null : `Use a whole number from ${low} to ${high}.`);
const amount = (t: string): number => Number(t.replace(',', '.'));

/** How the crew works, in every project. */
export function Work() {
  const s = useApp((a) => settings(a.data)), can = useCan('admin');
  if (!s) return <Skeleton />;
  const save = (patch: Partial<Pick<Settings, 'maxRunning' | 'maxPerProject' | 'quietMinutes' | 'dailyBudgetUsd' | 'instructions' | 'keepStepsDays'>>) => act('settings.save', patch, { quiet: true });
  return (
    <Items label="How the crew works">
      <Edit label="Agents at once" about="In all projects together. More is faster, and uses up limits sooner." number after="agents" value={String(s.maxRunning)} disabled={!can} check={between(1, 32)} onSave={(t) => save({ maxRunning: Number(t) })} />
      <Edit label="Agents at once in one project" about="Keeps one busy project from taking them all." number after="agents" value={String(s.maxPerProject)} disabled={!can} check={between(1, 16)} onSave={(t) => save({ maxPerProject: Number(t) })} />
      <Edit label="When an agent goes quiet" about="Crewline first asks how it is going, and then starts it again." number after="minutes without a sign of life" value={String(s.quietMinutes)} disabled={!can} check={between(2, 240)} onSave={(t) => save({ quietMinutes: Number(t) })} />
      <Edit label="Daily budget" about="No new work starts today after this much. Leave it empty for no limit." number after="dollars a day" value={s.dailyBudgetUsd === null ? '' : String(s.dailyBudgetUsd)} disabled={!can} check={(t) => (!t || amount(t) > 0 ? null : 'Use an amount above zero, or leave it empty.')} hint="Only counts what engines report. An engine that doesn't say what it costs isn't held back by this." onSave={(t) => save({ dailyBudgetUsd: t ? amount(t) : null })} />
      <Edit label="Keep what agents did" about="Every step of a finished run, as you see it under Work. Jobs, decisions and results are always kept." number after="days" value={String(s.keepStepsDays ?? 30)} disabled={!can} check={between(1, 3650)} onSave={(t) => save({ keepStepsDays: Number(t) })} />
      <Edit label="Instructions for every agent" about="In every project. What is only true for one project belongs in that project." rows={6} max={8000} value={s.instructions} disabled={!can} placeholder="Write comments in English. Prefer small changes." onSave={(instructions) => save({ instructions })} />
    </Items>
  );
}
