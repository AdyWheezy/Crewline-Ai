import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Project } from '@crewline/protocol';
import { mayHold } from '../src/git/cutOff.ts';
import { commit, existsSync, join, kit, local, put, read, repo, sh, tipOf } from './gitKit.ts';

const k = kit();
after(() => k.close());
const MANY = 150, old = (i: number): string => `old ${i}\n`.repeat(400), fresh = (i: number): string => `new ${i}\n`.repeat(900);
const few = { 'a.txt': 'one\n' };
const locks = (at: string): string[] => readdirSync(join(at, '.git'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.lock') || f.includes('crewline.')).filter((f) => !f.startsWith('objects'));
const note = (p: Project): string => join(k.data, 'git', p.id, 'merging.json');
const sleep = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });

interface Ready { at: string; p: Project; sha: string; base: string }
async function ready(name: string, before: Record<string, string>, change: Record<string, string>): Promise<Ready> {
  const at = await repo(k, name, before), p = local(at);
  await sh(k, at, 'switch', '-q', '-c', 'work');
  const head = await commit(k, at, change);
  await sh(k, at, 'switch', '-q', 'main');
  const c = await k.git.combine(p, head, 'Merge it');
  assert.ok(c.ok);
  return { at, p, sha: c.sha, base: c.base };
}
/** Merges in a process of its own, and ends that the hard way as soon as `now` says so. False when it was done before. */
function cutOff(r: Ready, now: () => boolean): Promise<boolean> {
  const child = spawn(process.execPath, [fileURLToPath(new URL('pushOnce.ts', import.meta.url)), JSON.stringify({ dataDir: k.data, project: r.p, sha: r.sha, base: r.base })], { stdio: 'ignore', windowsHide: true });
  return new Promise((done) => {
    let cut = false;
    const look = setInterval(() => { if (!cut && now()) { cut = true; child.kill('SIGKILL'); } }, 1);
    child.on('exit', () => { clearInterval(look); done(cut); });
  });
}
/** What the server does: it clears up when it starts, and tries a merge again while the folder is in use. */
async function merges(r: Ready): Promise<void> {
  await k.git.settle(r.p);
  for (let i = 0; ; i++) {
    const got = await k.git.push(r.p, r.sha, 'main', r.base);
    if (got.ok) break;
    assert.equal(got.reason, 'busy', got.detail);
    assert.ok(i < 40, `it stays in use: ${got.detail}`);
    await sleep(1000);
  }
  assert.equal(await tipOf(k, r.at, 'main'), r.sha);
  assert.equal(await sh(k, r.at, 'status', '--porcelain'), '', 'their folder followed along');
  assert.deepEqual([locks(r.at), existsSync(note(r.p))], [[], false]);
  await commit(k, r.at, { 'mine.txt': 'the person can go on\n' });
}

describe('ended in the middle of a merge', { concurrency: 7 }, () => {
  const before = Object.fromEntries(Array.from({ length: MANY }, (_, i) => [`d${i % 7}/f${i}.txt`, old(i)])), change = Object.fromEntries(Array.from({ length: MANY }, (_, i) => [i % 5 ? `d${i % 7}/f${i}.txt` : `new/f${i}.txt`, fresh(i)]));
  test('files that Git was told to leave alone are put right too, and stay marked', async () => {
    const r = await ready('marked', before, change), marks = async (): Promise<string[]> => (await sh(k, r.at, 'ls-files', '-v', 'd1/f1.txt', 'd2/f2.txt')).split('\n').map((l) => l[0]!);
    await sh(k, r.at, 'update-index', '--assume-unchanged', 'd1/f1.txt'); await sh(k, r.at, 'update-index', '--skip-worktree', 'd2/f2.txt');
    await cutOff(r, () => existsSync(join(r.at, 'new')) || statSync(join(r.at, 'd1/f1.txt'), { throwIfNoEntry: false })?.size !== Buffer.byteLength(old(1)));
    await k.git.settle(r.p);
    while (existsSync(note(r.p))) await sleep(200);
    const into = await tipOf(k, r.at, 'main') === r.sha ? fresh : old;
    assert.deepEqual([read(r.at, 'd1/f1.txt') === into(1), read(r.at, 'd2/f2.txt') === into(2), await marks()], [true, true, ['h', 'S']]);
    await merges(r);
    assert.deepEqual([read(r.at, 'd1/f1.txt') === fresh(1), read(r.at, 'd2/f2.txt') === fresh(2), await marks()], [true, true, ['h', 'S']]);
  });
  const moments: Record<string, (r: Ready) => () => boolean> = {
    'when it is written down': (r) => () => existsSync(note(r.p)),
    'when the branch is locked': (r) => () => existsSync(join(r.at, '.git/refs/heads/main.lock')),
    'when the files are locked': (r) => () => existsSync(join(r.at, '.git/index.lock')),
    'when the first files are written': (r) => () => existsSync(join(r.at, 'new')) || statSync(join(r.at, 'd1/f1.txt'), { throwIfNoEntry: false })?.size !== Buffer.byteLength(old(1)),
    'when the branch moves': (r) => () => readFileSync(join(r.at, '.git/refs/heads/main'), 'utf8').trim() === r.sha,
  };
  for (const [when, now] of Object.entries(moments)) test(`${when}: the merge goes through afterwards, with no help`, async () => {
    const r = await ready(when.replaceAll(' ', '-'), before, change);
    await cutOff(r, now(r));
    await merges(r);
  });

  test('in a folder with another branch open', async () => {
    const r = await ready('elsewhere', few, { 'a.txt': 'two\n' });
    await sh(k, r.at, 'switch', '-q', '-c', 'mine');
    await cutOff(r, () => existsSync(join(r.at, '.git/refs/heads/main.lock')));
    await merges(r);
  });

  test('and then not merged after all: the files are as they were, and what the person did since stays', async () => {
    const r = await ready('given-up', before, change), isNew = (f: string): boolean => existsSync(join(r.at, f)) && read(r.at, f).startsWith('new');
    const cut = await cutOff(r, () => existsSync(join(r.at, `new/f${MANY - 5}.txt`)));
    // Where git outlives the server, it finishes its files first.
    while (process.platform !== 'win32' && existsSync(join(r.at, '.git/crewline.index.lock'))) await sleep(50);
    const half = 'd1/f1.txt', edited = 'd2/f2.txt', free = 'mine.txt';
    if (cut && isNew(half)) writeFileSync(join(r.at, half), fresh(1).slice(0, 100));
    put(r.at, { [edited]: 'my own edit\n', [free]: 'mine\n' });
    for (let i = 0; i < 40 && existsSync(note(r.p)); i++) { await k.git.settle(r.p); await sleep(500); }
    assert.deepEqual([locks(r.at), existsSync(note(r.p))], [[], false]);
    if (await tipOf(k, r.at, 'main') === r.sha) return;
    assert.equal(read(r.at, half), old(1));
    assert.deepEqual((await sh(k, r.at, 'status', '--porcelain')).split('\n').map((l) => l.slice(3)).sort(), [edited, free]);
    assert.equal(read(r.at, edited), 'my own edit\n');
  });
});

