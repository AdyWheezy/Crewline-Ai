import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { makes, planning, withCrew, type CrashAt } from './crewKit.ts';

const broken = { Tests: (at: string) => (existsSync(join(at, 'broken')) ? 'broken is there' : null) };

describe('landing', { concurrency: 6 }, () => {
  // Every step on the small git, and the one that matters most on a real repository too.
  for (const real of [false, true]) test(`a crash at any step of a merge gives exactly one merge${real ? ', also in a real repository' : ''}`, withCrew({ real, scripts: { build: async (agent) => makes({ [`${/file (\w+)/.exec(agent.prompt)![1]}.txt`]: 'x\n' })(agent) } }, async (c) => {
    const points: CrashAt[] = real ? ['after push'] : ['before combine', 'after combine', 'before check', 'after check', 'before push', 'after push'];
    const jobs = points.map((_, i) => c.ask(`file f${i}`, { planMode: 'never' }));
    await c.until('all are ready', () => c.open('land').length === points.length);
    for (const [i, at] of points.entries()) {
      const job = jobs[i]!, d = c.open('land').find((x) => x.jobId === job.id)!, died = c.crash(at);
      await c.answer('land', 'merge', null, d.id);
      await died;
      assert.equal(c.merges(), at === 'after push' ? i + 1 : i, at);
      await c.comeBack();
      await c.until(`done after a crash ${at}`, () => c.store.must('job', job.id).state === 'done');
      assert.equal(c.main(`f${i}.txt`), 'x', at);
      assert.equal(c.merges(), i + 1, `exactly one merge after a crash ${at}`);
      assert.equal(c.store.list('landing', `status = 'landed'`).length, i + 1);
    }
    await c.restart();
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(c.merges(), points.length, 'and starting again later changes nothing');
  }));

  test('a branch that moves during the checks is combined again', async () => {
    let moved = false, byHand = (): void => {};
    await withCrew({ git: (g) => new Proxy(g, { get: (t, k: keyof typeof g) => (k !== 'push' ? (t[k] as (...a: unknown[]) => unknown).bind(t) : async (...a: Parameters<typeof g.push>) => {
      if (!moved) { moved = true; byHand(); }
      return t.push(...a);
    }) }) }, async (c) => {
      byHand = () => c.small!.person({ 'by-hand.txt': 'x\n' });
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      const t = await c.phase('done');
      assert.equal(t.counters.moved, 1);
      assert.equal(c.main('by-hand.txt'), 'x');
      assert.equal(c.main('b.txt'), 'new');
      assert.equal(c.ran.length, 2, 'the new combination was checked too, and the first one had the very same files as the work itself');
    })();
  });

  test('merges wait their turn, one after the other', withCrew({ crew: ['planner', 'reviewer'], scripts: { plan: async (agent) => planning([{ key: `t${/file (\w+)/.exec(agent.prompt)![1]}`, risk: 'low' }])(agent), build: async (agent) => makes({ [`${/Do (\w+)/.exec(agent.prompt)![1]}.txt`]: 'x\n' })(agent) } }, async (c) => {
    for (const n of ['a', 'b', 'c']) c.ask(`file ${n}`);
    await c.until('all are done', () => c.tasks().length === 3 && c.tasks().every((t) => t.phase === 'done'));
    for (const n of ['a', 'b', 'c']) assert.equal(c.main(`t${n}.txt`), 'x');
    const steps = c.events.filter((e) => e.type === 'landing.combining' || e.type === 'landing.landed').map((e) => e.type);
    assert.deepEqual(steps, Array.from({ length: 3 }, () => ['landing.combining', 'landing.landed']).flat());
  }));

  test('a broken main stops all merging, and the fix a person asks for gets through', withCrew({ checks: broken, scripts: { build: async (agent) => {
    if (!agent.prompt.includes('Get main working again')) return makes({ 'b.txt': 'x\n' })(agent);
    const { rmSync } = await import('node:fs');
    rmSync(join(agent.cwd, 'broken'));
    return makes({})(agent);
  } } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.decision('land');
    c.small!.person({ broken: 'yes' });
    await c.answer('land', 'merge');
    const d = await c.decision('frozen');
    assert.match(d.detail, /Tests fails on main, so nothing is merged/);
    assert.equal(c.task().phase, 'landing', 'the work is fine, so it keeps its place');
    assert.equal(c.main('b.txt'), null);
    await c.answer('frozen', 'fix');
    await c.answer('land', 'merge');
    await c.until('both are done', () => c.tasks().length === 2 && c.tasks().every((t) => t.phase === 'done'));
    assert.equal(c.store.must('project', 'prj_1').frozenReason, null);
    assert.equal(c.main('broken'), null);
    assert.equal(c.main('b.txt'), 'x');
    await c.until('the job closes', () => c.store.must('job', job.id).state === 'done');
  }));

  test('a merge can be taken back out', withCrew({}, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.answer('land', 'merge');
    await c.phase('done');
    const l = c.store.list('landing')[0]!, job = await c.supervisor.revert!(l.id, c.me);
    await assert.rejects(c.supervisor.revert!(l.id, c.me), /undone already/);
    await c.until('it is out', () => c.store.must('job', job.id).state === 'done');
    assert.equal(c.main('b.txt'), null);
    assert.equal(c.main('a.txt'), 'one');
    assert.equal(c.store.must('landing', l.id).revertedBy, job.id);
    assert.equal(c.store.list('run').length, 1, 'no agent was needed');
  }));

  test('words said while a pull request is open go to the agent, and the same branch gets the new work', async () => {
    const pushed: string[] = [];
    let merged = false;
    await withCrew({ project: { landing: 'pull_request' }, scripts: { build: makes((said) => ({ 'b.txt': said.includes('call it c') ? 'c' : 'b' })) }, git: (g) => ({ ...g, pushBranch: async (_p, sha, branch) => { pushed.push(`${branch} ${sha}`); return { ok: true }; } }),
      pulls: { available: async () => true, open: async () => ({ url: 'https://example.com/pr/1', number: 1 }), state: async () => (merged ? { state: 'merged', sha: null } : { state: 'open', sha: null }) } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.until('it is open', () => c.store.list('landing')[0]?.prUrl);
      await c.say(job.id, 'Please call it c');
      await c.answer('land', 'merge');
      await c.until('it is pushed again', () => pushed.length === 2 && c.store.list('landing').some((l) => l.status === 'pr_open'));
      assert.equal(new Set(pushed).size, 2);
      assert.equal(new Set(pushed.map((p) => p.split(' ')[0])).size, 1);
      merged = true;
      await c.phase('done');
      assert.equal(c.store.list('landing').filter((l) => l.status === 'landed').length, 1);
    })();
  });

  test('a host that no longer answers about a pull request becomes a question, and the pull request is not opened twice', async () => {
    let away = true, opened = 0;
    await withCrew({ mayFail: true, timing: { backoffMs: 1 }, project: { landing: 'pull_request' }, git: (g) => ({ ...g, pushBranch: async () => ({ ok: true }) }),
      pulls: { available: async () => true, open: async () => { opened++; return { url: 'https://example.com/pr/1', number: 1 }; }, state: async () => { if (away) throw new Error('The token has expired'); return { state: 'merged', sha: null }; } } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      assert.match((await c.decision('environment')).detail, /The token has expired/);
      away = false;
      await c.answer('environment', 'retry');
      await c.phase('done');
      assert.equal(opened, 1);
    })();
  });

  test('with pull requests, the host merges and Crewline waits', async () => {
    const opened: string[] = [];
    let state: { state: 'open' | 'merged' | 'closed'; sha: string | null } = { state: 'open', sha: null };
    await withCrew({ project: { landing: 'pull_request' }, git: (g) => ({ ...g, pushBranch: async () => ({ ok: true }) }), pulls: { available: async () => true, open: async (_p, branch, _into, title, body, marker) => { opened.push(`${branch}|${title}|${body}|${marker}`); return { url: 'https://example.com/pr/1', number: 1 }; }, state: async () => state } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.until('it is open', () => c.store.list('landing')[0]?.prUrl);
      assert.equal(opened.length, 1);
      assert.match(opened[0]!, /^crewline\/shop-1-1\|x\|It does what was asked\.\n\n### What was asked, and what shows it\n- \[[ x]\] x \(/);
      await new Promise((done) => setTimeout(done, 80));
      assert.equal(c.task().phase, 'landing');
      state = { state: 'merged', sha: 'abc' };
      await c.phase('done');
      assert.equal(c.store.list('landing')[0]!.status, 'landed');
      assert.equal(opened.length, 1);
    })();
  });
});
