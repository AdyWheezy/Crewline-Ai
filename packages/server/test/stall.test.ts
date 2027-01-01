import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Watch } from '../src/engine/stall.ts';
import { makes, withCrew } from './crewKit.ts';

const MIN = 60_000;
/** Runs one tool from start to end, and says what it noticed. */
function use(w: Watch, title: string, output: string, o: { edit?: boolean; input?: unknown } = {}): string | null {
  const id = `${Math.random()}`;
  w.started(id, o.edit ? 'Edit' : 'Bash', title, o.input ?? { command: title });
  w.finished(id, output, Boolean(o.edit));
  return w.circling();
}
const until = (n: number, step: (i: number) => string | null): number => { for (let i = 1; i <= n; i++) if (step(i)) return i; return 0; };

describe('going in circles', () => {
  test('the same answer is the same answer, whatever the time, the numbers and the folder are', () => {
    assert.equal(until(50, () => use(new Watch(0), 'npm test', 'x')), 0);
    const exact = new Watch(0), timed = new Watch(0), folders = new Watch(0);
    assert.equal(until(50, () => use(exact, 'npm test', 'fail 1')), 3);
    assert.equal(until(50, (i) => use(timed, 'npm test', `\u001b[31mnot ok 1 - adds\u001b[0m\n# fail 1\n# duration_ms ${100 + i * 1.37}\n2026-03-01T10:${10 + i}:00Z`)), 8);
    assert.equal(until(50, (i) => use(folders, 'npm test', `Error in ${i % 2 ? '/tmp/run-a' : 'C:\\Users\\me\\Temp\\run b'}${i}/x.js\n${i % 2 ? 'one\ntwo' : 'two\none'}`)) > 0, true);
  });

  test('looking at one thing after the other is not a circle', () => {
    const w = new Watch(0);
    assert.equal(until(200, (i) => use(w, `sed -n ${i}0,${i}9p big.ts`, `function ${String.fromCharCode(97 + (i % 26))}${'x'.repeat(i)}() {}`)), 0);
  });

  test('files that keep going back to what they were are noticed, and trying one thing after the other is not', () => {
    const flips = new Watch(0), tries = new Watch(0);
    assert.ok(until(20, (i) => { flips.files(i % 2 ? 'a' : 'b'); return flips.circling(); }) > 4);
    assert.equal(until(60, (i) => { tries.files(i % 2 ? 'start' : `try ${i}`); return tries.circling(); }), 0);
  });

  test('half an hour with nothing new is asked about, an hour ends it, and work that gets on is left alone', () => {
    const idle = new Watch(0), busy = new Watch(0), seen: (string | null)[] = [];
    for (let m = 1; m <= 70; m++) {
      const at = m * MIN;
      idle.heard(at); use(idle, 'Edit a.ts', '', { edit: true, input: { path: 'a.ts', text: `${m}` } });
      if (m % 10 === 0) use(idle, 'npm test', `not ok\n# duration_ms ${m}`);
      seen.push(idle.checkIn(at, 30 * MIN));
      busy.heard(at); use(busy, `Edit ${m}.ts`, '', { edit: true });
      assert.equal(busy.checkIn(at, 30 * MIN), null);
    }
    assert.deepEqual(seen.filter(Boolean), ['ask', 'stop']);
  });

  test('time spent waiting for a person or for a program is not held against anybody', () => {
    const w = new Watch(0);
    w.waited(40 * MIN);
    assert.equal(w.checkIn(41 * MIN, 30 * MIN), null);
    w.started('long', 'Bash', 'npm run build', {});
    assert.equal(w.checkIn(200 * MIN, 30 * MIN), null);
  });

  test('an agent that flips a file back and forth is stopped', withCrew({ scripts: { build: async (agent) => { for (let i = 0; ; i++) { await agent.write('b.txt', i % 2 ? 'x\n' : 'y\n'); await new Promise((done) => setTimeout(done, 3)); } } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.held('stuck');
    assert.match(c.store.list('run')[0]!.error!, /keep going back/);
  }));

  test('an agent with nothing to show is asked first, and can still hand in', async () => {
    const heard: string[] = [];
    await withCrew({ timing: { checkInMs: 1000 }, scripts: { build: async (agent) => {
      for (let i = 0; !agent.notes.length; i++) { await agent.write('b.txt', `${i}\n`); await new Promise((done) => setTimeout(done, 3)); }
      heard.push(...agent.notes.splice(0));
      return makes({ 'b.txt': 'done\n' })(agent);
    } } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.decision('land');
      assert.match(heard[0]!, /nothing new/);
      const run = c.store.list('run')[0]!;
      assert.equal(c.store.list('run').length, 1);
      assert.ok(c.store.steps(run.id).some((s) => s.title === 'Crewline checked in with Atlas'));
    })();
  });
});