describe('a lock that isn\'t ours', { concurrency: 4 }, () => {
  for (const [name, lock] of [['index', 'index.lock'], ['HEAD', 'HEAD.lock'], ['branch', 'refs/heads/main.lock']] as const) test(`${name}: it stays, and the person is told which file it is`, async () => {
    const r = await ready(`held-${name}`, few, { 'a.txt': 'two\n' }), file = join(r.at, '.git', lock);
    writeFileSync(file, '');
    // Long ago, and it still isn't ours to remove.
    utimesSync(file, 1e9, 1e9);
    const got = await k.git.push(r.p, r.sha, 'main', r.base);
    assert.ok(!got.ok); assert.equal(got.reason, 'busy');
    assert.ok(got.detail.includes(file), got.detail);
    await k.git.settle(r.p);
    assert.ok(existsSync(file));
    assert.equal(existsSync(note(r.p)), false);
    rmSync(file);
    assert.deepEqual(await k.git.push(r.p, r.sha, 'main', r.base), { ok: true });
  });

  test('made in the place of ours after a crash: only ours would have been removed', async () => {
    const r = await ready('swapped', few, { 'a.txt': 'two\n' }), file = join(r.at, '.git/refs/heads/main.lock');
    writeFileSync(file, `${r.sha}\n`);
    const s = statSync(file, { bigint: true }), index = join(r.at, '.git/index.lock');
    const left = { at: Date.now(), token: 'crewline x\n', path: r.at, top: r.at, gitDir: join(r.at, '.git'), commonDir: join(r.at, '.git'), ref: 'refs/heads/main', sha: r.sha, expected: r.base, files: false,
      holder: { pid: 2 ** 22 + 12345, locks: { [file]: `${s.dev} ${s.ino} ${s.birthtimeNs} ${s.mtimeNs}` } } };
    const again = (): void => { writeFileSync(note(r.p), JSON.stringify(left)); };
    // Another program's, made since.
    renameSync(file, `${file}x`); writeFileSync(file, ''); writeFileSync(index, '');
    again(); await k.git.settle(r.p);
    assert.deepEqual([existsSync(file), existsSync(index)], [true, true]);
    // And this is the very one that was written down.
    rmSync(file); renameSync(`${file}x`, file); writeFileSync(index, left.token);
    again(); await k.git.settle(r.p);
    assert.deepEqual([existsSync(file), existsSync(index)], [false, false]);
  });

  test('which running gits could hold it', () => {
    const at = 1_800_000_000_000, git = '"C:\\Program Files\\Git\\bin\\git.exe"';
    for (const l of [`${at - 5000} ${git} commit -m "git log"`, `${at - 5000} /usr/bin/git -C log commit`, `${at - 5000}`, 'Mon Jan  4 10:00:00 2027 git rebase main', 'what is this']) assert.ok(mayHold([l], at), l);
    for (const l of [`${at + 5000} ${git} commit`, `${at + 5000}`, 'Mon Jan  4 10:00:00 2038 git commit', `${at - 5000} ${git} log --oneline`, `${at - 5000} git -C "my folder" --no-pager diff`, `${at - 5000} ${git} fsmonitor--daemon run`]) assert.ok(!mayHold([l], at), l);
  });

  test('not certainly ours: it is left for a while, because a git that is still there may hold it', async () => {
    const r = await ready('unsure', few, { 'a.txt': 'two\n' }), file = join(r.at, '.git/HEAD.lock');
    // Git had this lock a moment ago too. Windows gives a file that is made again so soon the age of the one before it.
    closeSync(openSync(file, 'wx')); rmSync(file); await sleep(2500);
    writeFileSync(note(r.p), JSON.stringify({ at: Date.now(), token: 'crewline x\n', path: r.at, top: r.at, gitDir: join(r.at, '.git'), commonDir: join(r.at, '.git'), ref: 'refs/heads/main', sha: r.sha, expected: r.base, files: false, holder: null }));
    closeSync(openSync(file, 'wx'));
    await k.git.settle(r.p);
    assert.ok(existsSync(file) && existsSync(note(r.p)));
    // The time comes when it can only be a leftover.
    await merges(r);
  });
});
