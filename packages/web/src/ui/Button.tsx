import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from '../lib/cx.ts';
import { Tooltip } from './Tooltip.tsx';

export type ButtonLook = 'main' | 'plain' | 'quiet' | 'danger' | 'you';
const LOOK: Record<ButtonLook, string> = {
  main: 'bg-act text-act-ink border-act hover:opacity-88',
  plain: 'border-line-strong text-ink hover:bg-hover',
  quiet: 'border-transparent text-ink-2 hover:text-ink hover:bg-hover',
  danger: 'border-fail text-fail hover:bg-fail-wash',
  // Only for something that waits on a person.
  you: 'bg-you text-you-ink border-you hover:opacity-88',
};
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  look?: ButtonLook; size?: 'md' | 'sm';
  /** The action is on its way. Keeps its size and its words, and ignores more clicks. */
  busy?: boolean;
  /** Why it can't be used right now. The button stays reachable and says so, instead of being silently grey. */
  why?: string | null;
  icon?: ReactNode; ref?: Ref<HTMLButtonElement>;
}
export function Button({ look = 'plain', size = 'md', busy, why, icon, className, children, onClick, type = 'button', ...rest }: ButtonProps) {
  const off = busy || !!why;
  const button = (
    <button
      type={type} data-look={look} aria-disabled={off || undefined} aria-busy={busy || undefined} onClick={off ? (e) => e.preventDefault() : onClick}
      className={cx('inline-flex shrink-0 items-center justify-center gap-1.5 rounded-control border font-mid whitespace-nowrap select-none transition-[background-color,opacity] active:opacity-70',
        'disabled:pointer-events-none disabled:opacity-45 aria-disabled:cursor-default aria-disabled:opacity-45 pointer-coarse:min-h-11',
        size === 'sm' ? 'h-7 px-2.5 text-small' : 'h-9 px-3.5 text-ui', LOOK[look], className)}
      {...rest}
    >{icon}{children}</button>
  );
  // Always wrapped, so a button that becomes usable stays the same element and keeps the focus.
  return <Tooltip text={why ?? null} say>{button}</Tooltip>;
}
