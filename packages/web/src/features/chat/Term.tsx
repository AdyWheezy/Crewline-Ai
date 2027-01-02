import { memo, useEffect, useRef } from 'react';
import { cx } from '../../lib/cx.ts';
import { useRun } from '../../state/hooks.ts';
import { termLines } from './feed.ts';
import { tint } from './parts.tsx';

/** The last few things an agent said and ran, live. It keeps its height, so nothing around it moves while lines arrive. */
export const Term = memo(function Term({ runId, rows, hue, className, onStep }: { runId: string; rows: number; hue: string; className?: string; /** Called for each new thing the agent does. */ onStep?: () => void }) {
  const { steps, writing } = useRun(runId), lines = termLines(steps, writing, rows), last = steps.at(-1)?.n ?? 0, seen = useRef<number | null>(null), tell = useRef(onStep);
  tell.current = onStep;
  useEffect(() => { if (seen.current !== null && last > seen.current) tell.current?.(); seen.current = last; }, [last]);
  return (
    <div role="log" aria-label="What it is doing now" aria-live="off" className={cx('term', className)} style={{ height: `calc(${rows} * 1.3125rem + 0.625rem)`, ...tint(hue) }}>
      {lines.length ? lines.map((l, i) => <div key={l.key} className={l.look}>{l.text}{i === lines.length - 1 && <i className="cur" />}</div>) : <div className="dim">Starting<i className="cur" /></div>}
    </div>
  );
});
