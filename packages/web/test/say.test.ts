import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Decision, State } from '@crewline/protocol';
import { sample, SAMPLES, type SampleName } from '../src/lib/sample.ts';
import { asFilter, pickJobs } from '../src/features/jobs/filter.ts';
import { changesBetween, nothingLine, sameLists } from '../src/features/now/compare.ts';
import { needsCount, nowLists, tasksOf } from '../src/state/select.ts';
import { whyNot } from '../src/state/ui.ts';
import { decisionLine, faceWord, isSimple, jobFace, jobLine, strokeOf, strokesOf, undoing } from '../src/state/say.ts';

const NOW = Date.now();
const lists = (s: State, o: Partial<Parameters<typeof nowLists>[1]> = {}) => nowLists(s, { projectId: null, meId: 'mem_robin', team: false, since: null, now: NOW, ...o });

test('what needs you comes in the order of what it holds up, then by age', () => {
  const { state } = sample('frozen', NOW), l = lists(state);
  assert.equal(l.mine[0], 'dec_frozen');
  const rest = l.mine.slice(1).filter((id) => state.decision[id]!.taskId);
  const ages = rest.map((id) => state.decision[id]!.createdAt);
  assert.deepEqual(ages, [...ages].sort());
  assert.equal(needsCount(state, NOW), l.mine.length);
});

test('no job is in two groups, and stopped jobs are in none', () => {
  const { state } = sample('busy', NOW), l = lists(state);
  const asking = l.mine.map((d) => state.decision[d]!.jobId).filter(Boolean);
  const all = [...new Set(asking), ...l.moving, ...l.merged, ...l.lately];
  assert.equal(new Set(all).size, all.length);
  assert.ok(!all.includes('job_ai'));
});

test('in a team your own come first, and the rest are for anyone', () => {
  const { state } = sample('team', NOW), l = lists(state, { team: true });
  assert.deepEqual(l.anyone, ['dec_maps']);
  assert.ok(!l.mine.includes('dec_maps'));
});

test('something set aside waits by itself until its time', () => {
  const { state } = sample('busy', NOW);
  state.decision.dec_login = { ...state.decision.dec_login!, snoozedUntil: new Date(NOW + 60_000).toISOString() };
  assert.deepEqual(lists(state).aside, ['dec_login']);
  assert.ok(lists(state, { now: NOW + 61_000 }).mine.includes('dec_login'));
});

test('merged work counts from when you were last here, and otherwise the latest is shown', () => {
  const { state } = sample('quiet', NOW), hour = 3_600_000;
  assert.deepEqual(lists(state, { since: new Date(NOW - 2.5 * hour).toISOString() }).merged, ['job_empty']);
  assert.equal(lists(state, { since: new Date(NOW).toISOString() }).lately.length, 5);
});

test('only merged work touches main, and every other end has its own shape', () => {
  const { state } = sample('busy', NOW);
  for (const t of Object.values(state.task)) assert.equal(strokeOf(t).at === 4, t.phase === 'done');
  assert.deepEqual(strokeOf(state.task.tsk_speed1!), { at: 2.3, end: 'fail' });
  assert.equal(strokeOf(state.task.tsk_login!).end, 'you');
  assert.equal(strokeOf(state.task.tsk_export!).end, 'stop');
  assert.equal(strokeOf(state.task.tsk_cartsd!).end, 'queued');
  assert.deepEqual(strokesOf(state.job.job_search!, [], true), [{ at: 1, end: 'you' }]);
});

test('each job has one plain sentence in every state of the samples', () => {
  for (const name of Object.keys(SAMPLES) as SampleName[]) {
    const { state } = sample(name, NOW);
    for (const j of Object.values(state.job)) {
      const { text } = jobLine(state, j, NOW, 'mem_robin');
      assert.ok(text && !/undefined|null|NaN/.test(text), `${name} ${j.id}: ${text}`);
    }
    for (const d of Object.values(state.decision)) assert.ok(decisionLine(state, d).length > 5);
  }
  const { state } = sample('busy', NOW), say = (id: string) => jobLine(state, state.job[id]!, NOW, 'mem_robin');
  assert.deepEqual(say('job_coupons'), { text: 'Quiet for 14 minutes. Last: Scout edited src/coupons/rules.test.ts', quiet: true });
  assert.equal(say('job_carts').text, 'Quill is reviewing the saved cart table. 3 of 4 tasks started');
  assert.match(say('job_sdk').text, /You approved it$/);
  assert.match(say('job_docs').text, /Merged on its own: small, low risk/);
  assert.equal(decisionLine(state, state.decision.dec_tax!), '“Round tax once, on the total” is ready to merge. Touches a protected path');
});

