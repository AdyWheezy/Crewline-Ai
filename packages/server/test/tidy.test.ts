import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { NO_USAGE, type Step } from '@crewline/protocol';
import { Search } from '../src/commands/search.ts';
import { look } from '../src/commands/look.ts';
import { tidyUp } from '../src/engine/index.ts';
import type { Services } from '../src/ports.ts';
import { Store } from '../src/store/store.ts';
import { withCrew } from './crewKit.ts';

const DAY = 86_400_000, settings = { maxRunning: 4, maxPerProject: 3, quietMinutes: 10, dailyBudgetUsd: null, instructions: '' };
const step = (runId: string, n: number): Step => ({ runId, n, at: '', kind: 'message', tool: null, name: null, title: 'x', body: null, status: null, exitCode: null, ms: null });
function old() {
  let now = Date.parse('2026-01-01T00:00:00Z');
  const store = new Store(':memory:', () => new Date(now));
  return { store, later: (days: number) => { now += days * DAY; }, s: { store, log: () => {}, git: {} } as unknown as Services };
}
const run = (store: Store, more: object = {}) => store.commit({ type: 'run.started', text: 'Atlas started' }, (w) => w.add('run', { projectId: 'p', jobId: 'j', taskId: null, attemptId: null, candidateId: null, agentId: 'a', agentName: 'Atlas', engine: 'claude', model: null, kind: 'build', status: 'ended', outcome: 'completed', epoch: 1, activity: null, startedAt: store.now().toISOString(), endedAt: store.now().toISOString(), session: null, usage: NO_USAGE, error: null, steps: 0, ...more } as never));

test('the log gets small with time: what passed by goes, what happened stays, and the numbers go on', async () => {
  const { store, later, s } = old();
  let row = store.commit({ type: 'settings.created', text: 'Settings created' }, (w) => w.add('settings', settings));
  for (let i = 0; i < 500; i++) row = store.commit({ type: 'run.progress', text: 'Atlas is busy' }, (w) => w.set('settings', row, { maxRunning: i }));
  store.commit({ type: 'landing.landed', text: '“One” is in main' }, (w) => w.set('settings', row, { maxRunning: 4 }));
  later(5);
  row = store.list('settings')[0]!;
  store.commit({ type: 'run.progress', text: 'Atlas is busy' }, (w) => w.set('settings', row, { maxRunning: 5 }));
  const { entries } = (await look['history.list']!({ store } as never, { limit: 200 } as never, null as never)) as { entries: { text: string }[] };
  assert.equal(entries.length, 200);
  await tidyUp(s);
  const left = (await look['history.list']!({ store } as never, { limit: 200 } as never, null as never)) as { entries: { text: string }[] };
  assert.deepEqual(left.entries.map((e) => e.text), ['Atlas is busy', '“One” is in main', 'Settings created']);

  assert.equal(store.seq, 503);
  assert.equal(store.eventsSince(0), null, 'a browser from before gets a snapshot');
  assert.equal(store.eventsSince(501), null);
  assert.equal(store.eventsSince(502)!.length, 1);
  assert.deepEqual(store.eventsSince(503), []);
  // Even when nothing happened for a long time, the count never starts again.
  later(400);
  await tidyUp(s);
  assert.equal(store.seq, 503);
  store.commit({ type: 'a.b', text: 'x' }, () => null);
  assert.equal(store.seq, 504);
  store.close();
});

test('the steps of a run are kept as long as the settings say, and never lost while it works', async () => {
  const { store, later, s } = old();
  const set = store.commit({ type: 'settings.created', text: '' }, (w) => w.add('settings', settings));
  const first = run(store), working = run(store, { status: 'running', endedAt: null });
  later(20);
  const second = run(store);
  for (const r of [first, working, second]) for (const n of [1, 2]) store.saveStep(step(r.id, n));
  const counts = (): number[] => [first, working, second].map((r) => store.steps(r.id).length);
  await tidyUp(s);
  assert.deepEqual(counts(), [2, 2, 2]);
  later(11);
  await tidyUp(s);
  assert.deepEqual(counts(), [0, 2, 2]);
  store.commit({ type: 'settings.changed', text: '' }, (w) => w.set('settings', set, { keepStepsDays: 7 }));
  await tidyUp(s);
  assert.deepEqual(counts(), [0, 2, 0]);
  store.close();
});

test('the search index is made again when the log no longer says what it missed', async () => {
  const { store, later, s } = old();
  const index = new Search(store);
  index.close();
  store.commit({ type: 'agent.changed', text: 'Hired' }, (w) => w.add('agent', { name: 'Marigold', role: 'builder', engine: 'claude', model: null, effort: null, instructions: '', access: 'workspace-write', paused: false, archivedAt: null }));
  later(5);
  store.commit({ type: 'a.b', text: 'x' }, () => null);
  await tidyUp(s);
  const again = new Search(store);
  assert.equal(again.find('marigold').length, 1);
  again.close();
  store.close();
});

test('the folder of finished work goes, and what is still being worked on stays', withCrew({ real: true, checks: {} }, async (c) => {
  c.ask('x', { planMode: 'never' });
  await c.answer('land', 'merge');
  await c.phase('done');
  c.ask('y', { planMode: 'never' });
  await c.until('the second is ready', () => c.tasks()[1]?.phase === 'approving' || c.tasks()[1]?.hold);
  const [one, two] = c.store.list('attempt', '1 order by id').map((a) => a.worktree);
  await tidyUp(c.services);
  assert.ok(existsSync(one!), 'not on the same day');
  const t = c.tasks()[0]!;
  c.store.commit({ type: 'test', text: '' }, (w) => w.set('task', t, { doneAt: new Date(Date.now() - 2 * DAY).toISOString() }));
  assert.deepEqual(await tidyUp(c.services), { runs: 0, folders: 1 });
  assert.ok(!existsSync(one!) && existsSync(two!));
}));
