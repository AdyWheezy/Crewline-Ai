import { createStore } from 'zustand/vanilla';

/** Choices that belong to this browser, not to the person's account. */
export interface Prefs {
  theme: 'system' | 'light' | 'dark';
  /** Single-letter shortcuts. */
  keys: boolean;
  notify: boolean;
  /** Which project is in view. Null is all of them. */
  projectId: string | null;
  listHidden: boolean;
  /** When this browser last had the app on screen, for "since you were last here". */
  seenAt: string | null;
  /** The list that was open last, so it stays beside a job. */
  list: 'now' | 'jobs';
  planMode: 'auto' | 'always' | 'never';
}
const FIRST: Prefs = { theme: 'system', keys: true, notify: false, projectId: null, listHidden: false, seenAt: null, list: 'now', planMode: 'auto' };
const KEY = 'crewline.prefs';
const read = (): Prefs => { try { return { ...FIRST, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) }; } catch { return FIRST; } };

export const prefs = createStore<Prefs>(read);
export function setPrefs(patch: Partial<Prefs>): void {
  prefs.setState(patch);
  try { localStorage.setItem(KEY, JSON.stringify(prefs.getState())); } catch { /* private windows may refuse: it still works until the page closes */ }
  if (patch.theme) applyTheme(patch.theme);
}
export function applyTheme(theme: Prefs['theme']): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
