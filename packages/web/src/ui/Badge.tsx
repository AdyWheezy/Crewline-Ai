import type { ReactNode } from 'react';
import { cx } from '../lib/cx.ts';

const LOOK = { plain: 'border border-line text-ink-2', you: 'bg-you text-you-ink', pass: 'bg-pass-wash text-pass', fail: 'bg-fail-wash text-fail' };
/** One or two words that set a thing apart. If a plain word in the sentence would do, use that. */
export const Badge = ({ look = 'plain', className, children }: { look?: keyof typeof LOOK; className?: string; children: ReactNode }) =>
  <span className={cx('inline-flex h-5 items-center rounded-control px-1.5 text-key font-mid whitespace-nowrap', LOOK[look], className)}>{children}</span>;

/** How many. Says nothing when there are none. */
export const Count = ({ n, look = 'plain', label }: { n: number; look?: 'plain' | 'you'; label?: string }) => n > 0 ? (
  <span aria-label={label} className={cx('num', look === 'you' ? 'inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-control bg-you px-1 text-key font-strong text-you-ink' : 'font-normal text-ink-3')}>{n}</span>
) : null;
