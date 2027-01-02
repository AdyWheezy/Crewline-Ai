import type { Run } from '@crewline/protocol';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../../lib/cx.ts';
import { firstLine } from '../../../lib/format.ts';
import { clock } from '../../../lib/time.ts';
import { useRun } from '../../../state/hooks.ts';
import { Button } from '../../../ui/Button.tsx';
import { Markdown } from '../../../ui/Markdown.tsx';
import { EmptyLine, Skeleton } from '../../../ui/Quiet.tsx';
import { useView } from '../view.ts';
import { linesOf, type Level, type Line } from './logLines.ts';
import { LogRow } from './LogRow.tsx';

const NEAR = 48;
/** What an agent did, as it happens. Stays at the newest line until you scroll up, and says so when more came in below. */
export function Log({ run, level, framed }: { run: Run; level: Level; framed: boolean }) {
  const { scroller: page } = useView(), { steps, writing, more, loading, older } = useRun(run.id), live = run.status !== 'ended';
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set()), lines = useMemo(() => linesOf(steps, level, flipped), [steps, level, flipped]);
  const own = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null), box = framed ? own : page;
  const [margin, setMargin] = useState(0), [atEnd, setAtEnd] = useState(true), stick = useRef(true), seen = useRef(0), fetching = useRef(false);
  const keyOf = useCallback((i: number) => lines[i]!.key, [lines]);
  const v = useVirtualizer({
    count: lines.length, getScrollElement: () => box.current, estimateSize: (i) => guess(lines[i]!), getItemKey: keyOf, overscan: 12, scrollMargin: margin,
    // Older lines are added on top, and what somebody reads must not move.
    anchorTo: 'end',
  });
  const flip = useCallback((key: string) => setFlipped((had) => { const next = new Set(had); if (!next.delete(key)) next.add(key); return next; }), []);
  useEffect(() => setFlipped(new Set()), [level]);

  useLayoutEffect(() => { const el = list.current, b = box.current; if (el && b) setMargin(Math.round(el.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop)); }, [box, more, lines.length > 0, loading]);
  const total = v.getTotalSize();
  const down = useCallback((): void => { const b = box.current; if (b) b.scrollTop = b.scrollHeight; }, [box]);
  // After every change in height, not only after a new line: a line that is being written grows as well.
  useLayoutEffect(() => { if (stick.current) { down(); seen.current = steps.at(-1)?.n ?? 0; } }, [total, writing, steps, margin, down]);
  useEffect(() => {
    const b = box.current;
    if (!b) return;
    let last = b.scrollTop;
    const onScroll = (): void => {
      const near = b.scrollHeight - b.clientHeight - b.scrollTop < NEAR;
      // Only a move upwards lets go of the end. The page getting longer isn't one.
      if (near) stick.current = true; else if (b.scrollTop < last - 1) stick.current = false;
      last = b.scrollTop;
      setAtEnd(stick.current);
    };
    b.addEventListener('scroll', onScroll, { passive: true });
    const grown = new ResizeObserver(() => { if (stick.current) down(); });
    grown.observe(b);
    return () => { b.removeEventListener('scroll', onScroll); grown.disconnect(); };
  }, [box, down]);
  const load = async (): Promise<void> => { if (fetching.current) return; fetching.current = true; try { await older(); } catch { /* the button stays, to try again */ } finally { fetching.current = false; } };
  const fresh = atEnd ? 0 : steps.filter((s) => s.n > seen.current).length;

  const body = (
    <div role="log" aria-live="off" aria-label={`What ${run.agentName} did`} className="py-2">
      {more && <button type="button" onClick={() => void load()} className="mb-1 rounded-control px-1.5 py-1 text-small text-link underline underline-offset-2 pointer-coarse:min-h-11">Show what came before</button>}
      {!lines.length && !writing && (loading ? <Skeleton lines={4} label="Loading the log" /> : <EmptyLine>{live ? 'Just started.' : 'Nothing was written down.'}</EmptyLine>)}
      <div ref={list} className="relative" style={{ height: total }}>
        {v.getVirtualItems().map((item) => (
          <div key={item.key} data-index={item.index} ref={v.measureElement} className="absolute top-0 left-0 w-full" style={{ transform: `translateY(${item.start - margin}px)` }}>
            <LogRow line={lines[item.index]!} time={timeOf(lines, item.index)} onFlip={flip} />
          </div>
        ))}
      </div>
      {live && writing && <div className="py-1 pl-17 @max-[560px]:pl-0"><Markdown text={writing} className="max-w-[72ch] text-ink-2" /></div>}
      {!live && run.error && <p className="mt-2 border-t pt-2 text-small text-ink-2">{firstLine(run.error, 300)}</p>}
    </div>
  );
  const jump = !atEnd && <Button size="sm" look="main" onClick={() => { stick.current = true; setAtEnd(true); down(); }}>{fresh ? `${fresh} new, go to the latest` : 'Go to the latest'}</Button>;
  if (!framed) return <>{body}{jump && <div className="sticky bottom-3 z-10 flex justify-center">{jump}</div>}</>;
  return <div className="relative min-h-0 flex-1"><div ref={own} tabIndex={0} className={cx('h-full overflow-y-auto focus-visible:-outline-offset-2')}>{body}</div>{jump && <div className="absolute inset-x-0 bottom-3 flex justify-center">{jump}</div>}</div>;
}
/** The time, unless the line above has the same. */
const timeOf = (lines: readonly Line[], i: number): string | null => { const now = clock(lines[i]!.at); return i > 0 && clock(lines[i - 1]!.at) === now ? null : now; };
const guess = (l: Line): number => (l.roll ? 28 : l.step.kind === 'message' ? 28 + Math.ceil((l.step.body ?? l.step.title).length / 90) * 20 : l.open && l.step.body ? 200 : 28);
