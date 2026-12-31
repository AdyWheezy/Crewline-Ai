import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { Script } from '@crewline/adapters/demo';
import { crew, makes, withCrew } from './crewKit.ts';

/** Writes half of the work and then goes quiet, once. Whoever comes next finds the half and finishes it. */
const half: Script = async (agent) => {
  if (await agent.peek('half.txt') === null) { await agent.write('half.txt', 'half\n'); await agent.hang(); }
  return makes({ 'rest.txt': 'rest\n' })(agent);
};

describe('starting again', { concurrency: 6 }, () => {
  for (const how of ['closed', 'cut off'] as const) test(`work that was going on when Crewline was ${how} carries on where it was`, withCrew({ real: how === 'cut off', scripts: { build: half } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const run = await c.until('half is written', () => { const r = c.store.list('run')[0]; return r && existsSync(join(c.store.list('attempt')[0]!.worktree, 'half.txt')) && r.steps >= 2 && r; });
    if (how === 'closed') await c.restart(); else { c.cutOff(); await c.comeBack(); }
    const old = c.store.must('run', run.id);
    assert.equal(old.outcome, 'interrupted');
    const late = await c.supervisor.agentCall(run.id, run.epoch, 'submit', { summary: 'Me again' });
    assert.ok(late.isError, 'the old run is not listened to any more');
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('half.txt'), 'half');
    assert.equal(c.main('rest.txt'), 'rest');
    assert.equal(c.store.list('attempt').length, 1);
    assert.equal(c.store.list('run', '1 order by id').at(-1)!.session!.nativeId, old.session!.nativeId, 'in the same session');
  }));

  test('a folder that is gone is made again from the last snapshot', withCrew({ real: true, scripts: { build: half } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.until('a snapshot', () => c.store.list('attempt')[0]?.snapshots);
    await c.supervisor.stop();
    const { rmSync } = await import('node:fs');
    rmSync(c.store.list('attempt')[0]!.worktree, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    await c.restart();
    await c.decision('land');
    assert.deepEqual(c.store.list('candidate')[0]!.files.map((f) => f.path), ['half.txt', 'rest.txt']);
  }));

  test('a crash while planning, checking or reviewing costs that step and nothing else', withCrew({ crew: ['planner', 'reviewer'], scripts: {
    plan: async (agent) => (await import('./crewKit.ts')).planning([{ key: 'T1', proof: 'person' }])(agent),
  } }, async (c) => {
    c.ask('x');
    await c.crash('after submit');
    await c.comeBack();
    await c.crash('before check');
    await c.comeBack();
    await c.decision('land');
    assert.equal(c.store.list('candidate').length, 1);
    assert.equal(c.store.list('job').length, 1);
    assert.equal(c.tasks().length, 1);
    assert.equal(c.store.list('review', `json_extract(doc, '$.status') = 'done'`).length, 1);
    assert.equal(c.open().length, 1);
  }));

  test('work that is there every time Crewline dies is not started a fourth time', async () => {
    const c = await crew({ scripts: { build: async (agent) => { await agent.write('b.txt', 'x\n'); await agent.hang(); } } });
    try {
      await c.start();
      c.ask('x', { planMode: 'never' });
      for (let i = 1; i <= 3; i++) { await c.until(`run ${i}`, () => c.store.list('run').length === i && c.store.list('run', `status != 'ended'`)[0]?.session); c.cutOff(); await c.comeBack(); }
      assert.match((await c.decision('stuck')).detail, /stopped 3 times in a row while this was running/);
      assert.equal(c.store.list('run').length, 3);
    } finally { await c.close(); }
  });

  test('an answer given just before a crash still counts', withCrew({}, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.decision('land');
    await c.supervisor.stop();
    await c.answer('land', 'merge');
    c.cutOff();
    await c.comeBack();
    await c.phase('done');
    assert.equal(c.main('b.txt'), 'new');
  }));
});
