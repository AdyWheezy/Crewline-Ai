import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { commit, gate, git, makes, put, read, withCrew, type Crew } from './crewKit.ts';

/** What people, hosts and other programs do to a merge behind Crewline's back. */
const byHand = (c: Crew, files: Record<string, string>, message: string): string => {
  git(c.repo, 'checkout', '-q', 'main'); put(c.repo, files); git(c.repo, 'add', '-A'); git(c.repo, 'commit', '-q', '-m', message);
  const sha = git(c.repo, 'rev-parse', 'HEAD');
  git(c.repo, 'checkout', '-q', '--detach');
  return sha;
};
const landed = (c: Crew) => c.store.list('landing', `status = 'landed' order by id desc`)[0]!;
async function undo(c: Crew, landingId = landed(c).id): Promise<string> {
  const job = await c.act('landing.revert', { landingId });
  await c.until('the undo is over', () => ['done', 'dropped'].includes(c.store.must('job', job.id).state));
  return job.id;
}
const two = { build: async (agent: Parameters<ReturnType<typeof makes>>[0]) => {
  await agent.write('p1.txt', '1\n'); await commit(agent, 'Part 1');
  await agent.write('p2.txt', '2\n'); await commit(agent, 'Part 2');
  await agent.call('submit', { summary: 'Two parts' });
} };
const mirror = (c: Crew): string => join(c.dataDir, 'git', 'prj_1', 'mirror.git');

describe('undoing what came in another way', { concurrency: 3 }, () => {
  for (const how of ['--no-ff', '--ff-only']) test(`work the person merged by hand (${how}) is taken out, and their own later commit stays`, withCrew({ real: true, scripts: two }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const t = await c.phase('approving'), head = c.store.must('candidate', t.candidateId!).headSha;
    git(c.repo, 'fetch', '-q', mirror(c), head);
    git(c.repo, 'checkout', '-q', 'main'); git(c.repo, 'merge', '-q', how, ...(how === '--no-ff' ? ['-m', 'By hand'] : []), head);
    byHand(c, { 'mine.txt': 'my own work\n' }, 'My own work');
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(landed(c).combinedSha, head, 'never the tip, which is somebody else\'s');
    await undo(c);
    assert.deepEqual(['mine.txt', 'p1.txt', 'p2.txt', 'a.txt'].map(c.main), ['my own work', null, null, 'one']);
  }));

  test('a pull request the host rebased is taken out whole, not only its last commit', async () => {
    let sha: string | null = null, head = '';
    await withCrew({ real: true, project: { landing: 'pull_request' }, scripts: two, git: (g) => ({ ...g, pushBranch: async (_p, s) => { head = s; return { ok: true }; } }),
      pulls: { available: async () => true, open: async () => ({ url: 'https://example.com/pr/1', number: 1 }), state: async () => (sha ? { state: 'merged', sha } : { state: 'open', sha: null }) } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.until('it is open', () => c.store.list('landing')[0]?.status === 'pr_open');
      byHand(c, { 'z.txt': 'z\n' }, 'Other');
      git(c.repo, 'fetch', '-q', mirror(c), head);
      git(c.repo, 'checkout', '-q', 'main'); git(c.repo, 'cherry-pick', `${head}~2..${head}`);
      const last = git(c.repo, 'rev-parse', 'HEAD');
      git(c.repo, 'checkout', '-q', '--detach');
      sha = last;
      await c.phase('done');
      await c.act('project.update', { id: 'prj_1', landing: 'merge' });
      await undo(c);
      assert.deepEqual(['p1.txt', 'p2.txt', 'z.txt'].map(c.main), [null, null, 'z']);
    })();
  });

  test('work that somebody changed since: what doesn\'t clash stays, and a clash goes to an agent', async () => {
    const turns: string[] = [];
    await withCrew({ real: true, files: { 'a.txt': `${Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')}\n` }, scripts: { build: async (agent) => {
      turns.push(agent.prompt);
      const now = await agent.peek('a.txt') ?? '';
      return makes({ 'a.txt': turns.length === 1 ? now.replace('line 2\n', 'agent 2\n') : now.replace('person over agent', 'line 2') })(agent);
    } } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.phase('done');
      const first = landed(c).id, text = `${c.main('a.txt')}\n`;
      byHand(c, { 'a.txt': text.replace('line 18', 'person 18') }, 'Elsewhere in the same file');
      await undo(c);
      assert.match(c.main('a.txt')!, /line 2\n[^]*person 18/);
      await assert.rejects(c.act('landing.revert', { landingId: first }), /undone already/);

      // Taking the undo back brings the work in again, and then it can be undone again.
      await undo(c);
      assert.match(c.main('a.txt')!, /agent 2\n[^]*person 18/);
      byHand(c, { 'a.txt': `${c.main('a.txt')}\n`.replace('agent 2', 'person over agent') }, 'The very same line');
      const job = await c.act('landing.revert', { landingId: first });
      const d = await c.until('an agent did it and a person is asked', () => c.open('land').find((x) => x.jobId === job.id));
      assert.match(turns.at(-1)!, /can't be reversed automatically/);
      assert.match(c.main('a.txt')!, /person over agent/, 'nothing is thrown away before somebody has looked');
      await c.answer('land', 'merge', null, d.id);
      await c.until('it is out', () => c.store.must('job', job.id).state === 'done');
      assert.match(c.main('a.txt')!, /line 2\n[^]*person 18/);
    })();
  });
});

