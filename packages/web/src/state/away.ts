import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { prefs, setPrefs } from './prefs.ts';

const AWAY = 15 * 60_000;
/** The moment "since you were last here" counts from. It moves only after a real absence, so the list doesn't empty itself while you read it. */
const since = createStore<{ at: string | null }>(() => ({ at: prefs.getState().seenAt }));
export const useSince = (): string | null => useStore(since, (s) => s.at);
export function noteVisible(visible: boolean, now = Date.now()): void {
  const seen = prefs.getState().seenAt;
  if (!visible) setPrefs({ seenAt: new Date(now).toISOString() });
  else if (seen && now - Date.parse(seen) > AWAY) since.setState({ at: seen });
}
