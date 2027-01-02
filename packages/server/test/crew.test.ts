import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { before, clean, gate, makes, planning, waitUntil, withCrew, type Crew } from './crewKit.ts';

const wait = (ms = 80): Promise<void> => new Promise((done) => setTimeout(done, ms));
const answer = (c: Crew, id: string, option: string) => { const d = c.store.must('decision', id); return c.act('decision.answer', { id, version: d.version, option, text: undefined, candidateId: d.candidateId ?? undefined, comments: [] }); };
const places = (c: Crew, maxRunning: number): void => { c.store.commit({ type: 'test', text: '' }, (w) => w.set('settings', c.store.list('settings')[0]!, { maxRunning })); c.supervisor.wake(); };

describe('who does what', { concurrency: 6 }, () => {
  test('a task can be given to somebody else in every phase before it is being merged, and one that is held while merging too', async () => {
    const seen: Record<string, string[]> = {};
    for (const phase of ['ready', 'building', 'proving', 'reviewing', 'approving', 'landing'] as const) {
      const g = gate();
      let at = phase as string;
      await withCrew({ crew: ['reviewer'], checks: { Tests: async () => { if (at === 'proving') await g.wait(); return null; } }, scripts: {
        build: async (agent) => { if (at === 'building') await agent.hang(); return makes({ 'b.txt': 'x\n' })(agent); },
        review: async (agent) => { if (at === 'reviewing') await waitUntil(agent, () => at !== 'reviewing'); return clean(agent); },
      }, git: before('push', () => { if (at === 'landing') throw new Error('Nobody can write there'); }), mayFail: true }, async (c) => {
        if (phase === 'ready') places(c, 0);
        c.ask('x', { planMode: 'never' });
        const t = await c.until('the task', () => c.tasks()[0]);
        c.addBuilder();
        if (phase === 'landing') {
          await c.answer('land', 'merge');
          await c.held('environment');
        } else await c.until(phase, () => c.task().phase === phase && (phase !== 'building' || c.store.list('run')[0]?.session) && (phase !== 'proving' || g.reached));
        await c.act('task.reassign', { id: t.id, builderId: 'agt_9' });
        at = '';
        g.open();
        places(c, 4);
        if (phase !== 'landing') await c.answer('land', 'merge');
        await c.phase('done');
        assert.equal(c.task().builderId, 'agt_9');
        assert.equal(c.merges(), 1);
        seen[phase] = c.store.list('run').filter((r) => r.kind === 'build').map((r) => r.agentName);
      })();
    }
    // Finished work is not done again.
    assert.deepEqual(seen, { ready: ['Bolt'], building: ['Atlas', 'Bolt'], proving: ['Atlas'], reviewing: ['Atlas'], approving: ['Atlas'], landing: ['Atlas'] });
  });

  test('whoever a person chose keeps the task, also when a first attempt fails', withCrew({ scripts: { build: async () => 'All done!' } }, async (c) => {
    places(c, 0);
    c.ask('x', { planMode: 'never' });
    const t = await c.until('the task', () => c.tasks()[0]);
    c.addBuilder();
    await c.act('task.reassign', { id: t.id, builderId: 'agt_9' });
    places(c, 4);
    await c.held('stuck');
    assert.deepEqual([...new Set(c.store.list('run').map((r) => r.agentId))], ['agt_9']);
  }));

  test('an engine that is turned off stops its agents, asks, and carries on when it is back on', withCrew({ scripts: { build: async (agent) => { if (!agent.spec.resume) { await agent.write('half.txt', 'x'); await agent.hang(); } return makes({ 'b.txt': 'x\n' })(agent); } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.until('it works', () => c.store.list('run')[0]?.session);
    const turn = (enabled: boolean): void => { const e = c.store.list('engine').find((x) => x.engine === 'claude')!; c.store.commit({ type: 'engine.changed', text: '' }, (w) => w.set('engine', e, { enabled, probedAt: new Date().toISOString() })); c.supervisor.wake(); };
    turn(false);
    await c.until('it stopped', () => c.store.list('run')[0]!.status === 'ended');
    await c.decision('environment');
    assert.equal(c.store.list('run').length, 1, 'nothing starts on an engine that is off');
    turn(true);
    await c.decision('land');
    assert.equal(c.open('environment').length, 0);
  }));

  test('an engine that is ready again frees only what waited for an engine', withCrew({ checks: { Tests: () => 'BROKEN' } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const d = await c.decision('environment');
    const e = c.store.list('engine').find((x) => x.engine === 'claude')!;
    c.store.commit({ type: 'engine.checked', text: '' }, (w) => w.set('engine', e, { probedAt: new Date(Date.now() + 1000).toISOString() }));
    c.supervisor.wake();
    await wait();
    assert.equal(c.store.must('decision', d.id).status, 'open');
  }));

  test('a planner that never hands in a plan does not keep the work from starting', withCrew({ crew: ['planner'], scripts: { plan: async () => 'I would rather talk.' } }, async (c) => {
    c.ask('x');
    await c.until('there is something for the person', () => c.open().length || c.tasks().some((t) => t.phase === 'building' || t.phase === 'done'));
    assert.ok(c.store.list('run').filter((r) => r.kind === 'plan').length <= 3);
    const open = c.open()[0];
    if (open?.kind === 'plan') await c.answer('plan', 'start');
    await c.answer('land', 'merge');
    await c.phase('done');
  }));

  test('trouble before a plan is there ends with a person, not with silence', withCrew({ mayFail: true, crew: ['planner'], git: before('checkout', () => { throw new Error('The disk is gone'); }), scripts: { plan: planning([{ key: 'one' }]) } }, async (c) => {
    c.ask('x');
    const d = await c.decision('stuck');
    assert.match(d.detail, /The disk is gone/);
    await c.answer('stuck', 'drop');
    await c.until('it is over', () => c.store.list('job')[0]!.state === 'dropped');
  }));

  test('a reviewer that crashes is replaced or let go, and the person still decides', withCrew({ crew: ['reviewer'], scripts: { review: async () => { throw new Error('boom'); } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.until('a person is asked', () => c.open().length);
    const runs = c.store.list('run').filter((r) => r.kind === 'review').length;
    assert.ok(runs <= 4, `${runs} reviews`);
    if (c.open()[0]!.kind !== 'land') await c.answer(c.open()[0]!.kind, c.open()[0]!.options.find((o) => o.id !== 'drop')!.id);
    assert.equal(c.main('b.txt'), null);
  }));

  test('new work waits while too much already waits for people, and starts when that is less', withCrew({ crew: ['planner'], timing: { waitingForPeople: 1 }, scripts: { plan: async (agent) => planning(agent.prompt.includes('Two') ? [{ key: 'first' }, { key: 'then', dependsOn: ['first'] }] : [{ key: 'solo' }])(agent), build: makes((_, cwd) => ({ [`${cwd.slice(-6)}.txt`]: 'x\n' })) } }, async (c) => {
    c.ask('Two');
    await c.answer('plan', 'start');
    await c.until('the first is ready', () => c.open('land').length === 1);
    c.ask('Other one'); c.ask('Other two');
    await c.until('requests by themselves always start', () => c.open('land').length === 3);
    const first = c.tasks().find((t) => t.title === 'first')!;
    await answer(c, c.open('land').find((d) => d.taskId === first.id)!.id, 'merge');
    await c.phase('done', first.id);
    const then = c.tasks().find((t) => t.title === 'then')!;
    await c.until('it says why', () => /2 other things need you first/.test(c.task(then.id).activity ?? ''));
    await answer(c, c.open('land')[0]!.id, 'merge');
    await c.until('it starts', () => c.task(then.id).phase !== 'ready');
  }));
});

describe('two people', { concurrency: 6 }, () => {
  test('answering the same question: the first counts, the second hears who it was', withCrew({}, async (c) => {
    c.ask('x', { planMode: 'never' });
    const d = await c.decision('land');
    const both = await Promise.allSettled([answer(c, d.id, 'merge'), answer(c, d.id, 'drop')]);
    assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected']);
    await c.phase('done');
    assert.equal(c.merges(), 1);
  }));

  test('an answer about something that has moved on changes nothing', withCrew({}, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    const d = await c.decision('land');
    await c.act('job.drop', { id: job.id });
    await assert.rejects(answer(c, d.id, 'merge'), /no longer waiting/);
    await wait();
    assert.equal(c.merges(), 0);
  }));
});

describe('trouble while merging', { concurrency: 6 }, () => {
  test('holds the task it is about, and the others go on', async () => {
    const bad = new Set<string>();
    await withCrew({ mayFail: true, crew: ['planner', 'reviewer'], scripts: { plan: planning([{ key: 'one', risk: 'low' }, { key: 'two', risk: 'low' }]), build: makes((said) => ({ [said.includes('Do one') ? 'one.txt' : 'two.txt']: 'x\n' })) },
      git: before('combine', (_p, head) => { if (bad.has(head)) throw new Error('This one is cursed'); }) }, async (c) => {
      c.store.onEvent((e) => { if (e.type !== 'candidate.made') return; const x = c.store.list('candidate').find((y) => y.files.some((f) => f.path === 'one.txt')); if (x) bad.add(x.headSha); });
      c.ask('Both');
      await c.answer('plan', 'start');
      const one = await c.until('one', () => c.tasks().find((t) => t.title === 'one')), two = c.tasks().find((t) => t.title === 'two')!;
      await c.held('environment', one.id);
      await c.phase('done', two.id);
      assert.match(c.open('environment')[0]!.detail, /cursed/);
      bad.clear();
      await c.answer('environment', 'retry');
      await c.phase('done', one.id);
      assert.equal(c.merges(), 2);
    })();
  });

  test('an answer that gets lost after the push does not merge it twice', async () => {
    let lost = 0;
    await withCrew({ git: (g) => ({ ...g, push: async (...a) => { const r = await g.push(...a); return lost++ ? r : { ok: false, reason: 'offline', detail: 'The line went dead' }; } }) }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.phase('done');
      assert.equal(lost, 1);
      assert.equal(c.merges(), 1);
    })();
  });

  test('a host that stays away is said once, and it merges once when it is back', async () => {
    let away = true;
    await withCrew({ mayFail: true, git: (g) => ({ ...g, push: async (...a) => (away ? { ok: false, reason: 'offline', detail: 'No connection' } : g.push(...a)) }) }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.held('environment');
      await wait(150);
      assert.equal(c.open().length, 1);
      away = false;
      await c.answer('environment', 'retry');
      await c.phase('done');
      assert.equal(c.merges(), 1);
      assert.equal(c.store.list('landing').filter((l) => l.status !== 'landed' && l.status !== 'ejected').length, 0);
    })();
  });
});
