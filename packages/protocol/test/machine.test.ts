import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IllegalMove, LIMITS, ZERO, face, move, type Counters, type Move, type TaskEvent } from '../src/index.ts';

const start = (): Move => ({ phase: 'draft', hold: null, counters: { ...ZERO }, candidateId: null });
const BY_PERSON: TaskEvent[] = [{ type: 'approved' }, { type: 'person.approved', candidateId: 'c' }, { type: 'person.requested_changes' }, { type: 'proof.stale' },
  { type: 'released', to: 'same', byPerson: true }, { type: 'released', to: 'building', byPerson: true }, { type: 'dropped' }];
const BY_CODE = (autoLand: boolean): TaskEvent[] => [{ type: 'slot.granted' }, { type: 'candidate.submitted', candidateId: 'c' }, { type: 'run.infra' },
  { type: 'attempt.exhausted', reason: 'x' }, { type: 'checks.passed', review: true, autoLand }, { type: 'checks.passed', review: false, autoLand }, { type: 'checks.failed' },
  { type: 'checks.unrunnable', reason: 'x' }, { type: 'review.clear', autoLand }, { type: 'review.blocking' }, { type: 'landed' }, { type: 'ejected', reason: 'x' }, { type: 'base.moved' }, { type: 'approval.needed' },
  { type: 'held', hold: 'question', reason: 'x' }, { type: 'held', hold: 'budget', reason: 'x' }];
const key = (s: Move) => JSON.stringify([s.phase, s.hold?.kind, s.candidateId, ...(Object.keys(LIMITS) as (keyof Counters)[]).map((k) => s.counters[k])]);
const after = (s: Move, events: TaskEvent[]) => events.flatMap((e) => { try { return [move(s, e)]; } catch (err) { assert.ok(err instanceof IllegalMove); return []; } });

for (const autoLand of [false, true]) test(`every reachable state has a way on, and nothing loops without a person (autoLand=${autoLand})`, () => {
  const seen = new Map<string, Move>(), queue = [start()], edges = new Map<string, string[]>();
  while (queue.length) {
    const s = queue.pop()!, k = key(s);
    if (seen.has(k)) continue;
    seen.set(k, s);
    const alone = after(s, BY_CODE(autoLand)), all = [...alone, ...after(s, BY_PERSON)];
    if (s.phase !== 'done' && s.phase !== 'dropped') assert.ok(all.length > 0, `stuck in ${k}`);
    for (const n of Object.keys(LIMITS) as (keyof Counters)[]) assert.ok(s.counters[n] <= LIMITS[n], `${n} over its limit in ${k}`);
    edges.set(k, alone.map(key));
    queue.push(...all);
  }
  assert.ok(seen.size > 500, `only ${seen.size} states`);
  // Without a person there must be no way back to a state already visited.
  const done = new Set<string>();
  for (const root of seen.keys()) {
    const stack: [string, number][] = [[root, 0]], open = new Set<string>([root]);
    if (done.has(root)) continue;
    while (stack.length) {
      const top = stack[stack.length - 1]!, out = edges.get(top[0]) ?? [];
      if (top[1] >= out.length) { done.add(top[0]); open.delete(top[0]); stack.pop(); continue; }
      const next = out[top[1]++]!;
      assert.ok(!open.has(next), `loops through ${next}`);
      if (!done.has(next)) { open.add(next); stack.push([next, 0]); }
    }
  }
});

test('approval only counts for the exact candidate that was looked at', () => {
  const s: Move = { ...start(), phase: 'approving', candidateId: 'cnd_new' };
  assert.throws(() => move(s, { type: 'person.approved', candidateId: 'cnd_old' }), IllegalMove);
  assert.equal(move(s, { type: 'person.approved', candidateId: 'cnd_new' }).phase, 'landing');
});

test('what a person says reaches the builder until the work is merged, and a changed check is run before anything goes on', () => {
  const at = (phase: Move['phase']): Move => ({ ...start(), phase, candidateId: 'cnd_1', counters: { ...ZERO, attempts: 2, repairs: 2 } });
  for (const phase of ['proving', 'reviewing', 'approving', 'landing'] as const) assert.deepEqual([move(at(phase), { type: 'person.requested_changes' }).phase, move(at(phase), { type: 'person.requested_changes' }).counters.repairs], ['building', 0]);
  for (const phase of ['reviewing', 'approving', 'landing'] as const) assert.deepEqual([move(at(phase), { type: 'proof.stale' }).phase, move(at(phase), { type: 'proof.stale' }).counters.repairs], ['proving', 2]);
  for (const phase of ['ready', 'building', 'done'] as const) assert.throws(() => move(at(phase), { type: 'person.requested_changes' }), IllegalMove);
  assert.equal(move(at('landing'), { type: 'approval.needed' }).phase, 'approving');
});

test('a held task goes back to where it was, and only a person clears the counts', () => {
  const worn: Move = { ...start(), phase: 'proving', counters: { ...ZERO, attempts: 2, repairs: 3 } };
  const held = move(worn, { type: 'checks.failed' });
  assert.equal(held.hold?.kind, 'stuck');
  assert.equal(face(held), 'needs_you');
  assert.deepEqual(move(held, { type: 'released', to: 'building', byPerson: true }).counters, { ...ZERO, attempts: 1 });
  assert.equal(move(held, { type: 'released', to: 'same', byPerson: false }).counters.repairs, 3);
});
