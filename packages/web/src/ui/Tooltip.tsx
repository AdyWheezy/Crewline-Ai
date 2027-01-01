import { cloneElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { Kbd } from './Kbd.tsx';

type Handler = (e: never) => void;
type Props = Record<string, unknown>;
const GAP = 6, EDGE = 8, WAIT = 400;

/**
 * A few words about the control it wraps, on hover and on keyboard focus. Never the only place something is said: with `say`,
 * screen readers hear it too. Escape closes it, and the pointer may move onto it.
 */
export function Tooltip({ text, keys, say, children }: { text: string | null; keys?: string; say?: boolean; children: ReactElement<Props> }) {
  const [over, setOver] = useState<HTMLElement | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), id = useId(), props = children.props;
  const later = useCallback((el: HTMLElement | null, ms: number): void => { clearTimeout(timer.current); timer.current = setTimeout(() => setOver(el), ms); }, []);
  const hide = useCallback((): void => { clearTimeout(timer.current); setOver(null); }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  const also = (name: string, own: (e: { currentTarget: HTMLElement; pointerType?: string }) => void) => (e: never): void => { (props[name] as Handler | undefined)?.(e); own(e); };
  const wrapped = cloneElement(children, {
    onPointerEnter: also('onPointerEnter', (e) => { if (text && e.pointerType === 'mouse') later(e.currentTarget, WAIT); }),
    onPointerLeave: also('onPointerLeave', () => later(null, 80)),
    onPointerDown: also('onPointerDown', hide),
    onFocus: also('onFocus', (e) => { if (text && e.currentTarget.matches(':focus-visible')) later(e.currentTarget, WAIT); }),
    onBlur: also('onBlur', hide),
    ...(say && text ? { 'aria-describedby': id } : {}),
  });
  return (
    <>
      {wrapped}
      {say && text && <span id={id} hidden>{text}</span>}
      {over && text && createPortal(<Tip by={over} onHide={hide} onKeep={() => clearTimeout(timer.current)} onLeave={() => later(null, 80)}>{text}{keys && <Kbd keys={keys} onDark />}</Tip>, document.body)}
    </>
  );
}

function Tip({ by, children, onHide, onKeep, onLeave }: { by: HTMLElement; children: React.ReactNode; onHide: () => void; onKeep: () => void; onLeave: () => void }) {
  const box = useRef<HTMLDivElement>(null), [at, setAt] = useState<CSSProperties>({ left: 0, top: 0, visibility: 'hidden' });
  useLayoutEffect(() => {
    const b = by.getBoundingClientRect(), t = box.current!.getBoundingClientRect(), under = b.bottom + GAP;
    setAt({ left: Math.max(EDGE, Math.min(innerWidth - t.width - EDGE, b.left + (b.width - t.width) / 2)), top: under + t.height + EDGE > innerHeight ? b.top - GAP - t.height : under });
  }, [by]);
  useEffect(() => {
    const on = new AbortController(), { signal } = on;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') onHide(); }, { signal, capture: true });
    document.addEventListener('scroll', onHide, { signal, capture: true });
    return () => on.abort();
  }, [onHide]);
  return <div ref={box} aria-hidden onPointerEnter={onKeep} onPointerLeave={onLeave} style={at} className="fixed z-70 flex w-max max-w-72 items-center gap-2 rounded-control bg-act px-2 py-1 text-small text-act-ink">{children}</div>;
}
