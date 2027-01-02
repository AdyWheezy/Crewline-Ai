import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Change, Job, LogEvent, Step } from '@crewline/protocol';
import { ApiError, setBackend } from '../src/lib/api.ts';
import { sample } from '../src/lib/sample.ts';
import { sampleBackend } from '../src/lib/sampleServer.ts';
import { act } from '../src/state/act.ts';
import { app, guess, hear, load, mergeSteps, put } from '../src/state/store.ts';
import { toasts } from '../src/state/toast.ts';

const NOW = Date.now();
beforeEach(() => { app.setState(app.getInitialState(), true); toasts.setState({ items: [] }); load(sample('busy', NOW)); });
const event = (seq: number, ...changes: Change[]): LogEvent => ({ seq, at: '', type: 'x', actor: { kind: 'system', id: 's', name: 's' }, projectId: null, jobId: null, taskId: null, text: '', changes });
const job = (): Job => app.getState().data.job.job_tax!;
const next = (patch: Partial<Job>): Change => ({ table: 'job', row: { ...app.getState().truth.job.job_tax!, version: app.getState().truth.job.job_tax!.version + 1, ...patch } });

test('a second snapshot keeps every row that did not change', () => {
  const before = app.getState().truth;
  load(sample('busy', NOW));
  const after = app.getState().truth;
  assert.equal(after.job, before.job);
  assert.equal(app.getState().epoch, 2);
  const changed = sample('busy', NOW);
  changed.state.job.job_tax = { ...changed.state.job.job_tax!, version: 9 };
  load(changed);
  assert.notEqual(app.getState().truth.job.job_tax, before.job.job_tax);
  assert.equal(app.getState().truth.job.job_search, before.job.job_search);
});

test('an event moves only its own row, and an old answer never replaces a newer row', () => {
  const other = app.getState().data.job.job_search;
  hear([event(4300, next({ title: 'New name' }))]);
  assert.equal(job().title, 'New name');
  assert.equal(app.getState().data.job.job_search, other);
  assert.equal(app.getState().seq, 4300);
  put([{ table: 'job', row: { ...job(), version: 1, title: 'Old name' } }]);
  assert.equal(job().title, 'New name');
});

test('a guess shows at once, goes when the real row moves on, and can be taken back', () => {
  const back = guess([{ table: 'job', id: 'job_tax', patch: { paused: true } }]);
  assert.equal(job().paused, true);
  assert.equal(app.getState().truth.job.job_tax!.paused, false);
  assert.equal(job(), job(), 'the same object until something changes');
  back();
  assert.equal(job().paused, false);
  guess([{ table: 'job', id: 'job_tax', patch: { paused: true } }]);
  hear([event(4301, next({ paused: false, title: 'Someone else was first' }))]);
  assert.equal(job().paused, false);
  assert.equal(app.getState().guesses.length, 0);
});

test('a refused action is put back, with the server’s own sentence', async () => {
  setBackend(async () => { throw new ApiError('conflict', 'Someone else has already decided this.'); });
  const d = app.getState().data.decision.dec_login!;
  const going = act('decision.answer', { id: d.id, version: d.version, option: 'beside' });
  assert.equal(app.getState().data.decision.dec_login!.status, 'answered');
  const done = await going;
  assert.equal(done.ok, false);
  assert.equal(app.getState().data.decision.dec_login!.status, 'open');
  assert.deepEqual(toasts.getState().items.map((t) => t.text), ['Someone else has already decided this.']);
});

test('a new job is there at once, and never twice', async () => {
  setBackend(sampleBackend);
  const jobs = (): Job[] => Object.values(app.getState().data.job).filter((j) => j.ask === 'Add gift cards');
  const going = act('job.create', { projectId: 'prj_shop', ask: '  Add gift cards ' });
  assert.equal(jobs()[0]?.num, 0);
  let most = 0;
  const stop = app.subscribe(() => { most = Math.max(most, jobs().length); });
  const made = await going;
  stop();
  assert.ok(made.ok);
  assert.equal(most, 1);
  assert.equal(jobs()[0]!.num, 120);
});

test('steps stay in order and are replaced by number', () => {
  const step = (n: number, title = 'a'): Step => ({ runId: 'r', n, at: '', kind: 'tool', tool: null, name: null, title, body: null, status: null, exitCode: null, ms: null });
  assert.deepEqual(mergeSteps([step(3), step(4)], [step(1), step(4, 'b')]).map((s) => `${s.n}${s.title}`), ['1a', '3a', '4b']);
  assert.deepEqual(mergeSteps([step(1)], [step(2), step(3)]).map((s) => s.n), [1, 2, 3]);
});
