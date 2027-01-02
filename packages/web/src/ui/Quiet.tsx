import type { ReactNode } from 'react';
import { cx } from '../lib/cx.ts';

/** Says in one line that there is nothing here, and what to do about it. */
export const EmptyLine = ({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) =>
  <p className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-ui text-ink-3', className)}>{children}{action}</p>;

/** A still, grey shape. Only for the first time something is asked for: after that, show what was known. */
export const Skeleton = ({ lines = 3, label = 'Loading', className }: { lines?: number; label?: string; className?: string }) => (
  <div role="status" aria-label={label} className={cx('flex flex-col gap-3 py-3', className)}>
    {Array.from({ length: lines }, (_, i) => <span key={i} className="h-3 rounded-control bg-line" style={{ width: `${[72, 48, 60, 38][i % 4]}%` }} />)}
  </div>
);
/** Something went wrong here, and only here. */
export const Problem = ({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) => (
  <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-ui"><span className="text-fail">{children}</span>
    {onRetry && <button type="button" onClick={onRetry} className="text-link underline underline-offset-2">Try again</button>}</p>
);
