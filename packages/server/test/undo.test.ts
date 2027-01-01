import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { before, gate, git, makes, put, withCrew, type Checks, type Crew } from './crewKit.ts';

const broken: Checks = { Tests: (at) => (existsSync(join(at, 'broken')) ? 'It is broken' : null) };
const merged = async (c: Crew, ask = 'x'): Promise<string> => {
  const had = c.tasks().length;
  c.ask(ask, { planMode: 'never' });
  const t = await c.until('the task', () => c.tasks()[had]);
  await c.until('it waits for a yes', () => c.open('land').some((d) => d.taskId === t.id));
  await c.answer('land', 'merge', null, c.open('land').find((d) => d.taskId === t.id)!.id);
  await c.phase('done', t.id);
  return t.id;
};
const landing = (c: Crew, taskId: string) => c.store.list('landing', 'taskId = ?', taskId).find((l) => l.status === 'landed')!;
const frozen = (c: Crew) => c.store.must('project', 'prj_1').frozenReason;
/** One thing is merged, then somebody breaks main by hand, and the next merge finds out. */
async function breaks(c: Crew): Promise<{ first: string; second: string }> {
  const first = await merged(c);
  c.ask('Make wye', { planMode: 'never' });
  await c.decision('land');
  c.small!.person({ broken: 'yes' });
  await c.answer('land', 'merge');
  await c.decision('frozen');
  return { first, second: c.tasks()[1]!.id };
}
const files = (s: string): Record<string, string> => (s.includes('Make wye') ? { 'y.txt': 'y\n' } : { 'b.txt': 'x\n' });

