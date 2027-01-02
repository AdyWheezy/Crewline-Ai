import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Script } from '@crewline/adapters/demo';
import type { TokenUsage } from '@crewline/protocol';
import { Meter } from '../src/engine/budget.ts';
import { makes, planning, waitUntil, withCrew } from './crewKit.ts';

const used = (usd: number, more: Partial<TokenUsage> = {}): TokenUsage => ({ scope: 'turn', input: 100, cacheRead: 1000, cacheWrite: 0, output: 50, model: 'm1', cost: { usd, basis: 'client-estimate' }, ...more });
const spends = (usd: number, then: Script): Script => async (agent) => { agent.emit({ type: 'usage', usage: used(usd) }); await agent.read('a.txt'); await agent.pause(0); return then(agent); };

describe('budgets', { concurrency: 6 }, () => {
  test('every way of counting ends in the same total', () => {
    const calls = new Meter(null); for (let i = 0; i < 3; i++) calls.read(used(0.1, { scope: 'turn' }));
    const running = new Meter(null); for (let i = 1; i <= 3; i++) running.read(used(0.1 * i, { scope: 'cumulative', input: 100 * i, cacheRead: 1000 * i, output: 50 * i }));
    for (const m of [calls, running]) { assert.equal(m.total.input, 300); assert.equal(m.total.output, 150); assert.equal(m.total.cacheRead, 3000); assert.ok(Math.abs(m.total.costUsd! - 0.3) < 1e-9); }
    // The next run of the same session, whose engine goes on counting from where it was.
    const next = new Meter(running.total); next.read(used(0.4, { scope: 'cumulative', input: 400, cacheRead: 4000, output: 200 }));
    assert.equal(next.total.input, 100);
    // And one whose engine starts from zero again.
    const again = new Meter(running.total); again.read(used(0.1, { scope: 'cumulative' }));
    assert.equal(again.total.input, 100);
  });

  test('what is used is kept with the run, the job and the day', withCrew({ scripts: { build: spends(0.5, makes({ 'b.txt': 'x\n' })) } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.decision('land');
    await c.until('the run has ended', () => c.store.list('run')[0]!.status === 'ended');
    assert.equal(c.store.list('run')[0]!.usage.costUsd, 0.5);
    assert.equal(c.store.must('job', job.id).usage.costUsd, 0.5);
    const days = c.store.all<{ costUsd: number; model: string; runs: number; input: number }>('select costUsd, model, runs, input from usage_day');
    assert.equal(days.reduce((n, d) => n + (d.costUsd ?? 0), 0), 0.5);
    assert.equal(days.reduce((n, d) => n + d.runs, 0), 1);
  }));

  test('a job stops when its budget is used up, keeps its work, and carries on when it may use more', async () => {
    let runs = 0;
    await withCrew({ scripts: { build: async (agent) => {
      if (++runs > 1) { assert.equal(await agent.peek('half.txt'), 'x'); return makes({ 'b.txt': 'x\n' })(agent); }
      await agent.write('half.txt', 'x');
      agent.emit({ type: 'usage', usage: used(1.2) });
      await agent.hang();
    } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never', budgetUsd: 1 }), d = await c.decision('budget');
      assert.match(d.detail, /\$1\.00/);
      await c.until('the agent has stopped', () => c.store.list('run').every((r) => r.status === 'ended'));
      assert.equal(c.store.list('run')[0]!.outcome, 'budget');
      await new Promise((done) => setTimeout(done, 60));
      assert.equal(runs, 1, 'nothing starts without a yes');
      await c.answer('budget', 'more');
      await c.decision('land');
      assert.ok(c.store.must('job', job.id).budgetUsd! > 1.2);
    })();
  });

  test('an agent hears about it when most is used', async () => {
    let heard = '';
    await withCrew({ scripts: { build: async (agent) => {
      agent.emit({ type: 'usage', usage: used(0.85) });
      await agent.read('a.txt');
      await new Promise((done) => setTimeout(done, 30));
      heard = (await agent.call('set_checklist', { items: [] })).text;
      return makes({ 'b.txt': 'x\n' })(agent);
    } } }, async (c) => { c.ask('x', { planMode: 'never', budgetUsd: 1 }); await c.decision('land'); assert.match(heard, /Most of the budget for this job is used/); })();
  });

  test('only an admin raises the limit for the whole crew', withCrew({ scripts: { build: spends(2, makes({ 'b.txt': 'x\n' })) } }, async (c) => {
    c.store.commit({ type: 'test', text: '' }, (w) => w.set('settings', c.store.list('settings')[0]!, { dailyBudgetUsd: 1 }));
    c.ask('x', { planMode: 'never' });
    const d = await c.decision('budget');
    assert.equal(d.payload?.daily, true);
    // As if the day's limit had run out only after the question was asked, so the answer was let through.
    const low = c.store.commit({ type: 'test', text: '' }, (w) => w.add('member', { name: 'Low', email: null, role: 'member', disabledAt: null, lastSeenAt: null }));
    c.store.commit({ type: 'test', text: '' }, (w) => w.set('decision', d, { status: 'answered', answer: { option: 'more', text: null, by: low.id, at: c.store.now().toISOString() } }));
    c.services.supervisor.wake();
    const again = await c.until('it asks again', () => c.store.list('decision').find((x) => x.kind === 'budget' && x.status === 'open' && x.id !== d.id));
    assert.equal(again.payload?.daily, true);
    assert.equal(c.store.list('run').length, 1, 'and nothing ran meanwhile');
    await c.answer('budget', 'more');
    await c.until('it carries on', () => c.store.list('run').length === 2);
  }));

  test('the limit for a day holds every job back', withCrew({ scripts: { build: spends(2, makes({ 'b.txt': 'x\n' })) } }, async (c) => {
    const s = c.store.list('settings')[0]!;
    c.store.commit({ type: 'test', text: '' }, (w) => w.set('settings', s, { dailyBudgetUsd: 1 }));
    c.ask('x', { planMode: 'never' });
    assert.match((await c.decision('budget')).detail, /Today's limit of \$1\.00 for the whole crew/);
    c.ask('y', { planMode: 'never' });
    await c.until('both wait', () => c.tasks().length === 2 && c.tasks().every((t) => t.hold?.kind === 'budget'));
    assert.equal(c.store.list('run').length, 1);
  }));
});

const eats = (usd: number, tokens = 0, then?: Script): Script => async (agent) => { agent.emit({ type: 'usage', usage: used(usd, { input: tokens }) }); await agent.read('a.txt'); await agent.pause(0); return (then ?? makes({ [`${agent.cwd.slice(-6)}.txt`]: 'x\n' }))(agent); };
describe('budgets with several agents', { concurrency: 6 }, () => {
  test('agents that are let go in the same moment can not go past the limit together', async () => {
    let now = 0, most = 0;
    await withCrew({ crew: ['planner'], scripts: { plan: planning(['a', 'b', 'c', 'd'].map((key) => ({ key, risk: 'low' }))), build: async (agent) => { most = Math.max(most, ++now); try { await new Promise((done) => setTimeout(done, 30)); return await eats(0.25)(agent); } finally { now--; } } } }, async (c) => {
      // Nothing is known yet about what a run takes here, so each counts as a quarter.
      c.ask('Four', { budgetUsd: 0.6 });
      await c.answer('plan', 'start');
      await c.decision('budget');
      assert.ok(most <= 2, `${most} at once`);
    })();
  });

  test('a review waits for what others hold back, and is not a question to the person', async () => {
    let done = false;
    await withCrew({ crew: ['planner', 'reviewer'], scripts: { plan: planning([{ key: 'a' }, { key: 'b' }]), build: async (agent) => { if (agent.prompt.includes('“b”') || agent.prompt.includes('Do b')) await waitUntil(agent, () => done); return eats(0.1)(agent); } } }, async (c) => {
      const job = c.ask('Two', { budgetUsd: 0.4 });
      await c.answer('plan', 'start');
      await c.until('the review waits', () => c.tasks().find((t) => t.phase === 'reviewing' && /spoken for/.test(t.activity ?? '')));
      assert.equal(c.open('budget').length, 0);
      done = true;
      await c.until('both are ready', () => c.tasks().every((t) => t.phase === 'approving'));
      assert.equal(c.store.must('job', job.id).budgetUsd, 0.4);
    })();
  });

  test('“as much again” raises only what was used up, and counts what was written to a cache', async () => {
    let runs = 0;
    await withCrew({ scripts: { build: async (agent) => { if (++runs > 1) return makes({ 'b.txt': 'x\n' })(agent); agent.emit({ type: 'usage', usage: used(0.01, { cacheWrite: 5000 }) }); await agent.hang(); } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never', budgetUsd: 3, budgetTokens: 1000 });
      await c.answer('budget', 'more');
      await c.decision('land');
      const now = c.store.must('job', job.id);
      assert.equal(now.budgetUsd, 3);
      assert.ok(now.budgetTokens! >= 6000, `${now.budgetTokens}`);
      assert.equal(c.store.list('decision').filter((d) => d.kind === 'budget').length, 1);
    })();
  });

  test('more for today is as much again, not everything', async () => {
    let runs = 0;
    await withCrew({ scripts: { build: async (agent) => (++runs === 3 ? makes({ 'b.txt': 'x\n' })(agent) : eats(1.2, 0, async (a) => { await a.hang(); })(agent)) } }, async (c) => {
      const s = c.store.list('settings')[0]!;
      c.store.commit({ type: 'test', text: '' }, (w) => w.set('settings', s, { dailyBudgetUsd: 1 }));
      c.ask('x', { planMode: 'never', budgetUsd: 50 });
      const first = await c.answer('budget', 'more');
      const second = await c.until('asked again', () => c.open('budget').find((d) => d.id !== first.id));
      assert.match(second.detail, /Today's limit of \$2\.20/);
      assert.equal(c.store.list('job')[0]!.budgetUsd, 50);
    })();
  });

  test('a plan that has no budget left is given more by a person, and goes on', async () => {
    let plans = 0;
    await withCrew({ crew: ['planner'], scripts: { plan: async (agent) => { if (++plans === 1) { agent.emit({ type: 'usage', usage: used(2) }); await agent.hang(); } return planning([{ key: 'a' }])(agent); } } }, async (c) => {
      const job = c.ask('x', { budgetUsd: 1 }), d = await c.decision('budget');
      assert.ok(d.options.some((o) => o.id === 'more'), 'trying again without more would only ask again');
      await c.answer('budget', 'more');
      await c.decision('land');
      assert.equal(c.store.must('job', job.id).budgetUsd, 3);
    })();
  });
});
