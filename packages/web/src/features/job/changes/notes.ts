import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

export interface LineNote { id: number; path: string; line: number | null; text: string }
/** What somebody is writing about one candidate. Nothing is sent until they press Send. */
export interface Draft { comments: LineNote[]; text: string }
interface Kept {
  /** By the id of a candidate, or of a decision that has none. */
  drafts: Record<string, Draft>;
  /** Files marked as viewed, by task and path. The value is the change they saw. */
  viewed: Record<string, string>;
  /** The candidate each task was last looked at with, and the one before that. */
  looked: Record<string, { now: string; before: string | null }>;
}
const KEY = 'crewline.notes', MANY = 400, EMPTY: Draft = { comments: [], text: '' };
const none = (): Kept => ({ drafts: {}, viewed: {}, looked: {} });
const read = (): Kept => { try { return { ...none(), ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Kept>) }; } catch { return none(); } };
const store = createStore<Kept>(read);

/** Keeps the newest, so years of reviews don't fill the browser's storage. */
const trim = <T>(rows: Record<string, T>): Record<string, T> => { const all = Object.entries(rows); return all.length > MANY ? Object.fromEntries(all.slice(-MANY)) : rows; };
function keep(patch: Partial<Kept>): void {
  store.setState(patch);
  const { drafts, viewed, looked } = store.getState();
  try { localStorage.setItem(KEY, JSON.stringify({ drafts: trim(drafts), viewed: trim(viewed), looked: trim(looked) })); } catch { /* it still works until the page closes */ }
}

export const draftOf = (key: string): Draft => store.getState().drafts[key] ?? EMPTY;
export const useDraft = (key: string): Draft => useStore(store, (s) => s.drafts[key] ?? EMPTY);
export function saveDraft(key: string, patch: Partial<Draft>): void {
  const next = { ...draftOf(key), ...patch }, { [key]: _, ...drafts } = store.getState().drafts;
  keep({ drafts: next.comments.length || next.text.trim() ? { ...drafts, [key]: next } : drafts });
}
/** Which decision has its "Ask for changes" open. The bar is drawn afresh when an answer doesn't arrive, and the words must still be on screen then. */
const asked = createStore<{ id: string | null }>(() => ({ id: null }));
export const useAsking = (id: string): [boolean, (on: boolean) => void] => [useStore(asked, (s) => s.id === id), (on) => { if (on || asked.getState().id === id) asked.setState({ id: on ? id : null }); }];
export const addNote = (key: string, note: Omit<LineNote, 'id'>): void => { const had = draftOf(key).comments; saveDraft(key, { comments: [...had, { ...note, id: Math.max(0, ...had.map((c) => c.id)) + 1 }] }); };
export const changeNote = (key: string, id: number, text: string): void => saveDraft(key, { comments: draftOf(key).comments.map((c) => (c.id === id ? { ...c, text } : c)) });
export const dropNote = (key: string, id: number): void => saveDraft(key, { comments: draftOf(key).comments.filter((c) => c.id !== id) });

export const useViewed = (): Record<string, string> => useStore(store, (s) => s.viewed);
export function setViewed(taskId: string, path: string, mark: string | null): void {
  const key = `${taskId} ${path}`, { [key]: _, ...viewed } = store.getState().viewed;
  keep({ viewed: mark ? { ...viewed, [key]: mark } : viewed });
}

/** Remembers that a candidate was on screen. Looking at it again changes nothing. */
export function noteLooked(taskId: string, candidateId: string): void {
  const had = store.getState().looked[taskId];
  if (had?.now === candidateId) return;
  const { [taskId]: _, ...looked } = store.getState().looked;
  keep({ looked: { ...looked, [taskId]: { now: candidateId, before: had?.now ?? null } } });
}
export const useLooked = (taskId: string | null): { now: string; before: string | null } | null => useStore(store, (s) => (taskId ? s.looked[taskId] ?? null : null));
