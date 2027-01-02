import { cloneElement, createContext, useContext, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { toast } from '../state/toast.ts';

export const POPUP = 'pop max-h-(--available-height) min-w-44 overflow-y-auto rounded-menu border bg-raised p-1 shadow-menu outline-none';
export const ITEM = 'flex min-h-8 cursor-default items-center gap-2 rounded-control px-2 py-1.5 text-ui outline-none select-none data-highlighted:bg-sunk data-disabled:text-ink-3 pointer-coarse:min-h-11';

type Real = typeof import('./MenuPopup.tsx');
let real: Real | null = null;
/** Fetched once the page is idle, or when the pointer reaches a button that opens one. */
export const loadMenus = async (): Promise<Real> => (real ??= await import('./MenuPopup.tsx'));
const Parts = createContext<Real['parts'] | null>(null);
const useParts = (): Real['parts'] => useContext(Parts)!;

/** A list of actions behind a button. `trigger` is the button itself. */
export function Menu({ trigger, align = 'start', side = 'bottom', children }: { trigger: ReactElement<Record<string, unknown>>; align?: 'start' | 'center' | 'end'; side?: 'top' | 'bottom'; children: ReactNode }) {
  const [open, setOpen] = useState(false), [used, setUsed] = useState<Real | null>(null), button = useRef<HTMLElement>(null), byKey = useRef(false);
  const show = (key: boolean): void => { byKey.current = key; void loadMenus().then((m) => { setUsed(m); setOpen(true); }, () => toast("Couldn't open this. Check your connection and try again", { tone: 'problem' })); };
  return (
    <>
      {cloneElement(trigger, {
        ref: button, 'aria-haspopup': 'menu', 'aria-expanded': open, onPointerEnter: () => void loadMenus().catch(() => {}), onClick: (e: MouseEvent) => (open ? setOpen(false) : show(e.detail === 0)),
        onKeyDown: (e: KeyboardEvent) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); show(true); } },
      })}
      {used && <Parts value={used.parts}><used.MenuPopup button={button} byKey={byKey} open={open} onOpen={setOpen} align={align} side={side}>{children}</used.MenuPopup></Parts>}
    </>
  );
}

export interface ItemProps { onClick?: () => void; href?: string; keys?: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; hint?: string; children: ReactNode }
export function MenuItem(p: ItemProps) { const { Item } = useParts(); return <Item {...p} />; }
export function MenuLine() { const { Line } = useParts(); return <Line />; }
export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="px-2 pt-1.5 pb-1 text-small text-ink-3">{children}</div>;

export interface Choice<V extends string> { value: V; label: string; hint?: string }
export interface ChoicesProps<V extends string> { value: V; onChange: (v: V) => void; choices: readonly Choice<V>[]; label?: string }
/** One of a few, inside a menu. The chosen one has a tick. */
export function MenuChoices<V extends string>(p: ChoicesProps<V>) { const { Choices } = useParts(); return <Choices {...(p as unknown as ChoicesProps<string>)} />; }
