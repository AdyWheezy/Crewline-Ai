import { SIGNED_OUT, type ClientFrame, type ServerFrame } from '@crewline/protocol';

export interface LiveOptions {
  url: string;
  /** Asked for at each connection. A page can't add a header to a socket, so its key goes here. */
  protocols?: () => string[];
  /** The last event this page has, or null for a whole snapshot. */
  since: () => number | null;
  /** Everything that arrived in one screen frame, in order. */
  onFrames: (frames: ServerFrame[]) => void;
  onLink: (link: 'live' | 'lost') => void;
  onSignedOut: () => void;
  /** The socket was turned away before it opened. A browser can't see why, so ask over HTTP. */
  onRefused?: () => void;
  schedule?: (flush: () => void) => void;
  pingMs?: number; retryMs?: number;
}
export interface Live { watch(runId: string): () => void; retryNow(): void; close(): void }

const MAX_WAIT = 10_000;
export const nextFrame = (flush: () => void): void => {
  // Hidden pages get no animation frames, and the count in the title should still move.
  if (typeof document === 'undefined' || document.hidden) setTimeout(flush, 50); else requestAnimationFrame(flush);
};

/** Keeps one socket open: resumes where it left off, notices a silent line, and waits a little longer after each failure. */
export function openLive(o: LiveOptions): Live {
  const pingMs = o.pingMs ?? 20_000, retryMs = o.retryMs ?? 400, schedule = o.schedule ?? nextFrame;
  const runs = new Map<string, number>();
  let ws: WebSocket | null = null, queue: ServerFrame[] = [], tries = 0, heard = 0, over = false, whole = false, planned = false;
  let retry: ReturnType<typeof setTimeout> | undefined, beat: ReturnType<typeof setInterval> | undefined;

  const send = (f: ClientFrame): void => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(f)); };
  const flush = (): void => { planned = false; const frames = queue; queue = []; if (frames.length && !over) o.onFrames(frames); };
  const watching = (): void => send({ t: 'watch', runs: [...runs.keys()] });
  const up = (): void => { tries = 0; o.onLink('live'); };
  const later = (): void => {
    if (over) return;
    clearTimeout(retry);
    const wait = Math.min(MAX_WAIT, retryMs * 2 ** tries++);
    retry = setTimeout(connect, wait * (0.75 + Math.random() / 2));
  };

  function connect(): void {
    if (over) return;
    clearTimeout(retry);
    const mine = new WebSocket(o.url, o.protocols?.());
    ws = mine;
    let opened = false;
    const drop = (code: number): void => {
      if (ws !== mine) return;
      ws = null;
      clearInterval(beat);
      if (over) return;
      o.onLink('lost');
      if (code === SIGNED_OUT) { over = true; o.onSignedOut(); return; }
      if (!opened) o.onRefused?.();
      later();
    };
    mine.onopen = () => {
      opened = true; heard = Date.now();
      flush(); // what came before the break has to be in place before we say how far we got
      send({ t: 'hello', since: whole ? null : o.since() });
      whole = false;
      if (runs.size) watching();
      send({ t: 'ping' }); // nothing may have been missed, and then this is the only answer
      beat = setInterval(() => {
        if (Date.now() - heard > pingMs * 1.5) { mine.close(); drop(1006); return; }
        send({ t: 'ping' });
      }, pingMs);
    };
    mine.onmessage = (m) => {
      if (ws !== mine) return;
      heard = Date.now();
      const f = JSON.parse(String(m.data)) as ServerFrame;
      if (f.t === 'pong') { up(); return; }
      if (f.t === 'bye') {
        if (f.reason === 'signed-out') { mine.close(); drop(SIGNED_OUT); return; }
        if (f.reason === 'behind') whole = true;
        tries = 0;
        return;
      }
      if (f.t === 'snapshot' || f.t === 'events') up();
      queue.push(f);
      if (!planned) { planned = true; schedule(flush); }
    };
    mine.onclose = (e) => drop(e.code);
    mine.onerror = () => {}; // a close always follows
  }
  connect();

  return {
    watch(runId) {
      runs.set(runId, (runs.get(runId) ?? 0) + 1);
      if (runs.get(runId) === 1) watching();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const n = (runs.get(runId) ?? 1) - 1;
        if (n) runs.set(runId, n); else { runs.delete(runId); watching(); }
      };
    },
    retryNow() { if (!over && !ws) { tries = 0; connect(); } },
    close() { over = true; clearTimeout(retry); clearInterval(beat); const s = ws; ws = null; s?.close(); },
  };
}
