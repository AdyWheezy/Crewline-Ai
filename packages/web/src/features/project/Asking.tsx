import type { Project } from '@crewline/protocol';
import { act } from '../../state/act.ts';
import { useCan } from '../../state/ui.ts';
import { StateMark } from '../../ui/StateMark.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { Edit, Item, Items, lines, Options } from '../settings/parts.tsx';
import { ALWAYS, examples, PRESETS } from './examples.ts';

/** When work stops for a person. The examples come from the rule itself. */
export function Asking({ project: p }: { project: Project }) {
  const can = useCan('admin'), hasCheck = p.checks.some((c) => c.required && c.approvedBy);
  const save = (checkWith: Partial<Project['checkWith']>, quiet = false) => act('project.update', { id: p.id, checkWith }, { quiet, guess: [{ table: 'project', id: p.id, patch: { checkWith: { ...p.checkWith, ...checkWith } } }] });
  return (
    <Items label="Check with me on">
      <Item label="Check with me on" about="How much you want to look at yourself before it merges.">
        <Options label="Check with me on" value={p.checkWith.preset} disabled={!can} onChange={(preset) => void save({ preset })} choices={PRESETS} />
      </Item>
      <Item label="What that means" about={hasCheck ? 'What would happen with some everyday work.' : 'No required check is approved yet, so everything waits for you.'}>
        <ul className="-mt-1.5">
          {examples(p.checkWith, hasCheck).map((e) => (
            <li key={e.what} className="flex flex-wrap items-baseline justify-between gap-x-4 border-b py-1.5 last:border-0">
              <span className="min-w-0 flex-1 basis-56">{e.what}</span>
              <span className="inline-flex items-center gap-2 text-ink-2 sm:w-40"><StateMark mark={e.asks ? 'you' : 'pass'} />{e.asks ? 'Waits for you' : 'Merges by itself'}</span>
            </li>
          ))}
        </ul>
      </Item>
      <Edit label="Protected paths" about="Changes here always wait for you, whatever is chosen above." rows={3} mono disabled={!can} value={p.checkWith.protectedPaths.join('\n')} placeholder={'src/payments/**\n.env*'}
        hint="One on each line. Use * for any name and ** for any folder." check={(t) => (lines(t).length > 50 ? 'Use at most 50 paths.' : null)} onSave={(t) => save({ protectedPaths: lines(t) }, true)} />
      <Item label="New dependencies"><Switch on={p.checkWith.dependencies} disabled={!can} onChange={(dependencies) => void save({ dependencies })} about="Code from somebody else runs with everything else, so it deserves a look.">Ask before one is added or updated</Switch></Item>
      <Item label="Always waits for you" about="These can't be turned off."><ul className="list-disc pl-5 text-ink-2 marker:text-ink-3">{ALWAYS.map((t) => <li key={t} className="py-0.5">{t}</li>)}</ul></Item>
    </Items>
  );
}
