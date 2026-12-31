import { useLayoutEffect, useRef, type RefObject } from 'react';

/** When a row changes group it slides to its new place in 220ms, so the eye can follow it. Everything else is still. */
export function useSlide(list: RefObject<HTMLElement | null>, order: unknown): void {
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const base = el.getBoundingClientRect().top, calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const next = new Map<string, number>();
    for (const row of el.querySelectorAll<HTMLElement>('[data-row-id]')) {
      const id = row.dataset.rowId!, top = row.getBoundingClientRect().top - base, was = tops.current.get(id);
      next.set(id, top);
      if (!calm && was !== undefined && Math.abs(was - top) > 1) row.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,0,0,1)' });
    }
    tops.current = next;
  }, [list, order]);
}
