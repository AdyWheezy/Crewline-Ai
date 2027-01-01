import assert from 'node:assert/strict';
import { chmodSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { Mirrors } from '../src/git/mirror.ts';
import { diff } from '../src/git/diff.ts';
import { Git } from '../src/git/run.ts';
import { secretIn } from '../src/git/hygiene.ts';
import { commit, existsSync, join, kit, local, put, read, repo, sh, work } from './gitKit.ts';

const k = kit();
after(() => k.close());

test('another system user can pass through to a folder of its own, and read nothing on the way', { skip: process.platform === 'win32' && 'Windows has no such modes' }, async () => {
  const p = local(await repo(k, 'modes')), base = await k.git.sync(p), dir = join(k.data, 'git', p.id), mode = (at: string): number => statSync(at).mode & 0o777;
  const t = await k.git.createWorktree(p, { attemptId: 'att_1', branch: 'crewline/x', from: base }), look = await k.git.checkout(p, base, 'check');
  assert.deepEqual([dir, join(dir, 'mirror.git'), join(dir, 'state'), join(dir, 'work'), join(dir, 'tmp'), t.path, look.path].map(mode), [0o711, 0o700, 0o700, 0o711, 0o711, 0o700, 0o700]);
  await look.dispose();
  // Folders made before this was so are put right.
  chmodSync(join(dir, 'mirror.git'), 0o755);
  await k.git.sync(p);
  assert.equal(mode(join(dir, 'mirror.git')), 0o700);
});

test('locks left in an agent\'s folder are removed, but never through a link', async () => {
  const p = local(await repo(k, 'left')), base = await k.git.sync(p), t = await k.git.createWorktree(p, { attemptId: 'att_1', branch: 'crewline/x', from: base });
  const left = ['index.lock', 'HEAD.lock', 'refs/heads/main.lock', 'refs/heads/crewline/x.lock'].map((f) => join(t.path, '.git', f)), elsewhere = join(k.dir, 'theirs');
  for (const f of left) writeFileSync(f, '');
  put(elsewhere, { 'main.lock': '' });
  symlinkSync(elsewhere, join(t.path, '.git', 'refs', 'far'), 'junction');
  await k.git.unlock(p, t.path);
  assert.deepEqual([...left, join(elsewhere, 'main.lock')].map(existsSync), [false, false, false, false, true]);
});

describe('an agent\'s folder', { concurrency: true }, () => {
  test('work goes out on a branch and comes back as an exact commit', async () => {
    const p = local(await repo(k, 'plain', { 'a.txt': 'one\n', 'gone.txt': 'x\n', 'old name.txt': 'a\nb\nc\nd\ne\n', 'naïve/ünï code.txt': 'hé\n' }));
    const base = await k.git.sync(p), t = await k.git.createWorktree(p, { attemptId: 'att_1', branch: 'crewline/shop-1-1', from: base });
    assert.equal(await sh(k, t.path, 'remote'), '');
    assert.equal(await sh(k, t.path, 'status', '--porcelain'), '');
    assert.equal(await sh(k, t.path, 'branch', '--show-current'), 'crewline/shop-1-1');
    assert.equal(await sh(k, t.path, 'rev-parse', 'main'), base);
    await sh(k, t.path, 'rm', '-q', 'gone.txt'); await sh(k, t.path, 'mv', 'old name.txt', 'new nämé.txt');
    const head = await commit(k, t.path, { 'a.txt': 'one\ntwo\n', 'pic.bin': Buffer.from([0, 1, 2, 0]), 'naïve/ünï code.txt': 'hé hé\n' });
    const s = await k.git.submit(p, t.path, base);
    assert.deepEqual(s.problems, []);
    assert.deepEqual([s.headSha, s.baseSha, s.commits, s.added, s.removed], [head, base, 1, 2, 2]);
    assert.deepEqual(s.files.map((f) => [f.path, f.change]).sort(), [['a.txt', 'modified'], ['gone.txt', 'deleted'], ['naïve/ünï code.txt', 'modified'], ['new nämé.txt', 'renamed'], ['pic.bin', 'added']]);
    const d = await k.git.diff(p, base, head);
    assert.equal(d.truncated, false);
    assert.equal(d.files.find((f) => f.path === 'pic.bin')!.binary, true);
    assert.equal(d.files.find((f) => f.change === 'renamed')!.oldPath, 'old name.txt');
    assert.match(d.files.find((f) => f.path === 'a.txt')!.patch!, /^diff --git a\/a\.txt b\/a\.txt\n[^]*\+two\n$/);
    assert.match(d.files.find((f) => f.path.startsWith('naïve'))!.patch!, /\+hé hé/);
  });

  test('says what still has to be tidied, in words the agent can act on', async () => {
    const p = local(await repo(k, 'untidy', { 'a.txt': 'one\n', '.gitignore': 'ignored/\n' }));
    const w = await work(k, p, 'att_2', { 'a.txt': '<<<<<<< HEAD\none\n=======\ntwo\n>>>>>>> other\n', 'src/key.ts': `const k = 'AKIA${'QWERTYUIOPASDF23'}'\n`, '.env': 'X=1\n', '.env.example': 'X=\n' });
    // Taken out again, but still in the history.
    await commit(k, w.path, { 'src/key.ts': 'const k = process.env.K\n' });
    put(w.path, { 'left over.txt': 'x', 'ignored/x': 'x', 'node_modules/x/index.js': 'x', 'inner/x': 'x' });
    await sh(k, join(w.path, 'inner'), 'init', '-q');
    const { problems } = await k.git.submit(p, w.path, w.base);
    assert.equal(problems.length, 5, problems.join('\n'));
    assert.match(problems[0]!, /^left over\.txt has changes that aren't committed/);
    assert.match(problems[1]!, /^inner\/ is a repository of its own/);
    assert.match(problems[2]!, /^\.env usually holds secrets/);
    assert.match(problems[3]!, /Conflict markers are still in a\.txt/);
    assert.match(problems[4]!, /^src\/key\.ts looks like it holds an AWS access key/);
    assert.ok(!problems.join().includes('AKIA'));
  });

  test('a repository inside this one that was committed as a bare pointer is refused, and a real submodule is not', async () => {
    const p = local(await repo(k, 'pointer')), w = await work(k, p, 'att_2b', {});
    put(w.path, { 'inner/x': 'x' });
    await sh(k, join(w.path, 'inner'), 'init', '-q'); await commit(k, join(w.path, 'inner'), { y: 'y' });
    await commit(k, w.path, { 'b.txt': 'b\n' });
    const { problems } = await k.git.submit(p, w.path, w.base);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, /^inner is a repository of its own inside this one/);
    await commit(k, w.path, { '.gitmodules': '[submodule "inner"]\n\tpath = inner\n\turl = https://example.com/inner.git\n' });
    assert.deepEqual((await k.git.submit(p, w.path, w.base)).problems, []);
  });

  test('no commits, a rewritten history and a broken folder are all said plainly', async () => {
    const p = local(await repo(k, 'odd')), base = await k.git.sync(p);
    const t = await k.git.createWorktree(p, { attemptId: 'att_3', branch: 'crewline/x', from: base });
    assert.deepEqual((await k.git.submit(p, t.path, base)).problems, ['Nothing has been committed yet.']);
    await sh(k, t.path, 'checkout', '-q', '--orphan', 'other'); await commit(k, t.path, { 'b.txt': 'b' });
    assert.match((await k.git.submit(p, t.path, base)).problems[0]!, /history was rewritten/);
    writeFileSync(join(t.path, '.git', 'HEAD'), 'nonsense');
    assert.match((await k.git.submit(p, t.path, '')).problems[0]!, /can't be read/);
    // A detached HEAD is fine: what counts is the commit.
    const w = await work(k, p, 'att_3b', { 'c.txt': 'c' });
    await sh(k, w.path, 'checkout', '-q', '--detach');
    assert.deepEqual((await k.git.submit(p, w.path, base)).problems, []);
  });

  test('an old attempt can be handed the newest version, and is then compared with that', async () => {
    const at = await repo(k, 'newer'), p = local(at), w = await work(k, p, 'att_4', { 'mine.txt': 'mine\n' });
    await commit(k, at, { 'theirs.txt': 'theirs\n' });
    const next = await k.git.sync(p), again = await k.git.createWorktree(p, { attemptId: 'att_4', branch: 'crewline/att_4', from: next });
    assert.deepEqual([again.path, again.baseSha], [w.path, w.base]);
    assert.equal(await sh(k, w.path, 'rev-parse', 'main'), next);
    assert.equal(await sh(k, w.path, 'rev-parse', 'HEAD'), w.head);
    assert.equal((await k.git.submit(p, w.path, w.base)).baseSha, w.base);
    await sh(k, w.path, 'merge', '-q', '--no-edit', 'main');
    const s = await k.git.submit(p, w.path, w.base);
    assert.deepEqual([s.baseSha, s.files.map((f) => f.path), s.problems], [next, ['mine.txt'], []]);
    await sh(k, w.path, 'fsck', '--strict');
  });

  test('a snapshot changes nothing for the agent, and brings everything back', async () => {
    const p = local(await repo(k, 'snap', { 'a.txt': 'one\n', 'b.txt': 'b\n', '.gitignore': '*.log\n' })), w = await work(k, p, 'att_5', { 'c.txt': 'c\n' });
    put(w.path, { 'a.txt': 'edited\n', 'new file.txt': 'new\n', 'x.log': 'log\n' }); rmSync(join(w.path, 'b.txt'));
    await sh(k, w.path, 'add', 'a.txt');
    const before = await sh(k, w.path, 'status', '--porcelain'), ref = 'refs/crewline/attempts/att_5/latest';
    assert.match((await k.git.snapshot(p, w.path, ref))!, /^[0-9a-f]{40}$/);
    assert.equal(await sh(k, w.path, 'status', '--porcelain'), before);
    assert.equal(await k.git.snapshot(p, w.path, ref), null);
    // The agent makes a mess, and commits it.
    put(w.path, { 'b.txt': 'wrong\n', 'junk.txt': 'junk\n' }); await commit(k, w.path, { 'a.txt': 'worse\n' });
    await k.git.restore(p, w.path, ref);
    assert.equal(await sh(k, w.path, 'rev-parse', 'HEAD'), w.head);
    assert.deepEqual([read(w.path, 'a.txt'), read(w.path, 'new file.txt'), read(w.path, 'x.log'), existsSync(join(w.path, 'b.txt')), existsSync(join(w.path, 'junk.txt'))], ['edited\n', 'new\n', 'log\n', false, false]);
    // The whole folder is gone.
    rmSync(w.path, { recursive: true, force: true });
    const again = await k.git.createWorktree(p, { attemptId: 'att_5', branch: 'crewline/att_5', from: w.base });
    await k.git.restore(p, again.path, ref);
    assert.deepEqual([read(w.path, 'a.txt'), read(w.path, 'c.txt'), await sh(k, w.path, 'rev-parse', 'HEAD')], ['edited\n', 'c\n', w.head]);
    await commit(k, w.path, {});
    assert.deepEqual((await k.git.submit(p, w.path, w.base)).files.map((f) => f.path), ['a.txt', 'b.txt', 'c.txt', 'new file.txt']);
  });

  test('files survive an agent that breaks its own .git', async () => {
    const p = local(await repo(k, 'broken')), w = await work(k, p, 'att_6', { 'c.txt': 'c\n' });
    put(w.path, { 'precious.txt': 'keep me\n' });
    await k.git.snapshot(p, w.path, 'one');
    rmSync(join(w.path, '.git'), { recursive: true, force: true });
    put(w.path, { 'more.txt': 'more\n' });
    assert.ok(await k.git.snapshot(p, w.path, 'two'));
    await k.git.restore(p, w.path, 'two');
    assert.deepEqual([await sh(k, w.path, 'rev-parse', 'HEAD'), await sh(k, w.path, 'status', '--porcelain')], [w.head, '?? more.txt\n?? precious.txt']);
  });

  test('a checkout is one exact commit, clean, with no way back', async () => {
    const at = await repo(k, 'co'), p = local(at), sha = await k.git.sync(p);
    await commit(k, at, { 'a.txt': 'later\n' });
    const c = await k.git.checkout(p, sha, 'check: Tests/1');
    assert.deepEqual([read(c.path, 'a.txt'), await sh(k, c.path, 'rev-parse', 'HEAD'), await sh(k, c.path, 'remote'), await sh(k, c.path, 'status', '--porcelain')], ['one\ntwo\nthree\n', sha, '', '']);
    await c.dispose();
    assert.equal(existsSync(c.path), false);
    await assert.rejects(k.git.checkout(p, 'e'.repeat(40), 'x'), /no longer exists/);
  });

  test('line endings: Windows files stay as they were, and tools that write CRLF make no noise', async () => {
    const p = local(await repo(k, 'crlf', { 'dos.txt': 'a\r\nb\r\n', 'unix.txt': 'a\nb\n', 'forced.bat': 'echo\r\n', '.gitattributes': '*.bat text eol=crlf\n' }));
    const w = await work(k, p, 'att_7', { 'dos.txt': 'a\r\nb\r\nc\r\n' }), s = await k.git.submit(p, w.path, w.base);
    assert.deepEqual([s.problems, s.added, s.removed, read(w.path, 'forced.bat')], [[], 1, 0, 'echo\r\n']);
    if (process.platform !== 'win32') return;
    await commit(k, w.path, { 'unix.txt': 'a\r\nb\r\nc\r\n' });
    const again = await k.git.submit(p, w.path, w.base);
    assert.deepEqual([again.problems, again.added, again.removed], [[], 2, 0]);
  });

  test('a diff that is cut short says so, and names what is generated', async () => {
    const at = await repo(k, 'big', { 'a.txt': 'a\n', '.gitattributes': 'made.txt linguist-generated\n' }), p = local(at), base = await k.git.sync(p);
    await commit(k, at, { 'a.txt': 'b\n', 'huge.txt': 'line\n'.repeat(9000), 'package-lock.json': '{}\n', 'made.txt': 'x\n', 'sneaky.js': 'evil()\n', '.gitattributes': 'made.txt linguist-generated\nsneaky.js linguist-generated -diff\n' });
    const head = await k.git.sync(p), d = await k.git.diff(p, base, head), by = (n: string) => d.files.find((f) => f.path === n)!;
    assert.equal(d.truncated, true);
    assert.deepEqual([by('huge.txt').patch, by('huge.txt').added, by('package-lock.json').generated, by('made.txt').generated, by('sneaky.js').generated, by('a.txt').generated], [null, 9000, true, true, false, false]);
    assert.match(by('sneaky.js').patch!, /\+evil\(\)/);
    const m = new Mirrors(new Git(join(k.data, 'git')), k.data, () => null, () => {}), few = await diff(m, p, base, head, { files: 3, lines: 4000, fileChars: 1e6, totalChars: 1e6 });
    assert.deepEqual([few.files.length, few.truncated], [3, true]);
  });

  test('ended work is forgotten after a while, and open work never is', async () => {
    const p = local(await repo(k, 'ended')), a = await work(k, p, 'att_8', { 'x.txt': 'x' }), b = await work(k, p, 'att_9', { 'y.txt': 'y' });
    await k.git.submit(p, a.path, a.base); await k.git.submit(p, b.path, b.base);
    await k.git.removeWorktree(p, a.path);
    assert.equal(existsSync(a.path), false);
    assert.equal(await k.git.prune(p, 7), 0);
    await k.git.diff(p, a.base, a.head);
    assert.equal(await k.git.prune(p, 0), 1);
    assert.deepEqual((await k.git.submit(p, b.path, b.base)).problems, []);
    await assert.rejects(k.git.removeWorktree(p, k.dir), /didn't make/);
  });

  test('many agents at once don\'t trip over each other', async () => {
    const p = local(await repo(k, 'busy'));
    const all = await Promise.all(Array.from({ length: 5 }, async (_, i) => { const w = await work(k, p, `att_m${i}`, { [`f${i}.txt`]: 'x\n' }); return k.git.submit(p, w.path, w.base); }));
    assert.deepEqual(all.map((s) => [s.files[0]!.path, s.problems.length]), Array.from({ length: 5 }, (_, i) => [`f${i}.txt`, 0]));
  });
});

test('placeholders are not secrets', () => {
  for (const line of ['ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', 'AKIAIOSFODNN7EXAMPLE', 'const sk = "sk-short"', 'AKIAAAAAAAAAAAAAAAAA']) assert.equal(secretIn(line), null, line);
  assert.equal(secretIn(`-----BEGIN RSA ${'PRIVATE'} KEY-----`), 'a private key');
});
