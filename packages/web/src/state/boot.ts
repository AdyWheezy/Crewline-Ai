import { LIVE_PATH, type Refusal, type ServerFrame, type Snapshot } from '@crewline/protocol';
import { ApiError, pageKey, signOut, whenSignedOut, whoAmI } from '../lib/api.ts';
import { clearCache, readCache, writeCache } from '../lib/cache.ts';
import { openLive, type Live } from './live.ts';
import { addSteps, app, hear, load, setWriting, signedOut } from './store.ts';

let live: Live | null = null;
/** Streams what an agent does while something on screen shows it. Returns how to stop. */
export const watchRun = (runId: string): (() => void) => live?.watch(runId) ?? (() => {});
export const retryNow = (): void => { if (live) live.retryNow(); else void start(); };

function onFrames(frames: ServerFrame[]): void {
  // Neighbouring batches of events become one update, so a busy crew costs one redraw a frame.
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    if (f.t === 'snapshot') load(f.snapshot);
    else if (f.t === 'events') {
      const events = [...f.events];
      while (frames[i + 1]?.t === 'events') events.push(...(frames[++i] as Extract<ServerFrame, { t: 'events' }>).events);
      hear(events);
    } else if (f.t === 'steps') addSteps(f.runId, f.steps);
    else if (f.t === 'live') setWriting(f.runId, f.text);
  }
}

function leave(gate: Pick<Refusal, 'next' | 'edition' | 'getLink'> | null): void {
  live?.close();
  live = null;
  void clearCache();
  signedOut(gate);
}
async function ask(): Promise<boolean> {
  try {
    const me = await whoAmI();
    const s = app.getState();
    if (s.me && s.me.id !== me.member.id) { void clearCache(); signedOut(null); }
    app.setState({ me: me.member, edition: me.edition, version: me.version, demo: me.demo, tryDemo: me.tryDemo });
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.refusal?.next) { leave(err.refusal); return false; }
    if (app.getState().link !== 'lost') app.setState({ link: 'lost', lostAt: Date.now() });
    return true; // not signed out, only out of reach: keep trying
  }
}

/** Shows what this browser saw last, then finds out who is here and goes live. */
export async function start(): Promise<void> {
  if (app.getState().stage === 'opening') {
    const last = await readCache();
    if (last) load(last, true);
  }
  if (!(await ask())) return;
  live?.close();
  live = openLive({
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${LIVE_PATH}`,
    protocols: () => ['crewline', `key.${pageKey()}`],
    // A demo starts again from nothing, so its numbers can't be resumed. Nor can something read from storage.
    since: () => { const s = app.getState(); return s.old || s.demo ? null : s.seq; },
    onFrames,
    onLink: (link) => { const s = app.getState(); if (s.link !== link) app.setState({ link, lostAt: link === 'lost' ? Date.now() : null }); },
    onSignedOut: () => { void whoAmI().then(() => start(), (e: unknown) => leave(e instanceof ApiError ? e.refusal : null)); },
    onRefused: () => void ask(),
  });
}
whenSignedOut((refusal) => leave(refusal));

export async function leaveNow(everywhere = false): Promise<void> {
  await signOut(everywhere).catch(() => {});
  await whoAmI().then(() => leave(null), (e: unknown) => leave(e instanceof ApiError ? e.refusal : null));
}

/** Saves what is on screen for the next visit. A demo is not worth remembering. */
export function remember(): void {
  const s = app.getState();
  if (s.stage !== 'ready' || s.demo || s.old || !s.me || s.seq === null) return;
  const settings = Object.values(s.truth.settings)[0];
  if (settings) void writeCache({ seq: s.seq, state: s.truth, me: s.me, edition: s.edition, version: s.version, demo: false, settings } satisfies Snapshot);
}
