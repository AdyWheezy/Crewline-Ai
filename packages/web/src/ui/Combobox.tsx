import { Combobox as Base } from '@base-ui/react/combobox';
import { IconCheck, IconSelector } from '@tabler/icons-react';
import { useMemo } from 'react';
import { cx } from '../lib/cx.ts';
import { FIELD } from './TextField.tsx';
import { ITEM, POPUP, type Choice } from './Menu.tsx';

/** Type to find one of many. With `free`, what was typed counts too, for names we can't list. */
export function Combobox<V extends string>({ value, onChange, choices, label, id, placeholder = 'Type to search', empty = 'Nothing matches', free, className }: {
  value: V | null; onChange: (v: V) => void; choices: readonly Choice<V>[]; label?: string; id?: string; placeholder?: string; empty?: string; free?: boolean; className?: string;
}) {
  const chosen = useMemo(() => choices.find((c) => c.value === value) ?? (free && value ? { value, label: value } : null), [choices, value, free]);
  return (
    <Base.Root items={choices as Choice<V>[]} value={chosen} onValueChange={(c) => { if (c) onChange((c as Choice<V>).value); }}
      itemToStringLabel={(c: Choice<V>) => c.label} isItemEqualToValue={(a: Choice<V>, b: Choice<V>) => a.value === b.value}>
      <Base.InputGroup className={cx('relative flex', className)}>
        <Base.Input id={id} aria-label={label} placeholder={placeholder} className={cx(FIELD, 'h-9 w-full pr-8 pointer-coarse:h-11')}
          onBlur={(e) => { const typed = e.currentTarget.value.trim(); if (free && typed && typed !== chosen?.label) onChange(typed as V); }} />
        <Base.Trigger aria-label="Show all" className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-ink-3"><IconSelector size={14} /></Base.Trigger>
      </Base.InputGroup>
      <Base.Portal>
        <Base.Positioner sideOffset={4} collisionPadding={8} className="z-50">
          <Base.Popup className={cx(POPUP, 'w-(--anchor-width)')}>
            <Base.Empty><p className="px-2 py-1.5 text-small text-ink-3">{empty}</p></Base.Empty>
            <Base.List>
              {(c: Choice<V>) => (
                <Base.Item key={c.value} value={c} className={cx(ITEM, 'items-start')}>
                  <span className="flex h-5 w-4 shrink-0 items-center"><Base.ItemIndicator><IconCheck size={16} /></Base.ItemIndicator></span>
                  <span className="min-w-0 flex-1">{c.label}{c.hint && <span className="block text-small text-ink-3">{c.hint}</span>}</span>
                </Base.Item>
              )}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
