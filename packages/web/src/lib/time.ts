const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const pad = (n: number): string => String(n).padStart(2, '0');
const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);
/** Whole calendar days between two moments, so a clock change doesn't turn yesterday into today. */
const daysBetween = (a: number, b: number): number => Math.round((midnight(b) - midnight(a)) / DAY);
const locale = (): string | undefined => (typeof navigator === 'undefined' ? undefined : navigator.language);

/** How long something took or has been going: 40s, 12m, 1h 04m, 3d. */
export function span(ms: number): string {
  if (ms < MIN) return `${Math.max(0, Math.floor(ms / 1000))}s`;
  if (ms < HOUR) return `${Math.floor(ms / MIN)}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ${pad(Math.floor((ms % HOUR) / MIN))}m`;
  return `${Math.floor(ms / DAY)}d`;
}
/** The age of something, short enough for the end of a row: now, 12m, 3h, 2d. */
export function age(at: string, now: number): string {
  const ms = now - Date.parse(at);
  if (!(ms >= MIN)) return 'now';
  if (ms < HOUR) return `${Math.floor(ms / MIN)}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`;
  if (ms < 30 * DAY) return `${Math.floor(ms / DAY)}d`;
  return date(at, now);
}
/** The same in a sentence: just now, 12 minutes ago, yesterday, 3 March. */
export function ago(at: string, now: number): string {
  const ms = now - Date.parse(at);
  if (!(ms >= MIN)) return 'just now';
  if (ms < HOUR) return `${count(Math.floor(ms / MIN), 'minute')} ago`;
  const days = daysBetween(Date.parse(at), now);
  if (days === 0 || ms < 6 * HOUR) return `${count(Math.floor(ms / HOUR), 'hour')} ago`;
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return date(at, now);
}
export const clock = (at: string): string => new Date(at).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
export const date = (at: string, now: number): string =>
  new Date(at).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
/** When something finished: 08:12, Yesterday, 3 Mar. */
export function moment(at: string, now: number): string {
  const days = daysBetween(Date.parse(at), now);
  return days <= 0 ? clock(at) : days === 1 ? 'Yesterday' : date(at, now);
}
/** When something will happen: at 15:40, tomorrow at 09:00, on 3 Mar. */
export function until(at: string, now: number): string {
  const days = daysBetween(now, Date.parse(at));
  return days <= 0 ? `at ${clock(at)}` : days === 1 ? `tomorrow at ${clock(at)}` : `on ${date(at, now)}`;
}
export const full = (at: string): string => new Date(at).toLocaleString(locale(), { dateStyle: 'full', timeStyle: 'short' });
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
