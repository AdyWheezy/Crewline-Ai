import { Menu as Base } from '@base-ui/react/menu';
import { IconCheck } from '@tabler/icons-react';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Link } from 'wouter';
import { cx } from '../lib/cx.ts';
import { Kbd } from './Kbd.tsx';
import { ITEM, POPUP, type ChoicesProps, type ItemProps } from './Menu.tsx';

/** What opens. It comes a moment after the page, because nobody opens a menu in the first second. */
export function MenuPopup({ button, byKey, open, onOpen, align, side, label, children }: { button: RefObject<HTMLElement | null>; byKey: RefObject<boolean>; open: boolean; onOpen: (open: boolean) => void; align: 'start' | 'center' | 'end'; side: 'top' | 'bottom'; label?: string; children: ReactNode }) {
  const popup = useRef<HTMLDivElement>(null);
  // Opened with the keyboard it starts at the first, or in a list of choices at the one that is on.
  useEffect(() => {
    if (!open || !byKey.current) return;
    const t = setTimeout(() => {
      const first = popup.current?.querySelector<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])');
      (first?.role === 'menuitemradio' ? popup.current!.querySelector<HTMLElement>('[aria-checked=true]') ?? first : first)?.focus();
    }, 30);
    return () => clearTimeout(t);
  }, [open, byKey]);
  return (
    <Base.Root open={open} onOpenChange={(next, why) => {
      // Pressing the button again closes it, and the button says so itself.
      if (!next && why.event.target instanceof Node && button.current?.contains(why.event.target) && why.reason === 'outside-press') return;
      onOpen(next);
    }}>
      <Base.Portal>
        <Base.Positioner anchor={button} align={align} side={side} sideOffset={4} collisionPadding={8} className="z-60">
          <Base.Popup ref={popup} aria-label={label} finalFocus={button} className={cx(POPUP, 'max-w-80')}>{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

function Item({ onClick, href, keys, icon, danger, disabled, hint, children }: ItemProps) {
  const inside = <>{icon}<span className="min-w-0 flex-1">{children}{hint && <span className="block text-small text-ink-3">{hint}</span>}</span>{keys && <Kbd keys={keys} className="pointer-coarse:hidden" />}</>;
  const className = cx(ITEM, danger && 'text-fail');
  return href
    ? <Base.LinkItem closeOnClick className={className} render={<Link href={href} />} onClick={onClick}>{inside}</Base.LinkItem>
    : <Base.Item className={className} disabled={disabled} onClick={onClick}>{inside}</Base.Item>;
}
const Line = () => <Base.Separator className="-mx-1 my-1 h-px bg-line" />;
function Choices({ value, onChange, choices, label }: ChoicesProps<string>) {
  return (
    <Base.RadioGroup value={value} onValueChange={(v) => onChange(v as string)} aria-label={label}>
      {choices.map((c) => (
        <Base.RadioItem key={c.value} value={c.value} closeOnClick className={cx(ITEM, 'items-start')}>
          <span className="flex h-5 w-4 shrink-0 items-center"><Base.RadioItemIndicator><IconCheck size={16} /></Base.RadioItemIndicator></span>
          <span className="min-w-0 flex-1">{c.label}{c.hint && <span className="block text-small text-ink-3">{c.hint}</span>}</span>
        </Base.RadioItem>
      ))}
    </Base.RadioGroup>
  );
}
export const parts = { Item, Line, Choices };
