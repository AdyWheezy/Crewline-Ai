import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import type { Project } from '@crewline/protocol';
import { commit, existsSync, join, kit, local, put, read, repo, sh, tipOf, work } from './gitKit.ts';

const k = kit();
after(() => k.close());

/** Finished work, combined and ready to push. It is made on a side branch of the same folder, which is quicker than going through an agent's. */
async function ready(p: Project, id: string, files: Record<string, string>): Promise<{ sha: string; base: string; head: string; push(): ReturnType<typeof k.git.push> }> {
  const at = p.source.kind === 'local' ? p.source.path : '', open = read(at, '.git/HEAD').trim().replace('ref: refs/heads/', '');
  await sh(k, at, 'switch', '-q', '-c', id, 'main');
  const head = await commit(k, at, files);
  await sh(k, at, 'checkout', '-q', open);
  const c = await k.git.combine(p, head, `Merge ${id}\n\nWith a body`);
  assert.ok(c.ok);
  return { sha: c.sha, base: c.base, head, push: () => k.git.push(p, c.sha, p.defaultBranch, c.base) };
}
test('the new tests of some work are put on the code as it was, and nothing else', async () => {
  const at = await repo(k, 'overlay', { 'a.txt': 'one\n', 'test/old.js': 'old\n' }), p = local(at), base = await k.git.sync(p);
  const w = await work(k, p, 'att_1', { 'a.txt': 'two\n', 'b.txt': 'b\n', 'test/old.js': 'changed\n', 'test/é new.js': 'new\n' });
  const s = await k.git.submit(p, w.path, w.base), made = await k.git.overlay(p, base, s.headSha, ['test/old.js', 'test/é new.js', 'test/gone.js']);
  assert.deepEqual((await k.git.diff(p, base, made)).files.map((f) => [f.path, f.change]), [['test/old.js', 'modified'], ['test/é new.js', 'added']]);
  const files = await Promise.all(['a.txt', 'b.txt', 'test/old.js', 'test/é new.js', 'gone', 'test'].map((f) => k.git.file(p, made, f)));
  assert.deepEqual(files, ['one\n', null, 'changed\n', 'new\n', null, null]);
  await assert.rejects(k.git.file(p, 'main', 'a.txt'));
  assert.equal(await tip(at), base, 'their own folder is left alone');
});

const tip = (at: string, ref = 'main'): Promise<string> => tipOf(k, at, ref);

