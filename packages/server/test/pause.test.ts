import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { before, gate, makes, planning, waitUntil, withCrew, type Crew } from './crewKit.ts';

let c0: Crew | undefined;
const wait = (ms = 80): Promise<void> => new Promise((done) => setTimeout(done, ms));

describe('pausing and dropping', { concurrency: 6 }, () => {
  test('carrying on with a job leaves alone what a person stopped one by one', async () => {
    let go = false;
    await withCrew({ crew: ['planner', 'reviewer'], scripts: { plan: planning([{ key: 'one', risk: 'low' }, { key: 'two', risk: 'low' }]), build: async (agent) => { await waitUntil(agent, () => go); return makes({ [`${agent.cwd.slice(-6)}.txt`]: 'x\n' })(agent); } } }, async (c) => {
      const job = c.ask('Both');
      await c.answer('plan', 'start');
      await c.until('both work', () => c.store.list('run', `status = 'running'`).filter((r) => r.kind === 'build').length === 2);
      const [one, two] = c.tasks();
      await c.act('task.stop', { id: one!.id });
      await c.act('job.pause', { id: job.id, paused: true });
      await c.until('both have stopped', () => c.store.list('run').every((r) => r.status === 'ended'));
      go = true;
      await c.act('job.pause', { id: job.id, paused: false });
      await c.phase('done', two!.id);
      assert.equal(c.task(one!.id).hold?.kind, 'paused', 'the person stopped this one, so only they start it again');
      await c.act('task.resume', { id: one!.id });
      await c.phase('done', one!.id);
      await assert.rejects(c.act('task.resume', { id: one!.id }), /already merged/);
    })();
  });

  test('carrying on when only tasks were stopped starts them again', withCrew({ scripts: { build: async (agent) => { if (!agent.spec.resume) await agent.hang(); return makes({ 'b.txt': 'x\n' })(agent); } } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.until('it works', () => c.store.list('run')[0]?.session);
    await c.act('task.stop', { id: c.task().id });
    await c.act('job.pause', { id: job.id, paused: false });
    await c.decision('land');
  }));

  test('a paused job ends when its last task is left out', withCrew({ scripts: { build: async (agent) => agent.hang() } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.until('it works', () => c.store.list('run')[0]?.session);
    await c.act('job.pause', { id: job.id, paused: true });
    await c.act('task.drop', { id: c.task().id });
    await c.until('the job closes', () => c.store.must('job', job.id).state === 'dropped');
  }));

  test('an answer given while a job is paused counts, but nothing is merged before it carries on', withCrew({}, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.decision('land');
    await c.act('job.pause', { id: job.id, paused: true });
    await c.answer('land', 'merge');
    await c.phase('landing');
    await wait();
    assert.equal(c.main('b.txt'), null);
    await c.act('job.pause', { id: job.id, paused: false });
    await c.phase('done');
  }));

  test('pausing while a merge is being checked keeps it from being merged', async () => {
    const g = gate();
    let go = false;
    await withCrew({ checks: { Tests: async () => { if (go) await g.wait(); return null; } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.decision('land');
      go = true;
      c.small!.person({ 'other.txt': 'x\n' });
      await c.answer('land', 'merge');
      await c.until('the merge is checked', () => g.reached);
      await c.act('job.pause', { id: job.id, paused: true });
      go = false; g.open();
      await wait();
      assert.equal(c.main('b.txt'), null);
      await c.act('job.pause', { id: job.id, paused: false });
      await c.phase('done');
      assert.equal(c.merges(), 1);
      assert.equal(c.store.list('landing').length, 1, 'it kept its place');
    })();
  });

  test('an agent that was about to start does not start in a job that is paused', async () => {
    const g = gate();
    await withCrew({ git: before('createWorktree', g.wait) }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.until('its folder is being made', () => g.reached);
      await c.act('job.pause', { id: job.id, paused: true });
      g.open();
      await wait();
      assert.equal(c.store.list('run').length, 0);
      await c.act('job.pause', { id: job.id, paused: false });
      await c.decision('land');
    })();
  });

  for (const phase of ['planning', 'ready', 'building', 'proving', 'reviewing', 'approving', 'landing'] as const) test(`dropping a job while it is ${phase} ends everything about it`, async () => {
    const g = gate();
    let slow = phase;
    await withCrew({ crew: ['planner', 'reviewer'], checks: { Tests: async () => { if (slow === 'proving' || slow === 'landing' && c0?.task().phase === 'landing') await g.wait(); return null; } }, scripts: {
      plan: async (agent) => { if (slow === 'planning') await agent.hang(); return planning(slow === 'ready' ? [{ key: 'one', proof: 'person' }, { key: 'two', dependsOn: ['one'] }] : [{ key: 'one', proof: 'person' }])(agent); },
      build: async (agent) => { if (slow === 'building' || slow === 'ready') await agent.hang(); return makes({ 'b.txt': 'x\n' })(agent); },
      review: async (agent) => { if (slow === 'reviewing') await agent.hang(); await agent.call('submit_review', { criteria: [], findings: [] }); },
    } }, async (c) => {
      c0 = c;
      const job = c.ask('Do it');
      if (phase === 'planning') await c.until('it plans', () => c.store.list('run')[0]?.session);
      else if (phase === 'ready') { await c.answer('plan', 'start'); await c.until('one works', () => c.store.list('run').some((r) => r.kind === 'build' && r.session)); }
      else {
        if (phase === 'landing') { await c.decision('land'); c.small!.person({ 'other.txt': 'x' }); await c.answer('land', 'merge'); await c.until('it is checked', () => g.reached); }
        await c.until(phase, () => c.tasks()[0]?.phase === phase);
        if (phase === 'building' || phase === 'reviewing') await c.until('an agent is on it', () => c.store.list('run', `status = 'running'`).length);
      }
      await c.act('job.drop', { id: job.id });
      slow = 'approving' as never; g.open();
      await c.until('no agent is left', () => c.store.list('run', `status != 'ended'`).length === 0);
      await wait();
      assert.equal(c.store.must('job', job.id).state, 'dropped');
      assert.ok(c.tasks().every((t) => t.phase === 'dropped'));
      assert.equal(c.open().length, 0);
      assert.equal(c.merges(), 0);
      assert.equal(c.store.list('landing', `status not in ('landed', 'ejected')`).length, 0, 'nothing is left in the queue');
    })();
  });
});