describe('undoing a merge', { concurrency: 6 }, () => {
  test('on a frozen project: “Undo the last merge” takes out the last merge, gets through, and merging carries on', async () => {
    // Here the merge itself is what broke main, in a way that only shows afterwards.
    let shows = false;
    await withCrew({ checks: { Tests: (at) => (shows && existsSync(join(at, 'b.txt')) ? 'b.txt breaks it' : null) }, scripts: { build: makes(files) } }, async (c) => {
      const first = await merged(c);
      c.ask('Make wye', { planMode: 'never' });
      await c.decision('land');
      shows = true;
      c.small!.person({ 'c.txt': 'by hand' });
      await c.answer('land', 'merge');
      const d = await c.decision('frozen');
      assert.ok(d.options.some((o) => o.id === 'revert'));
      await c.answer('frozen', 'revert');
      await c.until('everything is done', () => c.tasks().length === 3 && c.tasks().every((t) => t.phase === 'done'));
      assert.equal(c.main('b.txt'), null);
      assert.equal(c.main('y.txt'), 'y');
      assert.equal(c.main('c.txt'), 'by hand');
      assert.equal(frozen(c), null);
      assert.ok(landing(c, first).revertedBy);
    })();
  });

  test('on a frozen project, from the History page, it gets through as well', async () => {
    let shows = false;
    await withCrew({ checks: { Tests: (at) => (shows && existsSync(join(at, 'b.txt')) ? 'b.txt breaks it' : null) }, scripts: { build: makes(files) } }, async (c) => {
      const first = await merged(c);
      c.ask('Make wye', { planMode: 'never' });
      await c.decision('land');
      shows = true;
      c.small!.person({ 'c.txt': 'by hand' });
      await c.answer('land', 'merge');
      await c.decision('frozen');
      await c.act('landing.revert', { landingId: landing(c, first).id });
      await c.until('everything is done', () => c.tasks().length === 3 && c.tasks().every((t) => t.phase === 'done'));
      assert.equal(frozen(c), null);
      assert.equal(c.open('frozen').length, 0);
    })();
  });

  test('when the fix is given up, the person is asked again instead of nothing ever merging', withCrew({ checks: broken, scripts: { build: async (agent) => (agent.prompt.includes('working again') ? agent.hang() : makes(files)(agent)) } }, async (c) => {
    const { second } = await breaks(c), d = await c.answer('frozen', 'fix');
    const fix = await c.until('the fix starts', () => c.tasks()[2]);
    await c.act('job.drop', { id: fix.jobId });
    const again = await c.until('asked again', () => c.open('frozen').find((x) => x.id !== d.id));
    assert.match(again.detail, /ended without getting it to work/);
    c.small!.person({ broken: 'yes', 'd.txt': 'd' });
    await c.act('project.unfreeze', { id: 'prj_1' });
    // Still broken, so the next look says so again.
    await c.until('it is found out again', () => c.open('frozen').some((x) => x.id !== again.id));
    assert.equal(c.task(second).phase, 'landing');
  }));

  test('when reversing it keeps failing, the person hears why and can choose again', withCrew({ mayFail: true, checks: broken, scripts: { build: makes(files) }, git: before('revertCommit', () => { throw new Error('The disk is full'); }) }, async (c) => {
    await breaks(c);
    const d = await c.answer('frozen', 'revert'), again = await c.until('asked again', () => c.open('frozen').find((x) => x.id !== d.id));
    assert.match(again.detail, /The disk is full/);
  }));

  test('a yes to the reversal is not a yes to what an agent makes of it', withCrew({ checks: { Tests: (at) => (existsSync(join(at, 'c.txt')) && !existsSync(join(at, 'b.txt')) && !existsSync(join(at, 'fixed.txt')) ? 'c.txt needs b.txt' : null) },
    scripts: { build: makes((said) => (said.includes('c.txt needs b.txt') ? { 'fixed.txt': 'x\n' } : { 'b.txt': 'x\n' })) } }, async (c) => {
    const first = await merged(c);
    c.small!.person({ 'c.txt': 'uses b' });
    const job = await c.act('landing.revert', { landingId: landing(c, first).id });
    const d = await c.decision('land'), candidate = c.store.must('candidate', d.candidateId!);
    assert.equal(d.jobId, job.id);
    assert.deepEqual(candidate.files.map((f) => f.path).sort(), ['b.txt', 'fixed.txt'], 'the reversal is part of what the person looks at');
    assert.equal(c.main('b.txt'), 'x');
    await c.answer('land', 'merge');
    await c.until('it is out', () => c.store.must('job', job.id).state === 'done');
    assert.equal(c.main('b.txt'), null);
    assert.equal(c.main('fixed.txt'), 'x');
  }));

  test('one that was stopped can be asked for again', async () => {
    const g = gate();
    let hold = false;
    await withCrew({ checks: { Tests: async () => { if (hold) await g.wait(); return null; } } }, async (c) => {
      const l = landing(c, await merged(c));
      c.small!.person({ 'c.txt': 'by hand' });
      hold = true;
      const job = await c.act('landing.revert', { landingId: l.id });
      await c.until('it is being checked', () => g.reached);
      await assert.rejects(c.act('landing.revert', { landingId: l.id }), /undone already/);
      await c.act('job.drop', { id: job.id });
      hold = false;
      g.open();
      const next = await c.act('landing.revert', { landingId: l.id });
      await c.until('it is out', () => c.store.must('job', next.id).state === 'done');
      assert.equal(c.main('b.txt'), null);
    })();
  });

  test('asked for twice at once, it happens once', withCrew({}, async (c) => {
    const l = landing(c, await merged(c)), both = await Promise.allSettled([1, 2].map(() => c.act('landing.revert', { landingId: l.id })));
    assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    await c.until('it is out', () => c.tasks().length === 2 && c.tasks()[1]!.phase === 'done');
  }));

  test('on another branch it is taken out of that branch, in a real repository', withCrew({ real: true, checks: {}, scripts: { build: makes({ 'b.txt': 'x\n' }) } }, async (c) => {
    git(c.repo, 'branch', 'next', 'main');
    c.ask('x', { planMode: 'never', baseBranch: 'next' });
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(git(c.repo, 'show', 'next:b.txt'), 'x');
    const job = await c.act('landing.revert', { landingId: c.store.list('landing')[0]!.id });
    await c.until('it is out', () => c.store.must('job', job.id).state === 'done');
    assert.throws(() => git(c.repo, 'show', 'next:b.txt'));
    assert.equal(c.main('b.txt'), null);
    assert.equal(git(c.repo, 'show', 'main:a.txt'), 'one');
  }));
});

/** The person keeps working in their own folder while the crew is busy. */
test('a commit the person makes during a job is brought to the agent when it clashes, in a real repository', async () => {
  let turns = 0;
  await withCrew({ real: true, scripts: { build: async (agent) => {
    if (++turns === 1) return makes({ 'a.txt': 'from the agent\n' })(agent);
    assert.match(agent.prompt, /git merge main/);
    await agent.quietly('git', ['merge', 'main']);
    assert.match(await agent.peek('a.txt') ?? '', /by hand/, 'the newest version is there to merge');
    return makes({ 'a.txt': 'both\n' })(agent);
  } } }, async (c) => {
    // Whatever this computer does with line ends is not what this is about.
    git(c.repo, 'config', 'core.autocrlf', 'false');
    git(c.repo, 'checkout', '-q', 'main');
    c.ask('x', { planMode: 'never' });
    await c.decision('land');
    put(c.repo, { 'a.txt': 'by hand\n' });
    git(c.repo, 'commit', '-qam', 'By hand');
    await c.answer('land', 'merge');
    await c.until('it went back and is ready again', () => turns === 2 && c.task().phase === 'approving' && c.open('land')[0]);
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('a.txt'), 'both');
    assert.match(git(c.repo, 'log', '--format=%s', 'main'), /By hand/);
    assert.equal(git(c.repo, 'status', '--porcelain'), '', 'their folder followed along');
  })();
});
