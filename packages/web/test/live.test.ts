import assert from 'node:assert/strict';
import { once } from 'node:events';
import { afterEach, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { ClientFrame, ServerFrame } from '@crewline/protocol';
import { WebSocketServer, type WebSocket as Socket } from 'ws';
import { openLive, type Live, type LiveOptions } from '../src/state/live.ts';

const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });

async function server(port = 0) {
  const wss = new WebSocketServer({ port, host: '127.0.0.1' }), frames: ClientFrame[] = [], sockets: Socket[] = [];
  let quiet = false;
  wss.on('connection', (s) => {
    sockets.push(s);
    s.on('message', (m) => { const f = JSON.parse(String(m)) as ClientFrame; frames.push(f); if (f.t === 'ping' && !quiet) s.send('{"t":"pong"}'); });
  });
  await once(wss, 'listening');
  const close = (): void => { for (const s of sockets) s.terminate(); wss.close(); };
  closers.push(close);
  return { frames, sockets, close, port: (wss.address() as AddressInfo).port, silence: () => { quiet = true; }, send: (f: ServerFrame) => sockets.at(-1)!.send(JSON.stringify(f)) };
}
function client(port: number, more: Partial<LiveOptions> = {}) {
  const seen: ServerFrame[][] = [], links: string[] = [];
  let since: number | null = null, out = 0;
  const live: Live = openLive({ url: `ws://127.0.0.1:${port}/live`, since: () => since, onFrames: (f) => seen.push(f), onLink: (l) => links.push(l), onSignedOut: () => { out++; }, retryMs: 10, schedule: (f) => setTimeout(f, 5), ...more });
  closers.push(() => live.close());
  return { live, seen, links, at: (n: number) => { since = n; }, get out() { return out; } };
}
async function until(what: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) { if (Date.now() > end) assert.fail(`Waited too long for ${what}`); await new Promise((r) => setTimeout(r, 5)); }
}
const hellos = (frames: ClientFrame[]) => frames.filter((f) => f.t === 'hello').map((f) => f.since);

test('says where it got to after a break, and puts frames that came close together in one go', async () => {
  const s = await server(), c = client(s.port);
  await until(() => c.links.includes('live'));
  s.send({ t: 'events', events: [] }); s.send({ t: 'live', runId: 'run_1', text: 'a' });
  await until(() => c.seen.length > 0);
  assert.deepEqual(c.seen[0]!.map((f) => f.t), ['events', 'live']);
  c.at(42);
  s.sockets[0]!.terminate();
  await until(() => hellos(s.frames).length === 2 && c.links.at(-1) === 'live');
  assert.deepEqual(hellos(s.frames), [null, 42]);
  assert.ok(c.links.includes('lost'));
});

test('asks for everything again when the server says it fell behind', async () => {
  const s = await server(), c = client(s.port);
  c.at(7);
  await until(() => hellos(s.frames).length === 1);
  s.send({ t: 'bye', reason: 'behind' }); s.sockets[0]!.close();
  await until(() => hellos(s.frames).length === 2);
  assert.equal(hellos(s.frames)[1], null);
});

test('stops for good when signed out', async () => {
  const s = await server(), c = client(s.port);
  await until(() => c.links.includes('live'));
  s.sockets[0]!.close(4401);
  await until(() => c.out === 1);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(s.sockets.length, 1);
});

test('notices a line that has gone silent', async () => {
  const s = await server(), c = client(s.port, { pingMs: 30 });
  await until(() => c.links.includes('live'));
  s.silence();
  await until(() => s.sockets.length >= 2);
  assert.ok(c.links.includes('lost'));
});

test('keeps trying until the server is back, and tells when it was turned away', async () => {
  const first = await server(), port = first.port;
  first.close();
  let refused = 0;
  const c = client(port, { onRefused: () => { refused++; } });
  await until(() => refused >= 2);
  await server(port);
  await until(() => c.links.includes('live'));
});

test('watches a run once however many places show it, and again after a reconnect', async () => {
  const s = await server(), c = client(s.port);
  await until(() => c.links.includes('live'));
  const a = c.live.watch('run_1'), b = c.live.watch('run_1');
  a(); a();
  await until(() => s.frames.some((f) => f.t === 'watch'));
  s.sockets[0]!.terminate();
  await until(() => s.frames.filter((f) => f.t === 'watch').length === 2);
  b();
  await until(() => s.frames.filter((f) => f.t === 'watch').length === 3);
  assert.deepEqual(s.frames.flatMap((f) => (f.t === 'watch' ? [f.runs] : [])), [['run_1'], ['run_1'], []]);
});
