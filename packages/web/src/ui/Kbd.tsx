import { cx } from '../lib/cx.ts';
import { isMac } from '../lib/format.ts';

const mac = isMac();
const NAMES: Record<string, string> = { mod: mac ? '⌘' : 'Ctrl', enter: mac ? '⏎' : 'Enter', shift: mac ? '⇧' : 'Shift' };
/** A key, or keys held together: "C", "mod+K". Hidden from screen readers, which have their own way to say it. */
export function Kbd({ keys, onDark, className }: { keys: string; onDark?: boolean; className?: string }) {
  return (
    <kbd aria-hidden className={cx('inline-flex h-5 min-w-5 items-center justify-center rounded-control border px-1 text-key font-normal whitespace-nowrap', onDark ? 'border-current/40' : 'border-line-strong text-ink-2', className)}>
      {keys.split('+').map((k) => NAMES[k.toLowerCase()] ?? k).join(mac ? '' : ' ')}
    </kbd>
  );
}
