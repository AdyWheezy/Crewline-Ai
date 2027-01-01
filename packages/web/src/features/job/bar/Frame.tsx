import type { ReactNode } from 'react';
import { cx } from '../../../lib/cx.ts';

/** The strip at the bottom of a job: what is being decided on the left, what you can do about it on the right. The yellow edge says it waits for you. */
export function Frame({ you, title, about, corner, actions, children, label }: { you?: boolean; title: ReactNode; about?: ReactNode; /** Beside the title, for what is seldom needed. */ corner?: ReactNode; actions?: ReactNode; /** Under the title and above the buttons, over the whole width. */ children?: ReactNode; label: string }) {
  return (
    <section aria-label={label} className={cx('@container shrink-0 bg-raised', you ? 'arrive border-t-2 border-you' : 'border-t')}>
      <div className="flex max-h-[62dvh] flex-col gap-3 px-8 py-3.5 max-sm:px-4 max-sm:py-3">
        <div className={cx('flex gap-3', corner ? 'items-center' : 'min-h-0 flex-col @min-[620px]:flex-row @min-[620px]:items-center @min-[620px]:gap-6')}>
          <div className="min-w-0 flex-1"><h2 className="text-ui font-strong text-pretty">{title}</h2>{about && <div className="max-w-[80ch] text-small text-pretty text-ink-3">{about}</div>}</div>
          {corner}
          {!children && actions && <Actions>{actions}</Actions>}
        </div>
        {children && <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 pb-0.5">{children}</div>}
        {children && actions && <Actions>{actions}</Actions>}
      </div>
    </section>
  );
}
export const Actions = ({ children }: { children: ReactNode }) => <div data-decide="" className="flex shrink-0 flex-wrap items-center gap-2 max-sm:*:[button]:flex-auto max-sm:*:[button[data-small]]:flex-none">{children}</div>;
