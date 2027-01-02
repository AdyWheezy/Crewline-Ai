import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServerFrame, Snapshot, Step } from '@crewline/protocol';
import { emptyState, reduce } from '@crewline/protocol';
import { Hub, type Line, type Tab } from '../src/live/hub.ts';
import { Store } from '../src/store/store.ts';
import { addProject, open } from './harness.ts';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const step = (n: number, title = `Step ${n}`): Step => ({ runId: 'run_A', n, at: '', kind: 'tool', tool: null, name: null, title, body: null, status: 'ok', exitCode: null, ms: null });

test('the socket checks who is asking before it opens', async () => {
  const s = await open();
  try {
    const { cookie } = s.person('owner'), of = (c: string | null, h: Record<string, string>) => s.live(c, h).status;
    assert.equal(await of(cookie, {}), 403, 'no origin');
    assert.equal(await of(cookie, { origin: 'http://evil.example' }), 403);
    assert.equal(await of(cookie, { origin: s.url.replace(/\d+$/, '1') }), 403, 'another local server');
    assert.equal(await of(cookie, { origin: s.url, host: 'evil.example' }), 421);
    assert.equal(await of(null, { origin: s.url }), 401);
    assert.equal(await of('crewline=forged', { origin: s.url }), 401);
    assert.equal(await of(cookie, { origin: s.url }), 101);
  } finally { await s.close(); }
});

test('a tab gets a snapshot, then every change, then only what it missed', async () => {
  const s = await open();
  try {
    const { cookie } = s.person('owner'), a = s.live(cookie);
    await a.status;
    a.say({ t: 'hello', since: null });
    const { snapshot } = await a.until('snapshot');
    assert.equal(snapshot.me.role, 'owner');
    const project = addProject(s.store);
    const { events } = await a.until('events');
    assert.deepEqual(reduce(snapshot.state, events).project[project.id], project);

    const b = s.live(cookie);
    await b.status;
    b.say({ t: 'hello', since: snapshot.seq });
    assert.deepEqual((await b.until('events')).events, events);
    b.say({ t: 'ping' });
    await b.until('pong');
    const c = s.live(cookie);
    await c.status;
    c.say({ t: 'hello', since: 999_999 });
    assert.equal((await c.until('snapshot')).snapshot.seq, s.store.seq, 'a tab from another life starts again');
  } finally { await s.close(); }
});

test('an agent’s steps go only to those looking, joined together', async () => {
  const s = await open({}, {}, { hub: { tick: 20 } });
  try {
    const { cookie } = s.person('owner'), a = s.live(cookie), b = s.live(cookie);
    await Promise.all([a.status, b.status]);
    a.say({ t: 'watch', runs: ['run_A'] }); a.say({ t: 'ping' }); b.say({ t: 'ping' });
    await Promise.all([a.until('pong'), b.until('pong')]);
    s.front.hub.step(step(1, 'half')); s.front.hub.step(step(2)); s.front.hub.step(step(1, 'whole')); s.front.hub.live('run_A', 'Look'); s.front.hub.live('run_A', 'Looking');
    const { steps } = await a.until('steps');
    assert.deepEqual(steps.map((x) => x.title), ['whole', 'Step 2']);
    assert.equal((await a.until('live')).text, 'Looking');
    await wait(40);
    assert.equal(a.frames.filter((f) => f.t === 'steps').length, 1);
    assert.ok(!b.frames.some((f) => f.t === 'steps' || f.t === 'live'));
    b.say({ t: 'watch', runs: ['run_A'] });
    assert.equal((await b.until('live')).text, 'Looking', 'someone who comes late sees the text so far');
  } finally { await s.close(); }
});

test('signing out closes the tab at once, and nonsense closes it too', async () => {
  const s = await open();
  try {
    const { cookie, member } = s.person('owner'), a = s.live(cookie), other = s.live(s.cookieFor(member.id));
    await Promise.all([a.status, other.status]);
    await s.post('/auth/sign-out', {}, cookie);
    assert.equal(await a.closed, 4401);
    assert.deepEqual(a.frames.at(-1), { t: 'bye', reason: 'signed-out' });
    assert.equal(other.ws.readyState, other.ws.OPEN, 'other places stay signed in');
    other.ws.send('{"t":"run","cmd":"rm"}');
    assert.equal(await other.closed, 1008);
    const big = s.live(s.cookieFor(member.id));
    await big.status;
    big.ws.send('x'.repeat(70_000));
    assert.equal(await big.closed, 1009);
  } finally { await s.close(); }
});

test('a slow tab is told it is behind, skips what it missed, and starts fresh', () => {
  const store = new Store(':memory:'), sent: ServerFrame[] = [];
  let waiting = 0, killed = false;
  const line: Line = { send: (f) => { sent.push(JSON.parse(f)); }, get waiting() { return waiting; }, close() {}, kill() { killed = true; } };
  const hub = new Hub(store, () => ({ seq: store.seq, state: emptyState() }) as Snapshot, { tooMuch: 100, patience: 1000 });
  const tab: Tab = { line, memberId: 'mem_A', session: 'x', seq: null, runs: new Set(['run_A']), behindSince: null };
  hub.tabs.add(tab);
  hub.hello(tab, null);
  waiting = 500;
  hub.pong(tab); hub.pong(tab); hub.pong(tab);
  assert.deepEqual(sent.slice(1), [{ t: 'bye', reason: 'behind' }], 'told once');
  hub.tend();
  assert.equal(sent.length, 2);
  waiting = 0;
  hub.tend();
  assert.equal(sent.at(-1)!.t, 'snapshot');
  waiting = 500;
  hub.pong(tab);
  hub.tend(Date.now() + 2000);
  assert.ok(killed, 'one that never catches up is let go');
  hub.close(); store.close();
});