describe('merging into the person\'s own folder', { concurrency: true }, () => {
  test('a clean folder follows along, and unrelated work in progress stays exactly as it is', async () => {
    const at = await repo(k, 'follow', { 'a.txt': 'one\n', 'mine.txt': 'mine\n', 'staged.txt': 's\n', '.gitignore': '.env\n', 'gone.txt': 'x\n', 'd/f': 'x\n' }), p = local(at);
    const w = await work(k, p, 'att_1', {});
    await sh(k, w.path, 'rm', '-q', 'gone.txt', 'd/f');
    await commit(k, w.path, { 'a.txt': 'one\ntwo\n', 'dir é/new.txt': 'new\n', d: 'a file now\n' });
    const s = await k.git.submit(p, w.path, w.base), c = await k.git.combine(p, s.headSha, 'Merge it');
    assert.ok(c.ok);
    put(at, { 'mine.txt': 'unsaved\n', 'staged.txt': 'staged\n', 'untracked.txt': 'u\n', '.env': 'SECRET\n' }); await sh(k, at, 'add', 'staged.txt');
    const before = await sh(k, at, 'status', '--porcelain');
    assert.deepEqual(await k.git.push(p, c.sha, 'main', c.base), { ok: true });
    assert.deepEqual([await tip(at), await sh(k, at, 'branch', '--show-current'), await sh(k, at, 'status', '--porcelain')], [c.sha, 'main', before]);
    assert.deepEqual([read(at, 'a.txt'), read(at, 'dir é/new.txt'), read(at, 'd'), read(at, 'mine.txt'), read(at, '.env'), existsSync(join(at, 'gone.txt'))], ['one\ntwo\n', 'new\n', 'a file now\n', 'unsaved\n', 'SECRET\n', false]);
    assert.equal(await sh(k, at, 'log', '-1', '--format=%s|%P'), `Merge it|${c.base} ${s.headSha}`);
    assert.equal(await sh(k, at, 'reflog', '-1', '--format=%gs'), 'crewline: merged');
    await sh(k, at, 'fsck', '--strict');
    assert.equal(await k.git.contains(p, 'main', s.headSha), true);
  });

  test('nothing moves when the merge would touch their unsaved work', async () => {
    const at = await repo(k, 'unsaved', { 'a.txt': 'one\n', 'b.txt': 'b\n', '.gitignore': 'local.cfg\n' }), p = local(at);
    const w = await work(k, p, 'att_1', { 'a.txt': 'two\n', 'b.txt': 'bb\n', 'fresh.txt': 'theirs\n' });
    put(w.path, { 'local.cfg': 'x\n' }); await sh(k, w.path, 'add', '-f', 'local.cfg'); await sh(k, w.path, 'commit', '-q', '-m', 'forced');
    const s = await k.git.submit(p, w.path, w.base), c = await k.git.combine(p, s.headSha, 'm');
    assert.ok(c.ok);
    const refused = async (why: RegExp): Promise<void> => {
      const was = await sh(k, at, 'status', '--porcelain', '--ignored'), at0 = await tip(at), got = await k.git.push(p, c.sha, 'main', c.base);
      assert.ok(!got.ok); assert.equal(got.reason, 'dirty'); assert.match(got.detail, why);
      assert.deepEqual([await sh(k, at, 'status', '--porcelain', '--ignored'), await tip(at)], [was, at0]);
    };
    put(at, { 'a.txt': 'my edit\n' });
    await refused(/^You have changes in a\.txt that this merge also changes\. Commit or stash them in .*unsaved, then try again\.$/);
    await sh(k, at, 'add', 'a.txt'); await refused(/changes in a\.txt/);
    await sh(k, at, 'reset', '-q', '--hard'); rmSync(join(at, 'b.txt')); await refused(/changes in b\.txt/);
    await sh(k, at, 'checkout', '-q', '--', 'b.txt'); put(at, { 'fresh.txt': 'mine\n' }); await refused(/^fresh\.txt in .* isn't in Git/);
    rmSync(join(at, 'fresh.txt'));
    // Git itself would overwrite a file it was told to ignore.
    put(at, { 'local.cfg': 'my settings\n' }); await refused(/^local\.cfg in .* isn't in Git/); assert.equal(read(at, 'local.cfg'), 'my settings\n'); rmSync(join(at, 'local.cfg'));
    mkdirSync(join(at, 'fresh.txt')); put(at, { 'fresh.txt/keep': 'mine\n' }); await refused(/^fresh\.txt\/keep in/); rmSync(join(at, 'fresh.txt'), { recursive: true });
    assert.deepEqual(await k.git.push(p, c.sha, 'main', c.base), { ok: true });
    assert.equal(await sh(k, at, 'status', '--porcelain'), '');
  });

  test('changes that Git was told to leave alone are theirs too, and they hear which', async () => {
    for (const mark of ['assume-unchanged', 'skip-worktree']) {
      const at = await repo(k, mark, { 'config.js': 'one\n', 'same.js': 'one\n', 'a.txt': 'x\n' }), p = local(at), r = await ready(p, 'att_1', { 'config.js': 'two\n', 'same.js': 'two\n' });
      await sh(k, at, 'update-index', `--${mark}`, 'config.js', 'same.js'); put(at, { 'config.js': 'my own settings\n' });
      const no = await r.push();
      assert.ok(!no.ok); assert.equal(no.reason, 'dirty', no.detail); assert.match(no.detail, /^You have changes in config\.js that this merge also changes\. Git was told to ignore changes in config\.js/);
      await sh(k, at, ...(/Run "git (.*?)"/.exec(no.detail)![1]!.split(' '))); assert.equal(await sh(k, at, 'status', '--porcelain'), ' M config.js', 'the command it gives works');
      await sh(k, at, 'update-index', `--${mark}`, 'config.js');
      assert.deepEqual([read(at, 'config.js'), await tip(at)], ['my own settings\n', r.base]);
      put(at, { 'config.js': 'one\n' });
      assert.deepEqual(await r.push(), { ok: true });
      assert.deepEqual([read(at, 'config.js'), read(at, 'same.js'), await sh(k, at, 'status', '--porcelain')], ['two\n', 'two\n', '']);
      assert.deepEqual((await sh(k, at, 'ls-files', '-v')).split('\n').map((l) => l[0]), mark === 'skip-worktree' ? ['H', 'S', 'S'] : ['H', 'h', 'h'], 'and the files stay marked');
    }
  });

  test('another branch open: only the reference moves', async () => {
    const at = await repo(k, 'elsewhere'), p = local(at);
    const r = await ready(p, 'att_1', { 'a.txt': 'changed\n' });
    await sh(k, at, 'switch', '-q', '-c', 'my-work'); put(at, { 'a.txt': 'mid edit\n' });
    assert.deepEqual(await r.push(), { ok: true });
    assert.deepEqual([await tip(at), read(at, 'a.txt'), await sh(k, at, 'status', '--porcelain')], [r.sha, 'mid edit\n', ' M a.txt']);
    // The same goes for a detached HEAD, and for a bare repository.
    await sh(k, at, 'checkout', '-q', '-f', '--detach');
    const next = await ready(p, 'att_2', { 'b.txt': 'b\n' });
    assert.deepEqual(await next.push(), { ok: true });
    await sh(k, k.dir, 'clone', '-q', '--bare', at, join(k.dir, 'naked.git'));
    const q = local(join(k.dir, 'naked.git')), w = await work(k, q, 'att_3', { 'c.txt': 'c\n' }), last = await k.git.combine(q, (await k.git.submit(q, w.path, w.base)).headSha, 'm');
    assert.ok(last.ok);
    assert.deepEqual(await k.git.push(q, last.sha, 'main', last.base), { ok: true });
    assert.equal(await tip(join(k.dir, 'naked.git')), last.sha);
  });

  test('the branch open in a second worktree is looked after too', async () => {
    const at = await repo(k, 'linked'), p = local(at), second = join(k.dir, 'second tree'), r = await ready(p, 'att_1', { 'a.txt': 'new\n' });
    await sh(k, at, 'switch', '-q', '-c', 'side'); await sh(k, at, 'worktree', 'add', '-q', second, 'main');
    put(second, { 'a.txt': 'edit\n' });
    const no = await r.push();
    assert.ok(!no.ok && no.reason === 'dirty' && no.detail.includes('second tree'));
    await sh(k, second, 'checkout', '-q', '--', '.');
    assert.deepEqual(await r.push(), { ok: true });
    assert.deepEqual([read(second, 'a.txt'), await sh(k, second, 'status', '--porcelain'), await sh(k, at, 'status', '--porcelain')], ['new\n', '', '']);
  });

  test('the branch moved since the test: nothing happens, and doing it again works', async () => {
    const at = await repo(k, 'moved'), p = local(at), r = await ready(p, 'att_1', { 'b.txt': 'b\n' }), mine = await commit(k, at, { 'c.txt': 'c\n' });
    const got = await r.push();
    assert.ok(!got.ok); assert.equal(got.reason, 'moved'); assert.equal(await tip(at), mine);
    const again = await k.git.combine(p, r.head, 'Again');
    assert.ok(again.ok); assert.equal(again.base, mine);
    assert.deepEqual(await k.git.push(p, again.sha, 'main', again.base), { ok: true });
    await assert.rejects(k.git.push(p, r.head, 'main', again.sha), /Refusing to push/);
  });

  test('in the middle of a rebase or a merge, Crewline waits', async () => {
    const at = await repo(k, 'midway'), p = local(at), r = await ready(p, 'att_1', { 'b.txt': 'b\n' });
    await sh(k, at, 'switch', '-q', '-c', 'x', 'main'); await commit(k, at, { 'a.txt': 'x\n' }); await sh(k, at, 'switch', '-q', 'main');
    writeFileSync(join(at, '.git', 'MERGE_HEAD'), `${await tip(at, 'x')}\n`);
    const merging = await r.push();
    assert.ok(!merging.ok); assert.match(merging.detail, /in the middle of a merge on main/);
    rmSync(join(at, '.git', 'MERGE_HEAD')); await sh(k, at, 'checkout', '-q', '--detach');
    mkdirSync(join(at, '.git', 'rebase-merge')); writeFileSync(join(at, '.git', 'rebase-merge', 'head-name'), 'refs/heads/main\n');
    const rebasing = await r.push();
    assert.ok(!rebasing.ok); assert.match(rebasing.detail, /in the middle of a rebase on main/);
  });

  test('cut off halfway or not written down: repeating the push finishes it once', async () => {
    const at = await repo(k, 'cut'), p = local(at), r = await ready(p, 'att_1', { 'a.txt': 'new\n', 'b.txt': 'b\n' });
    // The files and the index were updated, and then the power went before the branch moved.
    await sh(k, at, 'read-tree', '-m', '-u', 'HEAD', r.head);
    assert.equal(await tip(at), r.base);
    assert.deepEqual(await r.push(), { ok: true });
    assert.deepEqual([await tip(at), await sh(k, at, 'status', '--porcelain')], [r.sha, '']);
    // It was all done, but the server stopped before it wrote that down.
    assert.deepEqual(await r.push(), { ok: true });
    await commit(k, at, { 'later.txt': 'later\n' });
    assert.deepEqual(await r.push(), { ok: true });
    const c = await k.git.combine(p, r.head, 'Twice');
    assert.ok(c.ok); assert.equal(c.sha, await tip(at));
    assert.equal((await sh(k, at, 'log', '--merges', '--oneline')).split('\n').length, 1);
  });

  test('a file another program holds open: everything is put back', async () => {
    const at = await repo(k, 'held', { 'a.txt': 'one\n', 'sub/z.txt': 'z\n' }), p = local(at), r = await ready(p, 'att_1', { 'a.txt': 'two\n', 'b.txt': 'b\n', 'sub/z.txt': 'zz\n' });
    // Old enough for git to trust without reading it, so it is writing that fails.
    for (const f of ['a.txt', 'sub/z.txt']) utimesSync(join(at, f), 1e9, 1e9);
    await sh(k, at, 'update-index', '--refresh');
    let free: () => Promise<void> = async () => {};
    if (process.platform === 'win32') {
      const child = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open($env:HELD,'Open','Read','None'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()`], { env: { ...process.env, HELD: join(at, 'sub', 'z.txt') }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      await new Promise((done) => child.stdout.once('data', done));
      free = () => new Promise((done) => { child.on('close', () => done()); child.stdin.end('\n'); });
    } else { chmodSync(join(at, 'sub'), 0o555); free = async () => chmodSync(join(at, 'sub'), 0o755); if (process.getuid?.() === 0) { await free(); return; } }
    const got = await r.push().finally(free);
    assert.ok(!got.ok); assert.equal(got.reason, 'busy'); assert.match(got.detail, /couldn't be updated/);
    assert.deepEqual([await tip(at), read(at, 'a.txt'), read(at, 'sub/z.txt'), existsSync(join(at, 'b.txt')), await sh(k, at, 'status', '--porcelain')], [r.base, 'one\n', 'z\n', false, '']);
    assert.deepEqual(await r.push(), { ok: true });
    assert.equal(await sh(k, at, 'status', '--porcelain'), '');
  });

  test('files are written with the line endings this person uses', async () => {
    const at = await repo(k, 'endings', { 'a.txt': 'one\n' });
    await sh(k, at, 'config', 'core.autocrlf', 'true'); rmSync(join(at, 'a.txt')); await sh(k, at, 'checkout', '-q', '--', 'a.txt');
    assert.equal(read(at, 'a.txt'), 'one\r\n');
    const r = await ready(local(at), 'att_1', { 'a.txt': 'one\ntwo\n', 'b.txt': 'b\n' });
    assert.deepEqual(await r.push(), { ok: true });
    assert.deepEqual([read(at, 'a.txt'), read(at, 'b.txt'), await sh(k, at, 'status', '--porcelain')], ['one\r\ntwo\r\n', 'b\r\n', '']);
  });
});

describe('combining', { concurrency: true }, () => {
  test('a clash names the files and changes nothing', async () => {
    const at = await repo(k, 'clash', { 'a.txt': 'one\n', 'ünï.txt': 'x\n' }), p = local(at), w = await work(k, p, 'att_1', { 'a.txt': 'agent\n', 'ünï.txt': 'agent\n' });
    const s = await k.git.submit(p, w.path, w.base), base = await commit(k, at, { 'a.txt': 'person\n', 'ünï.txt': 'person\n' });
    assert.deepEqual(await k.git.combine(p, s.headSha, 'm'), { ok: false, conflict: ['a.txt', 'ünï.txt'], base });
    assert.equal(await tip(at), base);
  });

  test('a merge can be undone without losing what came later, but only once', async () => {
    const at = await repo(k, 'undo'), p = local(at), r = await ready(p, 'att_1', { 'a.txt': 'worse\n', 'b.txt': 'b\n' });
    await r.push(); await commit(k, at, { 'later.txt': 'later\n' });
    const back = await k.git.revertCommit(p, r.sha, 'Undo it');
    assert.ok(back.ok);
    assert.deepEqual(await k.git.push(p, back.sha, 'main', back.base), { ok: true });
    assert.deepEqual([read(at, 'a.txt'), existsSync(join(at, 'b.txt')), read(at, 'later.txt')], ['one\ntwo\nthree\n', false, 'later\n']);
    await assert.rejects(k.git.revertCommit(p, r.sha, 'Again'), /undone already/);
    await assert.rejects(k.git.revertCommit(p, r.head.replace(/./g, 'a'), 'Never'), /isn't in main/);
  });
});
