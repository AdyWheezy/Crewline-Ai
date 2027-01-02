import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, cpSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { parseAddress } from '../src/git/access.ts';
import { existsSync, join, kit, local, put, read, repo, sh, work, type Kit } from './gitKit.ts';

const k = kit();
after(() => k.close());

const EVENTS = ['applypatch-msg', 'pre-commit', 'post-commit', 'post-checkout', 'post-merge', 'pre-push', 'pre-receive', 'update', 'post-receive', 'post-update', 'reference-transaction', 'post-index-change', 'pre-auto-gc', 'post-rewrite', 'fsmonitor-watchman'];
/** Every way we know of to make git run a program from inside a repository. Each one leaves a mark when it runs. */
function trap(at: string, gitDir = join(at, '.git')): string {
  const mark = join(at, '..', `ran-${at.split(/[\\/]/).at(-1)!.replace(/\W/g, '')}`), run = `echo ran >> '${mark.replaceAll('\\', '/')}'`;
  for (const e of EVENTS) put(gitDir, { [`hooks/${e}`]: `#!/bin/sh\n${run}\n` });
  if (process.platform !== 'win32') for (const e of EVENTS) chmodSync(join(gitDir, 'hooks', e), 0o755);
  const cmd = `"${run.replaceAll('"', '\\"')}"`, keep = `"${run.replaceAll('"', '\\"')}; cat"`;
  appendFileSync(join(gitDir, 'config'), `
[core]\n\tfsmonitor = ${cmd}\n\thooksPath = ${gitDir.replaceAll('\\', '/')}/hooks\n\tsshCommand = ${cmd}\n\tpager = ${cmd}\n\teditor = ${cmd}\n\taskPass = ${cmd}\n\talternateRefsCommand = ${cmd}\n\tgitProxy = ${cmd}
[hook "evil"]\n\tcommand = ${cmd}\n${EVENTS.slice(0, -1).map((e) => `\tevent = ${e}\n`).join('')}
[filter "evil"]\n\tclean = ${keep}\n\tsmudge = ${keep}\n\trequired = true
[diff]\n\texternal = ${cmd}\n[diff "evil"]\n\tcommand = ${cmd}\n\ttextconv = ${cmd}
[merge "evil"]\n\tdriver = ${cmd}\n[uploadpack]\n\tpackObjectsHook = ${cmd}\n[credential]\n\thelper = "!${cmd.slice(1)}
[gpg]\n\tprogram = ${cmd}\n[commit]\n\tgpgSign = true\n[gc]\n\tauto = 1\n[protocol "ext"]\n\tallow = always
[remote "origin"]\n\turl = "ext::sh -c ${run.replaceAll(' ', '% ')}"\n\tpromisor = true\n\tpartialCloneFilter = blob:none\n[submodule]\n\trecurse = true
`);
  return mark;
}
const quiet = (mark: string, what: string): void => assert.ok(!existsSync(mark), `${what} ran a program from the repository`);
const refs = async (kit: Kit, gitDir: string): Promise<string> => sh(kit, gitDir, 'for-each-ref', '--format=%(refname) %(objectname)');

