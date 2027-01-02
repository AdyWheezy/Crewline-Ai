import type { AuthStep, AuthSteps, Me, Refusal, RefusalCode } from '@crewline/protocol';
import type { CommandInput, CommandName, CommandOutput } from '@crewline/protocol/commands';

/** Anything the server said no to. `message` is one plain sentence that can be shown as it is. */
export class ApiError extends Error {
  readonly code: RefusalCode | 'offline'; readonly field: string | null; readonly refusal: Refusal | null;
  constructor(code: RefusalCode | 'offline', message: string, refusal: Refusal | null = null) {
    super(message); this.name = 'ApiError'; this.code = code; this.field = refusal?.field ?? null; this.refusal = refusal;
  }
}
/** The sentence to show for any error at all. */
export const sayError = (err: unknown): string => (err instanceof ApiError ? err.message : 'Something went wrong. Try again.');

export type Backend = (path: string, init: { method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal }) => Promise<unknown>;

const KEY = 'crewline.key', KEY_HEADER = 'crewline-key';
let key: string | null = null;
const storedKey = (): string | null => { try { return localStorage.getItem(KEY); } catch { return null; } };
function keepKey(next: string): void {
  key = next;
  try { localStorage.setItem(KEY, next); } catch { /* it still works until the page closes */ }
}
/** Browsers show a cookie to every port of this computer, but keep storage apart. So the server also wants a key that only our own pages have. */
export const pageKey = (): string => (key = storedKey() ?? key) ?? 'new';

const http: Backend = async (path, { method, body, signal }) => {
  let res: Response;
  try {
    res = await fetch(path, { method, signal, credentials: 'same-origin', headers: { [KEY_HEADER]: pageKey(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError('offline', "Can't reach Crewline. Check that it's running, then try again.");
  }
  const given = res.headers.get(KEY_HEADER);
  if (given) keepKey(given);
  const data: unknown = await res.json().catch(() => undefined);
  if (res.ok && data !== undefined) return data;
  const refusal = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? (data as Refusal) : null;
  // A proxy or the dev server answers for a server that isn't there, in its own words.
  if (!refusal) throw new ApiError(res.status >= 500 ? 'offline' : 'failed', res.status >= 500 ? "Can't reach Crewline. Check that it's running, then try again." : 'Something went wrong. Try again.');
  if (refusal.code === 'signed-out' && path !== '/api/me') onSignedOut(refusal);
  throw new ApiError(refusal.code, refusal.error, refusal);
};

let backend: Backend = http;
let onSignedOut: (refusal: Refusal) => void = () => {};
/** The preview answers from sample data instead of a server. */
export const setBackend = (next: Backend | null): void => { backend = next ?? http; };
export const whenSignedOut = (fn: (refusal: Refusal) => void): void => { onSignedOut = fn; };

/** Asks the server something, or asks it to do something. For actions, prefer `act` in state/act.ts: it shows the result at once. */
export const call = <N extends CommandName>(name: N, input: CommandInput<N>, signal?: AbortSignal): Promise<CommandOutput<N>> =>
  backend(`/api/${name}`, { method: 'POST', body: input, signal }) as Promise<CommandOutput<N>>;
export const whoAmI = (): Promise<Me> => backend('/api/me', { method: 'GET' }) as Promise<Me>;
export const signIn = <S extends Exclude<AuthStep, 'sign-out'>>(step: S, input: AuthSteps[S]): Promise<Me> => backend(`/auth/${step}`, { method: 'POST', body: input }) as Promise<Me>;
export const signOut = (everywhere = false): Promise<unknown> => backend('/auth/sign-out', { method: 'POST', body: { everywhere } });
export const fileUrl = (id: string): string => `/files/${encodeURIComponent(id)}`;
