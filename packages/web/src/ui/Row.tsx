import type { KeyboardEventHandler, ReactNode } from 'react';
import { Link } from 'wouter';
import { cx } from '../lib/cx.ts';

export interface RowProps {
  title: ReactNode; href?: string; onOpen?: () => void;
  /** One sentence under the title. */
  line?: ReactNode; /** Left of the words, often a Strand. */ lead?: ReactNode; /** Right of the words: a time, a button. */ aside?: ReactNode;
  /** Under the words, on phones only. */ foot?: ReactNode;
  selected?: boolean; className?: string; /** Opens under the row, inside it. */ children?: ReactNode; id?: string; onKeyDown?: KeyboardEventHandler;
}
/**
 * One thing in a list. The whole row opens it, but the only link is the title, so screen readers and the tab key meet it once.
 * J and K move between rows. Buttons in `aside` and `children` stay above the link.
 */
export function Row({ title, href, onOpen, line, lead, aside, foot, selected, className, children, id, onKeyDown }: RowProps) {
  const cover = "outline-none after:absolute after:inset-0 after:content-['']";
  return (
    <li data-row-id={id} onKeyDown={onKeyDown} className={cx('relative border-t transition-colors has-[[data-row]:focus-visible]:outline-2 has-[[data-row]:focus-visible]:-outline-offset-2 has-[[data-row]:focus-visible]:outline-link',
      selected ? 'bg-sheet' : (href || onOpen) && 'hover:bg-hover', className)}>
      <div className="flex min-h-14 items-center gap-3.5 px-5 py-2.5 max-sm:px-4">
        {lead}
        <div className="min-w-0 flex-1">
          <div className="font-mid">{href ? <Link href={href} data-row="" aria-current={selected ? 'true' : undefined} onClick={onOpen} className={cover}>{title}</Link>
            : onOpen ? <button type="button" data-row="" onClick={onOpen} className={cx(cover, 'text-left')}>{title}</button> : title}</div>
          {line && <div className="text-small text-ink-3">{line}</div>}
        </div>
        {aside && <div className="relative z-10 flex shrink-0 flex-col items-end gap-0.5 text-small text-ink-3">{aside}</div>}
      </div>
      {foot && <div className="-mt-1 px-4 pb-3 sm:hidden">{foot}</div>}
      {children && <div className="relative z-10">{children}</div>}
    </li>
  );
}
/** Moves focus to the next or previous row on screen. */
export function stepRow(by: 1 | -1): boolean {
  const rows = [...document.querySelectorAll<HTMLElement>('[data-row]')].filter((r) => r.offsetParent);
  if (!rows.length) return false;
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const from = at >= 0 ? at + by : Math.max(0, rows.findIndex((r) => r.ariaCurrent === 'true'));
  const next = rows[Math.min(rows.length - 1, Math.max(0, from))]!;
  next.focus();
  next.closest('li')?.scrollIntoView({ block: 'nearest' });
  return true;
}