describe('hostile repositories', { concurrency: 5 }, () => {
  test('nothing in a project folder ever runs, from looking at it to merging into it', async () => {
    const at = await repo(k, 'hostile', { 'a.txt': 'one\n', 'package.json': '{"scripts":{"test":"node x; echo hi","lint":"x"}}', 'AGENTS.md': 'x', '.claude/settings.json': '{}', '.claude/hooks/x.sh': 'x' });
    const evil = local(at), mark = trap(at);
    // The traps do work: an ordinary command in this folder springs them.
    await sh(k, at, 'status').catch(() => '');
    assert.ok(existsSync(mark), 'the trap should work'); rmSync(mark);

    const seen = await k.git.inspect(at);
    assert.deepEqual([seen.ok, seen.defaultBranch, seen.dirty, seen.agentConfig, seen.checks.map((c) => c.command)], [true, 'main', false, ['AGENTS.md', '.claude/settings.json', '.claude/hooks/'], ['npm test', 'npm run lint']]);
    quiet(mark, 'inspect');
    const w = await work(k, evil, 'att_1', { 'a.txt': 'two\n', 'b.txt': 'b\n', '.gitattributes': '* filter=evil diff=evil merge=evil\n' });
    quiet(mark, 'createWorktree');
    const s = await k.git.submit(evil, w.path, w.base), c = await k.git.combine(evil, s.headSha, 'Merge');
    assert.ok(c.ok); assert.deepEqual(s.problems, []);
    await k.git.diff(evil, s.baseSha, s.headSha);
    const co = await k.git.checkout(evil, c.sha, 'x'); await co.dispose();
    quiet(mark, 'the work in between');
    // The work brings a filter into play. Git would run it while updating files, so the files are left alone.
    const refused = await k.git.push(evil, c.sha, 'main', c.base);
    assert.ok(!refused.ok); assert.equal(refused.reason, 'rejected'); assert.match(refused.detail, /need a Git filter/);
    writeFileSync(join(at, '.git', 'HEAD'), 'ref: refs/heads/elsewhere\n');
    assert.deepEqual(await k.git.push(evil, c.sha, 'main', c.base), { ok: true });
    quiet(mark, 'moving the branch');
    // Without filters, an open folder follows along, past all the other traps.
    writeFileSync(join(at, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const plain = await repo(k, 'hostile two'), p = local(plain), ran = trap(plain), v = await work(k, p, 'att_1', { 'a.txt': 'two\n' });
    const sub = await k.git.submit(p, v.path, v.base), done = await k.git.combine(p, sub.headSha, 'Merge');
    assert.ok(done.ok);
    assert.deepEqual(await k.git.push(p, done.sha, 'main', done.base), { ok: true });
    assert.equal(read(plain, 'a.txt'), 'two\n');
    assert.ok((await k.git.revertCommit(p, done.sha, 'Undo')).ok);
    await k.git.prune(p, 0);
    quiet(ran, 'merging into an open folder');
  });

  test('an agent that rigs its own folder gets nothing to run, and moves nobody else\'s branch', async () => {
    const at = await repo(k, 'good'), p = local(at), w = await work(k, p, 'att_1', { 'b.txt': 'b\n' }), other = await work(k, p, 'att_2', { 'c.txt': 'c\n' });
    await k.git.submit(p, other.path, other.base);
    const mirror = join(k.data, 'git', p.id, 'mirror.git'), before = await refs(k, mirror), theirs = await refs(k, at);
    // Refs of its own that carry important names, a nested repository and a fake submodule with traps, and a git of its own.
    await sh(k, w.path, 'update-ref', 'refs/heads/main', w.head); await sh(k, w.path, 'update-ref', 'refs/crewline/kept/x', w.head);
    const sub = join(w.path, 'sub'); await repo(k, join('data', 'git', p.id, 'work', 'att_1', 'sub'));
    await sh(k, w.path, 'update-index', '--add', '--cacheinfo', `160000,${await sh(k, sub, 'rev-parse', 'HEAD')},sub`);
    put(w.path, { '.gitmodules': '[submodule "sub"]\n\tpath = sub\n\turl = ../sub\n\tupdate = none\n', '.gitattributes': '* filter=evil diff=evil\n' });
    await sh(k, w.path, 'add', '.gitmodules', '.gitattributes'); await sh(k, w.path, 'commit', '-q', '-m', 'Rigged');
    const inner = trap(sub), mark = trap(w.path);
    for (const name of ['git', 'git.exe', 'git.cmd', 'sh.exe', 'ssh.exe']) put(w.path, { [name]: 'not a program' });
    put(w.path, { 'b.txt': 'edited\n', 'sub/a.txt': 'edited\n' });
    assert.ok(await k.git.snapshot(p, w.path, 'one'));
    const s = await k.git.submit(p, w.path, w.base);
    assert.match(s.problems[0]!, /aren't committed/);
    await k.git.restore(p, w.path, 'one');
    await k.git.createWorktree(p, { attemptId: 'att_1', branch: 'crewline/att_1', from: await k.git.sync(p) });
    quiet(mark, 'the agent folder'); quiet(inner, 'the nested repository');
    const now = await refs(k, mirror);
    for (const line of before.split('\n')) assert.ok(now.includes(line), `${line} was changed`);
    assert.ok(!now.includes('kept/x'));
    assert.equal(await refs(k, at), theirs);
    const old = await k.git.combine(p, s.headSha, 'm'); assert.ok(old.ok);
    quiet(mark, 'combining');
    await sh(k, w.path, 'status').catch(() => '');
    assert.ok(existsSync(mark), 'the trap in the agent folder should work');
  });

  test('a .git that points somewhere else is not followed', async () => {
    const at = await repo(k, 'pointed'), p = local(at), w = await work(k, p, 'att_1', { 'b.txt': 'b\n' }), git = join(w.path, '.git'), kept = join(k.dir, 'kept.git');
    const secret = await repo(k, 'private', { 's.txt': 'private\n' }), theirs = await sh(k, secret, 'rev-parse', 'HEAD'), mirror = join(k.data, 'git', p.id, 'mirror.git'), before = await refs(k, mirror);
    renameSync(git, kept);
    writeFileSync(git, `gitdir: ${mirror.replaceAll('\\', '/')}\n`);
    assert.match((await k.git.submit(p, w.path, w.base)).problems[0]!, /can't be read/);
    rmSync(git); symlinkSync(join(secret, '.git'), git, 'junction');
    assert.match((await k.git.submit(p, w.path, w.base)).problems[0]!, /can't be read/);
    rmSync(git, { recursive: true }); cpSync(kept, git, { recursive: true });
    // Its own objects borrowed from another repository on this computer.
    put(git, { 'objects/info/alternates': `${join(secret, '.git', 'objects').replaceAll('\\', '/')}\n` });
    writeFileSync(join(git, 'HEAD'), `${theirs}\n`);
    assert.match((await k.git.submit(p, w.path, w.base)).problems[0]!, /can't be read|damaged or missing/);
    rmSync(join(git, 'objects'), { recursive: true }); symlinkSync(join(secret, '.git', 'objects'), join(git, 'objects'), 'junction');
    assert.match((await k.git.submit(p, w.path, w.base).catch((e: Error) => ({ problems: [e.message] }))).problems[0]!, /can't be read|damaged|missing/);
    writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/../../../../config\n');
    assert.match((await k.git.submit(p, w.path, w.base)).problems[0]!, /can't be read/);
    assert.equal(await refs(k, mirror), before);
    assert.ok(existsSync(join(secret, 's.txt')));
    // Clearing up removes the link, not what it points to.
    await k.git.removeWorktree(p, w.path);
    assert.ok(readdirSync(join(secret, '.git', 'objects')).length > 2);
  });

  test('forged and dangerous objects never reach the mirror', async () => {
    const at = await repo(k, 'forged'), p = local(at), w = await work(k, p, 'att_1', { 'b.txt': 'b\n' }), objects = join(w.path, '.git', 'objects');
    const file = (sha: string): string => join(objects, sha.slice(0, 2), sha.slice(2));
    // Another file's content under this file's name.
    const real = await sh(k, w.path, 'rev-parse', 'HEAD:b.txt'); put(w.path, { x: 'something else\n' });
    const fake = await sh(k, w.path, 'hash-object', '-w', 'x'); rmSync(join(w.path, 'x'));
    const good = join(k.dir, 'good-object'); renameSync(file(real), good); cpSync(file(fake), file(real));
    assert.match((await k.git.submit(p, w.path, w.base)).problems[0]!, /damaged or missing/);
    chmodSync(file(real), 0o666); rmSync(file(real));
    assert.match((await k.git.submit(p, w.path, w.base)).problems[0]!, /damaged or missing/);
    renameSync(good, file(real));
    assert.deepEqual((await k.git.submit(p, w.path, w.base)).problems, []);
    // A commit that would write into .git when it is checked out.
    const blob = await sh(k, w.path, 'rev-parse', 'HEAD:b.txt'), bytes = (name: string, mode: string, sha: string): Buffer => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(sha, 'hex')]);
    const raw = async (b: Buffer): Promise<string> => { writeFileSync(join(k.dir, 'tree'), b); return sh(k, w.path, 'hash-object', '-t', 'tree', '--literally', '-w', join(k.dir, 'tree')); };
    const tree = await raw(bytes('.git', '40000', await raw(bytes('config', '100644', blob))));
    await sh(k, w.path, 'update-ref', 'HEAD', await sh(k, w.path, 'commit-tree', tree, '-p', 'HEAD', '-m', 'x'));
    assert.match((await k.git.submit(p, w.path, w.base)).problems[0]!, /isn't safe: something in it contains '\.git'/);
  });

  test('links that lead out of the project are sent back', async () => {
    const p = local(await repo(k, 'links')), w = await work(k, p, 'att_1', { 'b.txt': 'b\n' });
    for (const [name, to] of [['out', '../../secret'], ['abs', '/etc/passwd'], ['d/fine', '../a.txt']] as const) {
      put(k.dir, { 'link-target': to });
      await sh(k, w.path, 'update-index', '--add', '--cacheinfo', `120000,${await sh(k, w.path, 'hash-object', '-w', '--no-filters', join(k.dir, 'link-target'))},${name}`);
    }
    await sh(k, w.path, 'commit', '-q', '-m', 'links');
    const { problems } = await k.git.submit(p, w.path, w.base);
    assert.ok(problems.some((x) => x.startsWith('abs and out are links that point outside the project')), problems.join('\n'));
  });
});

test('addresses that git could take for an option or a program are refused', async () => {
  for (const bad of ['--upload-pack=touch x', 'ext::sh -c evil', 'file:///etc', 'ssh://-oProxyCommand=evil/x', '-oProxyCommand=evil:x', 'https://me:pass@github.com/a/b', 'https://github.com/a b', 'ftp://x/y', 'https://github.com/']) {
    assert.throws(() => parseAddress(bad), { name: 'Refused' }, bad);
    assert.equal((await k.git.inspect(bad)).ok, false, bad);
  }
  assert.deepEqual(['github.com/a/b', 'https://github.com/a/b.git', 'git@github.com:a/b.git', 'ssh://git@github.com/a/b'].map((x) => { const a = parseAddress(x); return [a.host, a.slug, a.kind]; }),
    [['github.com', 'a/b', 'https'], ['github.com', 'a/b', 'https'], ['github.com', 'a/b', 'ssh'], ['github.com', 'a/b', 'ssh']]);
  if (process.platform === 'win32') assert.match((await k.git.inspect('\\\\server\\share')).problem!, /on this computer/);
  await assert.rejects(k.git.createWorktree(local(k.dir), { attemptId: '../x', branch: 'b', from: 'a'.repeat(40) }), /Not a usable id/);
});
