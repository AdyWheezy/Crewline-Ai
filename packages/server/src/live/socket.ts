import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { LIVE_PATH } from '@crewline/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import type { Sessions } from '../auth/sessions.ts';
import { readCookie } from '../http/cookie.ts';
import type { Gate } from '../http/gate.ts';
import { SPEAKS, keyIn, type Pass } from '../http/pass.ts';
import type { Hub, Tab } from './hub.ts';

const Frame = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), since: z.number().int().nonnegative().nullable() }),
  z.object({ t: z.literal('watch'), runs: z.array(z.string().max(64)).max(50) }),
  z.object({ t: z.literal('ping') }),
]);
const MAX_TABS = 40;
/** A page sends a few of these a minute, and some more while somebody scrolls. A whole snapshot is a lot of work to put together, so asking for one counts for more. */
const BUDGET = 400, REFILL_MS = 10_000, COST = { hello: 20, watch: 1, ping: 1 };

export interface SocketParts { server: Server; hub: Hub; sessions: Sessions; gate: Gate; pass: Pass; beat?: number }

/** Lets tabs in and keeps an eye on them. Everything is checked before the upgrade, while it is still a plain request. */
export function openSocket({ server, hub, sessions, gate, pass, beat = 25_000 }: SocketParts): { close(): Promise<void> } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false, clientTracking: true, handleProtocols: (asked) => (asked.has(SPEAKS) ? SPEAKS : false) });
  const alive = new WeakSet<WebSocket>();

  const no = (socket: Duplex, status: string): void => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    socket.on('error', () => socket.destroy());
    if (req.url?.split('?')[0] !== LIVE_PATH) return no(socket, '404 Not Found');
    if (!gate.host(req.headers.host)) return no(socket, '421 Misdirected Request');
    if (!gate.origin(req.headers.origin, req.headers.host)) return no(socket, '403 Forbidden');
    const secret = readCookie(req.headers.cookie, pass.cookie), session = pass.fits(secret, keyIn(req.headers['sec-websocket-protocol'])) ? sessions.find(secret) : null;
    if (!session) return no(socket, '401 Unauthorized');
    if ([...hub.tabs].filter((t) => t.memberId === session.member.id).length >= MAX_TABS) return no(socket, '429 Too Many Requests');
    wss.handleUpgrade(req, socket, head, (ws) => join(ws, session.hash, session.member.id));
  };
  server.on('upgrade', upgrade);

  function join(ws: WebSocket, session: string, memberId: string): void {
    const tab: Tab = { memberId, session, seq: null, runs: new Set(), behindSince: null, line: {
      send: (frame) => { if (ws.readyState === ws.OPEN) ws.send(frame); },
      get waiting() { return ws.bufferedAmount; },
      close: (code, reason) => { ws.close(code, reason); setTimeout(() => ws.terminate(), 2000).unref(); },
      kill: () => ws.terminate(),
    } };
    let left = BUDGET, since = Date.now();
    hub.tabs.add(tab);
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('close', () => hub.tabs.delete(tab));
    // The library closes the connection itself, with the right code. Without a listener this would stop the server.
    ws.on('error', () => {});
    ws.on('message', (data, binary) => {
      alive.add(ws);
      let said: z.output<typeof Frame>;
      try { if (binary) throw new Error('binary'); said = Frame.parse(JSON.parse(String(data))); } catch { return ws.close(1008, 'Not understood'); }
      const now = Date.now();
      left = Math.min(BUDGET, left + (now - since) * BUDGET / REFILL_MS) - COST[said.t];
      since = now;
      if (left < 0) { hub.tabs.delete(tab); return ws.close(1008, 'Too much at once'); }
      if (said.t === 'hello') hub.hello(tab, said.since);
      else if (said.t === 'watch') hub.watch(tab, said.runs);
      else hub.pong(tab);
    });
  }

  const forget = sessions.onEnd(({ hash, memberId, except }) => {
    for (const tab of hub.tabs) if (tab.session === hash || (tab.memberId === memberId && tab.session !== except)) hub.drop(tab, 'signed-out');
  });
  const pulse = setInterval(() => {
    for (const ws of wss.clients) { if (!alive.delete(ws)) ws.terminate(); else ws.ping(); }
    for (const tab of hub.tabs) if (!sessions.byHash(tab.session)) hub.drop(tab, 'signed-out');
  }, beat);
  const tend = setInterval(() => hub.tend(), 1000);
  pulse.unref(); tend.unref();

  return {
    async close() {
      clearInterval(pulse); clearInterval(tend); forget();
      server.off('upgrade', upgrade);
      hub.close();
      await Promise.race([Promise.all([...wss.clients].map((ws) => new Promise((done) => ws.once('close', done)))), new Promise((done) => setTimeout(done, 1000))]);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
