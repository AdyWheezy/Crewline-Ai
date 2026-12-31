import { useLayoutEffect, useRef, useState } from 'react';
import type { Stroke } from '../state/say.ts';
import { cx } from '../lib/cx.ts';

const GAP = 6, MARGIN = 5, MAX = 6;
const COLOUR: Record<Stroke['end'], string> = { none: 'fill-ink-2', you: 'fill-ink-2', stop: 'fill-ink-3', queued: 'fill-ink-3', fail: 'fill-fail', main: 'fill-pass' };

/**
 * A job as a drawing: one stroke for each task, running through plan, build, check and merge towards `main` on the right.
 * Only merged work touches it. Decorative for screen readers: the sentence beside it says the same.
 */
export function Strand({ strokes, width = 140, className }: { strokes: readonly Stroke[]; width?: number | 'fill'; className?: string }) {
  return width === 'fill' ? <Fill strokes={strokes} className={className} /> : <Draw strokes={strokes} width={width} className={className} />;
}
/** Measured, not stretched: a stretched drawing would bend the squares and crosses. */
function Fill({ strokes, className }: { strokes: readonly Stroke[]; className?: string }) {
  const box = useRef<HTMLSpanElement>(null), [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current!;
    setWidth(Math.floor(el.clientWidth));
    const seen = new ResizeObserver(() => setWidth(Math.floor(el.clientWidth)));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return <span ref={box} className={cx('block min-h-4', className)}>{width > 0 && <Draw strokes={strokes} width={width} />}</span>;
}
function Draw({ strokes, width, className }: { strokes: readonly Stroke[]; width: number; className?: string }) {
  // Above six, the ones furthest behind matter most.
  const shown = strokes.length > MAX ? [...strokes].sort((a, b) => a.at - b.at).slice(0, MAX - 1) : strokes;
  const more = strokes.length - shown.length;
  const height = Math.max(16, (shown.length - 1) * GAP + MARGIN * 2), top = (height - (shown.length - 1) * GAP) / 2;
  const main = width - 2, zone = (main - 4) / 4;
  return (
    <span aria-hidden className={cx('relative block shrink-0', className)} style={{ width, height }}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block overflow-visible">
        {[1, 2, 3].map((i) => <path key={i} d={`M${Math.round(i * zone) + 0.5} 0V${height}`} className="stroke-line" />)}
        <path d={`M${main} 0V${height}`} strokeWidth={2.5} className="stroke-ink" />
        {shown.map((s, i) => {
          const y = top + i * GAP, x = s.end === 'main' ? main - 1 : s.end === 'queued' ? 3 : s.at * zone;
          return (
            <g key={i}>
              <rect y={y - 1.25} width={main} height={2.5} className={cx('origin-left transition-transform duration-220', COLOUR[s.end])} style={{ transform: `scaleX(${x / main})` }} />
              <g className="transition-transform duration-220" style={{ transform: `translate(${x}px, ${y}px)` }}>
                {s.end === 'you' && <rect x={-3.5} y={-3.5} width={7} height={7} className="fill-you stroke-you-ink" />}
                {s.end === 'fail' && <path d="M-3 -3l6 6m0 -6l-6 6" strokeWidth={2} className="stroke-fail" />}
                {s.end === 'stop' && <path d="M0 -3.5v7" strokeWidth={2} className="stroke-ink-3" />}
              </g>
            </g>
          );
        })}
      </svg>
      {more > 0 && <span className="absolute -bottom-4 left-0 text-key text-ink-3">+{more}</span>}
    </span>
  );
}