test('a plan or a merge is never answered from a list', () => {
  for (const kind of ['plan', 'land', 'dispute', 'stuck'] as const) assert.equal(isSimple({ kind } as Decision), false);
  for (const kind of ['question', 'permission'] as const) assert.equal(isSimple({ kind } as Decision), true);
});

test('filters on the jobs page', () => {
  const { state } = sample('busy', NOW), pick = (o: object) => pickJobs(state, { filter: 'all', projectId: null, ownerId: null, q: '', ...o });
  assert.ok(pick({ filter: 'needs_you' }).every((j) => jobFace(state, j) === 'needs_you'));
  assert.deepEqual(pick({ filter: 'stopped' }).map((j) => j.id), ['job_ai']);
  assert.deepEqual(pick({ q: 'shop-101' }).map((j) => j.id), ['job_tax']);
  assert.ok(pick({ projectId: 'prj_app' }).every((j) => j.projectId === 'prj_app'));
  assert.equal(asFilter('nonsense'), 'all');
  assert.equal(tasksOf(state, 'job_carts').length, 4);
});

test('counting updates while the list is held still', () => {
  const a = lists(sample('busy', NOW).state), b = { ...a, mine: a.mine.slice(1), moving: ['job_new', ...a.moving] };
  assert.equal(changesBetween(a, a), 0);
  assert.equal(changesBetween(a, b), 2);
  assert.ok(sameLists(a, { ...a }));
});

test('two things that wait in one job can be told apart', () => {
  const s: State = structuredClone(sample('busy', NOW).state), d = s.decision.dec_tax!, other = Object.values(s.task).find((t) => t.jobId === d.jobId && t.id !== d.taskId)!;
  s.decision.dec_two = { ...d, id: 'dec_two', taskId: other.id };
  assert.notEqual(decisionLine(s, d), decisionLine(s, s.decision.dec_two));
  const plan = Object.values(s.decision).find((x) => x.kind === 'plan')!;
  assert.match(decisionLine(s, plan), /^The plan is ready: \d tasks$/);
});

test('undoing one merge of three does not say that the whole job is undone', () => {
  const { state: s } = sample('busy', NOW), line = () => jobLine(s, s.job.job_empty!, NOW, 'mem_robin').text;
  const undo = (landing: string, state: 'active' | 'done' | 'dropped') => { const id = `job_undo_${landing}`; s.job[id] = { ...s.job.job_empty!, id, state }; s.landing = { ...s.landing, [landing]: { ...s.landing[landing]!, revertedBy: id } }; };
  undo('lnd_empty1', 'active');
  assert.equal(undoing(s, s.landing.lnd_empty1!), 'going');
  assert.match(line(), /^3 tasks.*1 of 3 being undone$/);
  undo('lnd_empty1', 'done');
  assert.match(line(), /1 of 3 undone since$/);
  undo('lnd_empty0', 'dropped');
  assert.equal(undoing(s, s.landing.lnd_empty0!), null);
  assert.match(line(), /1 of 3 undone since$/, 'stopping an undo leaves the work in');
  undo('lnd_empty0', 'done'); undo('lnd_empty2', 'done');
  assert.match(line(), /\. Undone since$/);
});

test('the list never says that nothing needs you while something that does is held back', () => {
  const none = { ...lists(sample('still', NOW).state), mine: [], anyone: [], moving: [] }, asks = { ...none, mine: ['dec_new'] };
  assert.deepEqual(nothingLine(none, none, true, false), { text: 'Nothing needs you.', more: false });
  assert.deepEqual(nothingLine(none, none, true, true), { text: 'Nothing needs you. The crew is working.', more: false });
  assert.deepEqual(nothingLine(none, asks, true, true), { text: 'Something needs you now.', more: true });
  assert.equal(nothingLine(asks, asks, true, true), null);
  assert.equal(nothingLine(none, asks, false, true)!.text, 'Something needs a decision now.');
});

test('someone who may only look is not told that they are needed', () => {
  assert.equal(faceWord('needs_you', true), 'Needs you');
  assert.equal(faceWord('needs_you', false), 'Needs a decision');
  assert.equal(faceWord('done', false), 'Merged');
});

test('a member sees which answers only an admin can give', () => {
  const s = sample('busy', NOW).state, d = (kind: Decision['kind'], payload: Decision['payload'] = null): Decision => ({ ...Object.values(s.decision)[0]!, kind, payload });
  assert.equal(whyNot('member', d('frozen'), 'unfreeze'), 'Only an admin can choose this');
  assert.equal(whyNot('member', d('frozen'), 'fix'), null);
  assert.equal(whyNot('member', d('budget', { daily: true }), 'more'), 'Only an admin can choose this');
  assert.equal(whyNot('admin', d('budget', { daily: true }), 'more'), null);
  assert.equal(whyNot('viewer', d('question'), 'text'), 'You can look, but not decide');
});
