import { Tabs as Base } from '@base-ui/react/tabs';
import type { ReactNode } from 'react';
import { cx } from '../lib/cx.ts';

export interface TabItem<V extends string> { value: V; label: string; count?: number; /** A small yellow square: something here waits for you. */ you?: boolean }
export const TAB = 'relative -mb-px flex h-9 shrink-0 items-center gap-1.5 border-b-2 text-ui whitespace-nowrap transition-colors pointer-coarse:h-11';
export const TAB_ON = 'border-ink font-strong text-ink', TAB_OFF = 'border-transparent text-ink-2 hover:text-ink';

/** Tabs that show one panel at a time. Put a TabPanel in `children` for each. */
export function Tabs<V extends string>({ value, onChange, items, label, className, listClassName, children }: {
  value: V; onChange: (v: V) => void; items: readonly TabItem<V>[]; label: string; className?: string; listClassName?: string; children?: ReactNode;
}) {
  return (
    <Base.Root value={value} onValueChange={(v) => onChange(v as V)} className={className}>
      <Base.List aria-label={label} activateOnFocus={false} className={cx('flex gap-5 overflow-x-auto border-b [scrollbar-width:none]', listClassName)}>
        {items.map((t) => (
          <Base.Tab key={t.value} value={t.value} className={cx(TAB, t.value === value ? TAB_ON : TAB_OFF, 'focus-visible:-outline-offset-2')}>
            {t.label}{t.count ? <span className="num font-normal text-ink-3">{t.count}</span> : null}
            {t.you && <span className="size-2 border border-you-ink bg-you dark:border-0"><span className="sr-only">needs you</span></span>}
          </Base.Tab>
        ))}
      </Base.List>
      {children}
    </Base.Root>
  );
}
export const TabPanel = ({ value, className, children }: { value: string; className?: string; children: ReactNode }) =>
  <Base.Panel value={value} className={cx('outline-none', className)}>{children}</Base.Panel>;
