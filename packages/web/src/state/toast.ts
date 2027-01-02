import { createStore } from 'zustand/vanilla';

export interface Toast { id: number; text: string; tone: 'plain' | 'problem'; action?: { label: string; run: () => void } }
export const toasts = createStore<{ items: Toast[] }>(() => ({ items: [] }));
let last = 0;
/** One short sentence at the bottom of the screen. Give `undo` whenever the thing can be undone. */
export function toast(text: string, opts: { undo?: () => void; action?: Toast['action']; tone?: Toast['tone'] } = {}): number {
  const id = ++last;
  const action = opts.action ?? (opts.undo && { label: 'Undo', run: opts.undo });
  // The same sentence twice in a row is one message, not two.
  toasts.setState(({ items }) => ({ items: [...items.filter((t) => t.text !== text), { id, text, tone: opts.tone ?? 'plain', action }].slice(-3) }));
  return id;
}
export const dismiss = (id: number): void => toasts.setState(({ items }) => ({ items: items.filter((t) => t.id !== id) }));
