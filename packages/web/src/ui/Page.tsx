import type { ReactNode } from 'react';
import { useTitle } from '../state/ui.ts';
import { cx } from '../lib/cx.ts';

/** The frame of a full-width page: its name, what you can do here, then the content. */
export function Page({ title, about, actions, children, wide }: { title: string; about?: ReactNode; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  useTitle(title);
  return (
    <div className={cx('px-5 pt-4 pb-16 max-sm:px-4', !wide && 'max-w-5xl')}>
      <header className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1"><h1 className="text-title font-strong">{title}</h1>{about && <p className="mt-0.5 max-w-[66ch] text-ui text-ink-3">{about}</p>}</div>
        {actions}
      </header>
      <div className="mt-4">{children}</div>
    </div>
  );
}
/** A heading inside a page, with an optional count and action. */
export function Section({ title, count, actions, about, className, children }: { title: string; count?: number; actions?: ReactNode; about?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <section aria-label={title} className={cx('mt-8 first:mt-0', className)}>
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="min-w-32 flex-1 text-ui font-strong">{title}{count !== undefined && <span className="num ml-2 font-normal text-ink-3">{count}</span>}</h2>{actions}
      </div>
      {about && <p className="max-w-[66ch] text-small text-ink-3">{about}</p>}
      <div className="mt-1.5">{children}</div>
    </section>
  );
}