describe('pull requests', { concurrency: 3 }, () => {
  const opened = { url: 'https://example.com/pr/1', number: 1 };
  test('one for a job on another branch asks to be merged into that branch', async () => {
    let into = '';
    await withCrew({ project: { landing: 'pull_request' }, git: (g) => ({ ...g, pushBranch: async () => ({ ok: true }) }),
      pulls: { available: async () => true, open: async (_p, _branch, target) => { into = target; return opened; }, state: async () => ({ state: 'open', sha: null }) } }, async (c) => {
      c.ask('x', { planMode: 'never', baseBranch: 'release-1' });
      await c.answer('land', 'merge');
      await c.until('it is open', () => into);
      assert.equal(into, 'release-1');
    })();
  });

  test('a task dropped while its pull request opens stays out, and the person hears about the request', async () => {
    const g = gate();
    await withCrew({ project: { landing: 'pull_request' }, git: (x) => ({ ...x, pushBranch: async () => ({ ok: true }) }),
      pulls: { available: async () => true, open: async () => { await g.wait(); return opened; }, state: async () => ({ state: 'open', sha: null }) } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.until('it is being opened', () => g.reached);
      await c.act('task.drop', { id: c.task().id });
      g.open();
      const told = await c.until('the person is told', () => c.store.list('message', 'jobId = ?', job.id).find((m) => m.text.includes(opened.url)));
      assert.match(told.text, /Close it there/);
      assert.deepEqual([c.task().phase, c.store.list('landing')[0]!.status], ['dropped', 'ejected']);
    })();
  });
});

test('after “It works again”, what failed before is run again: a real clash goes to the agent', async () => {
  let down = false;
  await withCrew({ checks: { Tests: (at) => (down ? 'No database' : read(at, 'b.txt') && read(at, 'hand.txt') ? 'They clash' : null) } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.phase('approving');
    c.small!.person({ 'hand.txt': 'x' });
    down = true;
    await c.answer('land', 'merge');
    await c.decision('frozen');
    down = false;
    await c.answer('frozen', 'unfreeze');
    await c.until('it goes back to the agent', () => c.task().counters.ejects);
    assert.equal(c.open('frozen').length, 0);
  })();
});

test('locks that git left behind in an agent\'s folder don\'t stop newer work from being brought in', async () => {
  let turns = 0;
  await withCrew({ real: true, scripts: { build: async (agent) => {
    if (++turns > 1) await agent.quietly('git', ['merge', '-X', 'ours', 'main']);
    const r = await makes({ 'a.txt': `mine ${turns}\n` })(agent);
    if (turns === 1) for (const at of ['refs/heads/main.lock', 'refs/heads/crewline/shop-1-1.lock', 'packed-refs.lock', 'index.lock']) writeFileSync(join(agent.cwd, '.git', at), '');
    return r;
  } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.phase('approving');
    byHand(c, { 'a.txt': 'theirs\n' }, 'Theirs');
    await c.answer('land', 'merge');
    await c.until('handed in again, or asked', () => c.open('environment')[0] ?? (turns > 1 && c.open('land')[0]));
    assert.equal(c.open('environment').length, 0);
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('a.txt'), 'mine 2');
  })();
});

describe('a folder that is in use', { concurrency: 2 }, () => {
  test('is waited for, and the merge then goes through by itself', async () => {
    let tries = 0;
    await withCrew({ git: (g) => ({ ...g, push: async (...a) => (++tries < 3 ? { ok: false, reason: 'busy', detail: 'x' } : g.push(...a)) }) }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      await c.phase('done');
      assert.deepEqual([tries, c.open().length, c.merges()], [3, 0, 1]);
    })();
  });

  test('for long is said as it is, and trying again works', async () => {
    let busy = true;
    await withCrew({ git: (g) => ({ ...g, push: async (...a) => (busy ? { ok: false, reason: 'busy', detail: 'There is a lock.' } : g.push(...a)) }) }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      const d = await c.decision('environment');
      assert.match(d.title, /is in use/);
      assert.match(d.detail, /There is a lock/);
      assert.doesNotMatch(d.title + d.detail, /overwritten/);
      busy = false;
      await c.answer('environment', 'retry');
      await c.phase('done');
    })();
  });
});
