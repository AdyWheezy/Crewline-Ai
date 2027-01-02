import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { count } from '../../lib/time.ts';
import { dayName, named, say, ticks, type Bar, type Measure } from './usage.ts';

const HIGH = 176, TOP = 8, LEFT = 44, FOOT = 24;
const FILL = ['var(--ink)', 'var(--line-strong)'], NAMES = ['New tokens', 'Read again'];
/** A bar with round shoulders and flat feet. */
const shape = (x: number, y: number, w: number, h: number, r: number): string => { const q = Math.min(r, w / 2, h); return `M${x},${y + h}V${y + q}Q${x},${y} ${x + q},${y}H${x + w - q}Q${x + w},${y} ${x + w},${y + q}V${y + h}Z`; };

/** One bar for each day. Point at one, or focus the chart and use the arrow keys. The same numbers are in the table. */
export function DayChart({ bars, measure, label }: { bars: readonly Bar[]; measure: Measure; label: string }) {
  const box = useRef<HTMLDivElement>(null), [wide, setWide] = useState(0), [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current!, watch = new ResizeObserver(() => setWide(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const steps = ticks(Math.max(...bars.map((b) => b.total), 0), measure !== 'cost'), top = steps.at(-1)!, room = Math.max(0, wide - LEFT), slot = room / bars.length, w = Math.min(24, Math.max(2, slot * 0.62));
  const y = (n: number): number => TOP + HIGH - (n / top) * HIGH, x = (i: number): number => LEFT + slot * i + (slot - w) / 2, names = named(bars.length, room);
  const point = (e: PointerEvent<HTMLDivElement>): void => { const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - LEFT) / slot); setAt(i >= 0 && i < bars.length ? i : null); };
  const key = (e: KeyboardEvent): void => {
    const last = bars.length - 1, now = at ?? last, next = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 0, End: last }[e.key];
    if (e.key === 'Escape') setAt(null);
    if (next === undefined) return;
    e.preventDefault(); setAt(Math.min(last, Math.max(0, next)));
  };
  const bar = at === null ? undefined : bars[at];
  return (
    <div ref={box} role="group" aria-label={`${label}. Use the arrow keys to read each day`} tabIndex={0} className="relative rounded-control" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)} onKeyDown={key} onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setAt((n) => n ?? bars.length - 1); }} onBlur={() => setAt(null)}>
      <svg aria-hidden width={wide} height={TOP + HIGH + FOOT} className="block">
        {steps.map((n) => <g key={n}><line x1={LEFT} x2={wide} y1={Math.round(y(n)) + 0.5} y2={Math.round(y(n)) + 0.5} stroke={n ? 'var(--line)' : 'var(--line-strong)'} /><text x={LEFT - 8} y={y(n) + 4} textAnchor="end" className="fill-ink-3 text-key">{say(n, measure).replace(/\.00$/, '')}</text></g>)}
        {at !== null && <rect x={LEFT + slot * at} y={TOP} width={slot} height={HIGH} fill="var(--hover)" />}
        {wide > 0 && bars.map((b, i) => {
          let base = 0;
          const filled = b.parts.filter((n) => n > 0).length;
          return b.parts.map((n, p) => {
            const from = y(base), to = y(base += n), last = p === b.parts.length - 1 || filled === 1, gap = p > 0 && b.parts[0]! > 0 ? 2 : 0, h = Math.max(n > 0 ? 1 : 0, from - to - gap);
            return n > 0 && <path key={`${b.day}${p}`} d={shape(x(i), from - gap - h, w, h, last ? 4 : 0)} fill={FILL[p]} />;
          });
        })}
        {bars.map((b, i) => names.has(i) && <text key={b.day} x={Math.min(x(i) + w / 2, wide - 20)} y={TOP + HIGH + 17} textAnchor="middle" className="fill-ink-3 text-key">{dayName(b.day)}</text>)}
      </svg>
      {bar && (
        <div className="pointer-events-none absolute top-1 z-10 w-44 rounded-menu border bg-raised px-3 py-2 text-small shadow-menu" style={{ left: Math.min(Math.max(LEFT, x(at!) + w + 10 + 176 > wide ? x(at!) - 186 : x(at!) + w + 10), Math.max(0, wide - 176)) }}>
          <p className="text-ink-3">{dayName(bar.day, true)}</p>
          {!bar.known ? <p>Not reported</p> : measure === 'tokens' ? bar.parts.map((n, p) => <p key={p} className="flex items-center gap-2"><span className="size-2" style={{ background: FILL[p] }} /><span className="font-mid">{say(n, measure)}</span><span className="text-ink-2">{NAMES[p]!.toLowerCase()}</span></p>)
            : <p className="font-mid">{measure === 'runs' ? count(bar.total, 'run') : say(bar.total, measure)}</p>}
        </div>
      )}
      <p aria-live="polite" className="sr-only">{bar && `${dayName(bar.day, true)}: ${!bar.known ? 'not reported' : measure === 'tokens' ? `${say(bar.parts[0]!, measure)} new tokens, ${say(bar.parts[1]!, measure)} read again` : measure === 'runs' ? count(bar.total, 'run') : say(bar.total, measure)}`}</p>
    </div>
  );
}
/** What the two shades mean. */
export const Legend = () => <ul className="flex gap-4 text-small text-ink-2">{NAMES.map((n, i) => <li key={n} className="flex items-center gap-2"><span aria-hidden className="size-2.5" style={{ background: FILL[i] }} />{n}</li>)}</ul>;
