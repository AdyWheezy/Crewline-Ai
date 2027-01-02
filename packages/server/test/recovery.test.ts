import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { Script } from '@crewline/adapters/demo';
import { crew, makes, planning, withCrew, type Crew, type Scripts } from './crewKit.ts';

/** Writes half of the work and then goes quiet, once. Whoever comes next finds the half and finishes it. */
const half: Script = async (agent) => {
  if (await agent.peek('half.txt') === null) { await agent.write('half.txt', 'half\n'); await agent.hang(); }
  return makes({ 'rest.txt': 'rest\n' })(agent);
};

/** Crewline dies each time this kind of work is under way, three times. */
async function diesThrice(c: Crew, kind: string): Promise<void> {
  for (let i = 1; i <= 3; i++) {
    await c.until(`${kind} ${i}`, () => c.store.list('run', `json_extract(doc, '$.kind') = ?`, kind).length === i && c.store.list('run', `json_extract(doc, '$.kind') = ? and status != 'ended'`, kind)[0]?.session);
    c.cutOff();
    await c.comeBack();
  }
}
const runs = (c: Crew, kind: string): number => c.store.list('run', `json_extract(doc, '$.kind') = ?`, kind).length;
const hangs: Script = async (agent) => { await agent.hang(); };
const dying = (crewed: ('planner' | 'reviewer')[], scripts: Scripts, fn: (c: Crew) => Promise<void>) => async (): Promise<void> => { const c = await crew({ crew: crewed, scripts }); try { await c.start(); await fn(c); } finally { await c.close(); } };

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

  test('a lock that git left in the folder when it was cut off is not in the way', withCrew({ real: true, scripts: { build: async (agent) => {
    if (await agent.peek('half.txt') === null) { await agent.write('half.txt', 'half\n'); writeFileSync(join(agent.cwd, '.git/index.lock'), ''); await agent.hang(); }
    return makes({ 'rest.txt': 'rest\n' })(agent);
  } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.until('the lock is there', () => { const at = c.store.list('attempt')[0]?.worktree; return at && existsSync(join(at, '.git/index.lock')); });
    c.cutOff();
    await c.comeBack();
    await c.decision('land');
    assert.deepEqual(c.store.list('candidate')[0]!.files.map((f) => f.path), ['half.txt', 'rest.txt']);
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

  test('planning that is there every time Crewline dies is left out', dying(['planner'], { plan: hangs }, async (c) => {
    c.ask('x');
    await diesThrice(c, 'plan');
    const d = await c.decision('plan');
    assert.match(JSON.stringify(d) + c.store.list('message').map((m) => m.text).join(), /stopped 3 times in a row while this was being planned/);
    await c.answer('plan', 'start');
    await c.phase('approving');
    assert.equal(runs(c, 'plan'), 3);
  }));

  test('a review that is there every time Crewline dies is left to a person', dying(['reviewer'], { review: hangs }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await diesThrice(c, 'review');
    await c.decision('land');
    assert.equal(runs(c, 'review'), 3);
  }));

  test('a question that is there every time Crewline dies is given up', dying(['planner'], { plan: planning([{ key: 'T1' }]), chat: hangs }, async (c) => {
    const job = c.ask('x');
    await c.decision('land');
    await c.act('job.say', { jobId: job.id, text: 'How does it work?', attachments: [] });
    await diesThrice(c, 'chat');
    await c.until('it says so', () => c.store.list('message').some((m) => /Nobody could answer that/.test(m.text)));
    assert.equal(runs(c, 'chat'), 3);
  }));

  test('after a person says to try again, it is tried again', dying([], { build: hangs }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await diesThrice(c, 'build');
    const d = await c.decision('stuck');
    await c.answer('stuck', d.options.some((o) => o.id === 'retry') ? 'retry' : d.options[0]!.id);
    await c.until('a fourth run', () => runs(c, 'build') === 4);
  }));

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
