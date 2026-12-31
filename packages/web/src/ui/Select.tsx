import { Select as Base } from '@base-ui/react/select';
import { IconCheck, IconSelector } from '@tabler/icons-react';
import { cx } from '../lib/cx.ts';
import { ITEM, POPUP, type Choice } from './Menu.tsx';

/** One of a short, known list. For many, or for names, use Combobox. */
export function Select<V extends string>({ value, onChange, choices, label, id, disabled, small, quiet, className }: {
  value: V | null; onChange: (v: V) => void; choices: readonly Choice<V>[];
  /** For screen readers, when there is no visible label with this id. */
  label?: string; id?: string; disabled?: boolean; small?: boolean; quiet?: boolean; className?: string;
}) {
  return (
    <Base.Root value={value} onValueChange={(v) => { if (v !== null) onChange(v as V); }} items={choices as { value: V; label: string }[]} disabled={disabled}>
      <Base.Trigger id={id} aria-label={label} className={cx('inline-flex items-center justify-between gap-1.5 rounded-control border text-left text-ink transition-colors hover:bg-hover data-disabled:opacity-45 pointer-coarse:min-h-11',
        quiet ? 'border-transparent' : 'border-line-strong bg-sheet', small ? 'h-7 px-2 text-small' : 'h-9 px-3 text-ui', className)}>
        {/* An empty value is a choice like any other here, such as "anyone". */}
        <Base.Value className="truncate">{(v: V | null) => choices.find((c) => c.value === v)?.label ?? 'Choose'}</Base.Value>
        <Base.Icon className="text-ink-3"><IconSelector size={14} /></Base.Icon>
      </Base.Trigger>
      <Base.Portal>
        <Base.Positioner sideOffset={4} alignItemWithTrigger={false} collisionPadding={8} className="z-50">
          <Base.Popup className={cx(POPUP, 'min-w-(--anchor-width) max-w-80')}>
            <Base.List>
              {choices.map((c) => (
                <Base.Item key={c.value} value={c.value} className={cx(ITEM, 'items-start')}>
                  <span className="flex h-5 w-4 shrink-0 items-center"><Base.ItemIndicator><IconCheck size={16} /></Base.ItemIndicator></span>
                  <span className="min-w-0 flex-1"><Base.ItemText>{c.label}</Base.ItemText>{c.hint && <span className="block text-small text-ink-3">{c.hint}</span>}</span>
                </Base.Item>
              ))}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
