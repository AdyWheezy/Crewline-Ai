import { cx } from '../lib/cx.ts';

export type Mark = 'you' | 'pass' | 'fail' | 'working' | 'waiting' | 'stopped';
const COLOUR: Record<Mark, string> = { you: 'text-ink', pass: 'text-pass', fail: 'text-fail', working: 'text-ink-2', waiting: 'text-ink-3', stopped: 'text-ink-3' };
/** A small shape for a state. Each has its own shape, so colour is never the only clue. Always put the word beside it. */
export function StateMark({ mark, className }: { mark: Mark; className?: string }) {
  return (
    <svg aria-hidden width={12} height={12} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2} className={cx('inline-block shrink-0', COLOUR[mark], className)}>
      {mark === 'you' && <rect x={2} y={2} width={8} height={8} strokeWidth={1} className="fill-you stroke-you-ink" />}
      {mark === 'pass' && <path d="M1.5 6.5l3 3 6-7" />}
      {mark === 'fail' && <path d="M2 2l8 8m0-8l-8 8" />}
      {mark === 'working' && <path d="M1 6h7m-2.5-3l3 3-3 3" strokeWidth={1.75} />}
      {mark === 'waiting' && <circle cx={6} cy={6} r={4} strokeWidth={1.5} />}
      {mark === 'stopped' && <path d="M2 6h8" />}
    </svg>
  );
}
