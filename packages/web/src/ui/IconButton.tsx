import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from '../lib/cx.ts';
import { Tooltip } from './Tooltip.tsx';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Said by screen readers and shown on hover. Always needed: an icon alone is a guess. */
  label: string; keys?: string; size?: 'md' | 'sm'; children: ReactNode; ref?: Ref<HTMLButtonElement>;
}
/** For dense toolbars. Anywhere with room, use a Button with words. */
export function IconButton({ label, keys, size = 'md', className, type = 'button', children, ...rest }: IconButtonProps) {
  return (
    <Tooltip text={label} keys={keys}>
      <button type={type} aria-label={label} {...rest}
        className={cx('inline-flex shrink-0 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-hover hover:text-ink active:opacity-70 disabled:pointer-events-none disabled:opacity-45',
          'pointer-coarse:size-11', size === 'sm' ? 'size-7' : 'size-9', className)}
      >{children}</button>
    </Tooltip>
  );
}
