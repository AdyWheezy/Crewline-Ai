import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { before, gate, makes, planning, read, withCrew, type Crew } from './crewKit.ts';

const TESTS = { id: 'chk_Tests', name: 'Tests', command: 'Tests', required: true, timeoutSec: 60, version: 1, approvedBy: 'mem_1' };
const low = { crew: ['planner' as const, 'reviewer' as const], scripts: { plan: planning([{ key: 'one', risk: 'low' }]) } };
const setCheck = (c: Crew, name: string, checkId?: string) => c.act('project.setCheck', { projectId: 'prj_1', ...(checkId ? { checkId } : {}), name, command: name, required: true, timeoutSec: 60 });

/** What was proved with other checks proves nothing about the ones there are now. */
describe('checks that change during a job', { concurrency: 6 }, () => {
  test('while they run: the new one runs before anything goes on', async () => {
    const g = gate(), seen: string[] = [];
    await withCrew({ ...low, checks: { Tests: async () => { seen.push('Tests'); await g.wait(); return null; }, Lint: () => { seen.push('Lint'); return null; } }, project: { checks: [TESTS] } }, async (c) => {
      c.ask('One');
      await c.until('the check runs', () => g.reached);
      await setCheck(c, 'Lint');
      g.open();
      await c.phase('done');
      const lint = c.store.list('check_result').find((r) => r.name === 'Lint' && r.on === 'candidate');
      assert.equal(lint?.status, 'pass', 'the work passed the new check by itself, before it was merged');
    })();
  });

  test('while a person is deciding: the offer is taken back, and made again once the new check has passed', withCrew({ checks: { Tests: () => null, Lint: () => null }, project: { checks: [TESTS] } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const first = await c.decision('land');
    await setCheck(c, 'Lint');
    c.supervisor.wake();
    await c.until('asked again', () => c.open('land').some((d) => d.id !== first.id));
    assert.equal(c.store.must('decision', first.id).status, 'expired');
    assert.ok(c.store.list('check_result').some((r) => r.name === 'Lint' && r.status === 'pass'));
    await c.answer('land', 'merge');
    await c.phase('done');
  }));

  test('while a person is deciding: one that fails now sends the work back', withCrew({ checks: { Tests: () => null, Strict: (at) => (read(at, 'b.txt') === 'short' ? null : 'Too long') }, scripts: { build: makes((said) => ({ 'b.txt': said.includes('Too long') ? 'short' : 'much too long' })) }, project: { checks: [TESTS] } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const first = await c.decision('land');
    await setCheck(c, 'Strict');
    // It only says something about new work, so it is part of what this task has to get right.
    c.store.commit({ type: 'test', text: '' }, (w) => { const t = c.task(); w.set('task', t, { contract: { ...t.contract, acceptance: [...t.contract.acceptance, { id: 'S1', text: 'It is short', proof: `check:${c.store.must('project', 'prj_1').checks[1]!.id}` }] } }); });
    c.supervisor.wake();
    await c.until('asked again', () => c.open('land').some((d) => d.id !== first.id));
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('b.txt'), 'short');
  }));

  test('while it is being merged: the changed check runs on the combined version too', async () => {
    const g = gate();
    let landing = false;
    await withCrew({ checks: { Tests: async () => { if (landing) await g.wait(); return null; }, 'Tests 2': () => null } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.decision('land');
      landing = true;
      c.small!.person({ 'c.txt': 'by hand' });
      await c.answer('land', 'merge');
      await c.until('the combined check runs', () => g.reached);
      await c.act('project.setCheck', { projectId: 'prj_1', checkId: 'chk_Tests', name: 'Tests', command: 'Tests 2', required: true, timeoutSec: 60 });
      g.open();
      await c.phase('done');
      const l = c.store.list('landing').find((x) => x.status === 'landed')!, version = c.store.must('project', 'prj_1').checks.find((x) => x.id === 'chk_Tests')!.version;
      assert.equal(version, 2);
      assert.ok(c.store.list('check_result').some((r) => r.checkId === 'chk_Tests' && r.checkVersion === 2 && r.on === 'combined' && r.status === 'pass' && l.combinedSha), 'the version that was merged passed the check as it is now');
      assert.equal(c.merges(), 1);
    })();
  });

  test('a changed setup makes every check run again', withCrew({}, async (c) => {
    c.ask('x', { planMode: 'never' });
    const first = await c.decision('land'), before = c.ran.length;
    await c.act('project.update', { id: 'prj_1', setup: { command: 'install', timeoutSec: 60 } });
    c.supervisor.wake();
    await c.until('asked again', () => c.open('land').some((d) => d.id !== first.id));
    assert.ok(c.ran.length > before);
    await c.act('project.update', { id: 'prj_1', name: 'Shop two' });
    assert.equal(c.store.must('project', 'prj_1').checks[0]!.version, 2, 'nothing else makes them run again');
  }));

  test('a project that wants to see everything from now on also sees what was already queued', async () => {
    const g = gate();
    let crew: Crew | null = null;
    await withCrew({ ...low, checks: { Tests: async (at) => { if (read(at, 'c.txt') && read(at, 'b.txt')) await g.wait(); return null; } }, git: before('submit', () => crew!.small!.person({ 'c.txt': 'by hand' })) }, async (c) => {
      crew = c;
      c.ask('One');
      await c.until('the combined check runs', () => g.reached);
      await c.act('project.update', { id: 'prj_1', checkWith: { preset: 'everything' } });
      g.open();
      await c.decision('land');
      assert.equal(c.main('b.txt'), null);
      assert.equal(c.task().phase, 'approving');
      await c.answer('land', 'merge');
      await c.phase('done');
      assert.equal(c.merges(), 1);
    })();
  });

  test('a check that was mended outside is looked at again, also without the change', async () => {
    let broken = true;
    await withCrew({ checks: { Tests: () => (broken ? 'The service is down' : null) } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      assert.match((await c.decision('environment')).title, /was failing before/);
      broken = false;
      await c.answer('environment', 'retry');
      await c.decision('land');
    })();
  });

  test('fixing what failed before is asked of the agent, checked, and merged', async () => {
    await withCrew({ files: { 'a.txt': 'one\n', broken: 'yes\n', worse: 'yes\n' }, checks: { Tests: async (at) => ((await import('node:fs')).existsSync(`${at}/broken`) ? 'broken is there' : null), Lint: async (at) => ((await import('node:fs')).existsSync(`${at}/worse`) ? 'worse is there' : null) }, scripts: { build: async (agent) => {
      const { rmSync } = await import('node:fs'), { join } = await import('node:path');
      if (agent.prompt.includes('Fix that too')) for (const f of ['broken', 'worse']) rmSync(join(agent.cwd, f), { force: true });
      return makes({ 'b.txt': 'x\n' })(agent);
    } } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('environment', 'fix');
      await c.answer('land', 'merge');
      await c.phase('done');
      const ids = c.task().contract.acceptance.map((a) => a.id);
      assert.equal(new Set(ids).size, ids.length);
      assert.equal(ids.filter((id) => id.startsWith('F')).length, 2);
      assert.equal(c.main('broken'), null);
    })();
  });
});
