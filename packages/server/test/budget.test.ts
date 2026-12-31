import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Script } from '@crewline/adapters/demo';
import type { TokenUsage } from '@crewline/protocol';
import { Meter } from '../src/engine/budget.ts';
import { makes, withCrew } from './crewKit.ts';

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
