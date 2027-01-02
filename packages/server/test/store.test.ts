import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState, reduce, type LogEvent } from '@crewline/protocol';
import { Conflict, Store } from '../src/store/store.ts';

const settings = { maxRunning: 4, maxPerProject: 3, quietMinutes: 10, dailyBudgetUsd: null, instructions: '' };

test('a row and the event that explains it land together, or not at all', () => {
  const store = new Store(':memory:'), seen: LogEvent[] = [];
  store.onEvent((e) => seen.push(e));
  assert.throws(() => store.commit({ type: 'x.y', text: 'no' }, (w) => { w.add('settings', settings); throw new Error('stop'); }), /stop/);
  assert.equal(store.list('settings').length, 0);
  assert.equal(seen.length, 0);
  store.commit({ type: 'settings.created', text: 'Settings created' }, (w) => w.add('settings', settings));
  assert.equal(seen.length, 1);
  assert.deepEqual(store.eventsSince(0), seen);
  store.close();
});

test('the second of two writers is refused', () => {
  const store = new Store(':memory:');
  const row = store.commit({ type: 'a.b', text: '' }, (w) => w.add('settings', settings));
  store.commit({ type: 'a.b', text: '' }, (w) => w.set('settings', row, { maxRunning: 5 }));
  assert.throws(() => store.commit({ type: 'a.b', text: '' }, (w) => w.set('settings', row, { maxRunning: 6 })), Conflict);
  assert.equal(store.get('settings', row.id)?.maxRunning, 5);
  store.close();
});

test('replaying the log gives a client the same state as the database, in any overlap', () => {
  const store = new Store(':memory:');
  const a = store.commit({ type: 'a.b', text: '' }, (w) => w.add('settings', settings));
  const b = store.commit({ type: 'a.b', text: '' }, (w) => w.set('settings', a, { maxRunning: 9 }));
  const log = store.eventsSince(0)!;
  const state = reduce(emptyState(), log);
  assert.deepEqual(state.settings[a.id], b);
  assert.equal(reduce(state, log), state, 'old events change nothing');
  assert.equal(reduce(state, log).project, state.project);
  assert.equal(store.eventsSince(99), null, 'a client from the future gets a snapshot');
  assert.throws(() => store.all('select ? as a, ? as b', 1), /wants 2 values/);
  store.snapshot();
  store.close();
});
