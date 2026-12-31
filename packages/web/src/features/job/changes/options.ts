import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

/** How this browser shows code. `wrap` is null until somebody chooses: phones wrap, wide screens don't. */
export interface DiffView { split: boolean; wrap: boolean | null }
const KEY = 'crewline.diff';
const read = (): DiffView => { try { return { split: false, wrap: null, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<DiffView>) }; } catch { return { split: false, wrap: null }; } };
const view = createStore<DiffView>(read);
export const useDiffView = (): DiffView => useStore(view);
export function setDiffView(patch: Partial<DiffView>): void {
  view.setState(patch);
  try { localStorage.setItem(KEY, JSON.stringify(view.getState())); } catch { /* it still works until the page closes */ }
}
