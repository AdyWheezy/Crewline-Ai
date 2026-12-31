import { Menu as Base } from '@base-ui/react/menu';
import { IconCheck } from '@tabler/icons-react';
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'wouter';
import { cx } from '../lib/cx.ts';
import { Kbd } from './Kbd.tsx';

export const POPUP = 'pop max-h-(--available-height) min-w-44 overflow-y-auto rounded-menu border bg-raised p-1 shadow-menu outline-none';
export const ITEM = 'flex min-h-8 cursor-default items-center gap-2 rounded-control px-2 py-1.5 text-ui outline-none select-none data-highlighted:bg-sunk data-disabled:text-ink-3 pointer-coarse:min-h-11';

/** A list of actions behind a button. `trigger` is the button itself. */
export function Menu({ trigger, align = 'start', side = 'bottom', children }: { trigger: ReactElement<Record<string, unknown>>; align?: 'start' | 'center' | 'end'; side?: 'top' | 'bottom'; children: ReactNode }) {
  return (
    <Base.Root>
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner align={align} side={side} sideOffset={4} collisionPadding={8} className="z-40">
          <Base.Popup className={cx(POPUP, 'max-w-80')}>{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
interface ItemProps { onClick?: () => void; href?: string; keys?: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; hint?: string; children: ReactNode }
export function MenuItem({ onClick, href, keys, icon, danger, disabled, hint, children }: ItemProps) {
  const inside = <>{icon}<span className="min-w-0 flex-1">{children}{hint && <span className="block text-small text-ink-3">{hint}</span>}</span>{keys && <Kbd keys={keys} className="pointer-coarse:hidden" />}</>;
  const className = cx(ITEM, danger && 'text-fail');
  return href
    ? <Base.LinkItem closeOnClick className={className} render={<Link href={href} />} onClick={onClick}>{inside}</Base.LinkItem>
    : <Base.Item className={className} disabled={disabled} onClick={onClick}>{inside}</Base.Item>;
}
export const MenuLine = () => <Base.Separator className="-mx-1 my-1 h-px bg-line" />;
export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="px-2 pt-1.5 pb-1 text-small text-ink-3">{children}</div>;

export interface Choice<V extends string> { value: V; label: string; hint?: string }
/** One of a few, inside a menu. The chosen one has a tick. */
export function MenuChoices<V extends string>({ value, onChange, choices, label }: { value: V; onChange: (v: V) => void; choices: readonly Choice<V>[]; label?: string }) {
  return (
    <Base.RadioGroup value={value} onValueChange={(v) => onChange(v as V)} aria-label={label}>
      {choices.map((c) => (
        <Base.RadioItem key={c.value} value={c.value} closeOnClick className={cx(ITEM, 'items-start')}>
          <span className="flex h-5 w-4 shrink-0 items-center"><Base.RadioItemIndicator><IconCheck size={16} /></Base.RadioItemIndicator></span>
          <span className="min-w-0 flex-1">{c.label}{c.hint && <span className="block text-small text-ink-3">{c.hint}</span>}</span>
        </Base.RadioItem>
      ))}
    </Base.RadioGroup>
  );
}
