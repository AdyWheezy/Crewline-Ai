import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, Host, SessionSpec, TurnOutcome } from '@crewline/protocol';
import { createScriptedProvider, Denied } from '../src/demo/index.ts';
import type { Script, ScriptedOptions } from '../src/demo/index.ts';
import { cleanEnv, launch, tempFolder } from './demo-kit.ts';

interface Opened { cwd: string; calls: [string, unknown][]; session: Awaited<ReturnType<ReturnType<typeof createScriptedProvider>['open']>>; turn(text?: string, stop?: AbortSignal, on?: (e: AgentEvent) => void): Promise<{ events: AgentEvent[]; outcome: TurnOutcome }> }
/** An agent that follows a script, with its tool calls answered here and no server. */
async function play(script: Script, use: (o: Opened) => Promise<void>, opts: ScriptedOptions = {}, patch: Partial<SessionSpec> = {}, decide: Host['decide'] = async () => ({ allow: true })): Promise<void> {
  const folder = tempFolder(), calls: [string, unknown][] = [];
  const provider = createScriptedProvider('acp:test', script, { call: (_, tool, input) => { calls.push([tool, input]); return { text: 'Received.', isError: false }; }, ...opts });
  const session = await provider.open({ runId: 'r', cwd: folder.path, instructions: '', access: 'workspace-write', mcpServers: [], env: cleanEnv(), launch, ...patch }, { decide }, new AbortController().signal);
  try {
    await use({ cwd: folder.path, calls, session, async turn(text = 'Go', stop = new AbortController().signal, on = () => {}) {
      const events: AgentEvent[] = [];
      for await (const e of session.prompt([{ type: 'text', text }], stop)) { events.push(e); on(e); }
      const last = events.at(-1);
      assert.equal(last?.type, 'turn.completed');
      return { events, outcome: (last as Extract<AgentEvent, { type: 'turn.completed' }>).outcome };
    } });
  } finally { await session.close(); folder.remove(); }
}

test('a script can edit, run and hand in, and knows which turn it is', () => play(async (a) => {
  await a.write('src/a.txt', `turn ${a.turn}`);
  const { code } = await a.run('node', ['-e', 'process.exit(3)']);
  await a.call('submit', { summary: `exit ${code}, ${a.prompt}` });
  return 'Handed in.';
}, async (o) => {
  const first = await o.turn('One');
  assert.deepEqual(first.outcome, { status: 'done', text: 'Handed in.' });
  assert.deepEqual(o.calls, [['submit', { summary: 'exit 3, One' }]]);
  assert.ok(first.events.some((e) => e.type === 'tool.completed' && e.exitCode === 3));
  await o.turn('Two');
  assert.equal(readFileSync(join(o.cwd, 'src/a.txt'), 'utf8'), 'turn 2');
}));

test('a script that throws has crashed, and an outcome it returns is passed on', async () => {
  await play(async () => { throw new Error('boom'); }, async (o) => { const { outcome } = await o.turn(); assert.equal(outcome.status === 'failed' && outcome.code, 'crashed'); });
  const limit: TurnOutcome = { status: 'failed', code: 'limit', message: 'Come back later', retryAt: '2026-01-01T00:00:00.000Z' };
  await play(async () => limit, async (o) => assert.deepEqual((await o.turn()).outcome, limit));
});

test('a script that hangs is stopped at once, unless it ignores being stopped', async () => {
  const hang: Script = async (a) => { await a.say('Waiting.'); await a.hang(); };
  await play(hang, async (o) => {
    const stop = new AbortController();
    assert.equal((await o.turn('Go', stop.signal, (e) => { if (e.type === 'message.completed') stop.abort(); })).outcome.status, 'stopped');
  });
  await play(hang, async (o) => {
    const stop = new AbortController();
    let ended = false;
    const turn = o.turn('Go', stop.signal, (e) => { if (e.type === 'message.completed') stop.abort(); }).then((r) => { ended = true; return r; });
    await new Promise((done) => setTimeout(done, 150));
    assert.equal(ended, false);
    await o.session.close();
    assert.equal((await turn).outcome.status, 'stopped');
  }, { ignoresStop: true });
});

test('a refused step throws, does nothing, and is shown as refused', async () => {
  const no: Host['decide'] = async () => ({ allow: false, reason: 'Not that one.' });
  const script: Script = async (a) => { try { await a.write('a.txt', 'x'); return 'written'; } catch (err) { assert.ok(err instanceof Denied); return err.message; } };
  await play(script, async (o) => {
    const { events, outcome } = await o.turn();
    assert.equal(outcome.status === 'done' && outcome.text, 'Not that one.');
    assert.ok(events.some((e) => e.type === 'tool.completed' && e.status === 'denied'));
    assert.equal(existsSync(join(o.cwd, 'a.txt')), false);
  }, {}, {}, no);
  // Read-only holds without anybody being asked.
  await play(script, async (o) => { await o.turn(); assert.equal(existsSync(join(o.cwd, 'a.txt')), false); }, {}, { access: 'read-only' });
});

test('words sent while it works reach the script, and are refused when nobody listens', () => play(async (a) => {
  await a.say('Listening.');
  while (!a.notes.length) await new Promise((done) => setTimeout(done, 5));
  return a.notes.join();
}, async (o) => {
  await assert.rejects(o.session.steer!([{ type: 'text', text: 'too early' }]));
  const { outcome } = await o.turn('Go', undefined, (e) => { if (e.type === 'message.completed' && e.text === 'Listening.') void o.session.steer!([{ type: 'text', text: 'Hurry' }]); });
  assert.equal(outcome.status === 'done' && outcome.text, 'Hurry');
  await assert.rejects(o.session.steer!([{ type: 'text', text: 'too late' }]));
}));

test('it refuses to carry on a session of another engine in name, by starting its own', () => play(async () => 'Hello', async (o) => {
  assert.equal(o.session.ref.engine, 'acp:test');
  assert.notEqual(o.session.ref.nativeId, 'theirs');
}, {}, { resume: { engine: 'codex', nativeId: 'theirs', cwd: '/x' } }));
