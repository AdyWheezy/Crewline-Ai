import { existsSync } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Project } from '@crewline/protocol';
import type { Pushed } from '../ports.ts';
import { copyIndex, forget, holds, inUse, newNote, release, settle, takeIndex, write } from './cutOff.ts';
import { changes, type Change } from './diff.ts';
import { habits, locate, unmark, view, worktrees, type Folder, type Habits } from './folder.ts';
import type { Mirrors } from './mirror.ts';
import { branchRef, some, split0 } from './names.ts';
import type { GitOptions } from './run.ts';

type No = Extract<Pushed, { ok: false }>;
const no = (reason: No['reason'], detail: string): No => ({ ok: false, reason, detail });
/** Names the lock, because after a crash of some other program only the person can know that nobody needs it any more. */
const busy = (place: string, lock: string | null): No => no('busy', lock ? `Another program is using Git in ${place}, or stopped halfway: the file ${lock} is there. Wait until it is done. If nothing is using Git there, delete that file, then try again.`
  : `Another program was using Git in ${place}. Try again in a moment.`);

/**
 * Moves a branch in the person's own repository. If they have that branch open, their files move with it, but only when
 * nothing of theirs is in the way: otherwise nothing changes and they are told what to do.
 *
 * The order matters. What is about to be locked is written down first, then the branch is locked, then the files are
 * updated, then the branch moves. Whatever moment this is cut off, their work is intact, and `settle` puts the rest right.
 */
export async function landInFolder(m: Mirrors, project: Project, folder: Folder, sha: string, branch: string, expected: string): Promise<Pushed> {
  const ref = branchRef(branch), theirs: GitOptions = { gitDir: folder.commonDir };
  const tip = async (): Promise<string> => (await m.git.raw(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], theirs)).out.trim();
  const settled = await settle(m, project), at = await tip();
  if (!at) return no('rejected', `There is no branch called ${branch} in ${folder.path}.`);
  if (at === sha || (at !== expected && (await m.git.yes(['merge-base', '--is-ancestor', sha, at], theirs)))) return { ok: true };
  const moved = no('moved', `${branch} has new commits since this was tested. It needs to be combined and checked again.`);
  if (at !== expected) return moved;
  if (!settled) return no('busy', `An earlier merge into ${folder.path} was cut off, and Crewline is still clearing up after it. This takes a few seconds.`);

  let open: Folder | null = null;
  for (const w of await worktrees(m.git, folder)) {
    if (w.gone || !existsSync(w.path)) continue;
    const there = folder.top === resolve(w.path) ? folder : await locate(m.git, w.path).catch(() => null);
    if (!there?.top) continue;
    const middle = await busyWith(there, ref, w.branch === ref);
    if (middle) return no('busy', `You're in the middle of a ${middle} on ${branch} in ${there.top}. Finish it or cancel it, then try again.`);
    if (w.branch === ref) open = there;
  }

  await m.give(project, sha, [expected], join(folder.commonDir, 'objects'));
  const [files, h] = open ? await Promise.all([changes(m, project, expected, sha), habits(m.git, open)]) : [[], null];
  const place = open?.top ?? folder.path, note = newNote(open ?? folder, ref, sha, expected, open?.top ?? null), taken = await inUse(note);
  if (taken) return busy(place, taken);
  await write(m, project, note);
  const lock = await lockBranch(m, note.gitDir, ref, sha, expected);
  if (!lock) { await forget(m, project); return (await tip()) === expected ? busy(place, await inUse(note)) : moved; }
  try {
    await holds(note, lock.pid);
    await write(m, project, note);
    if (open) {
      if (!(await takeIndex(note))) return busy(place, await inUse(note));
      const index = await copyIndex(note), view2 = view(m.paths(project.id).bare, open, h!, index.file);
      const own = await unmark(m.git, view2, existsSync(index.file) ? files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path])) : []), why = await inTheWay(m, open, h!, view2, files, own.marked, sha, expected);
      if (why) return why;
      note.files = true;
      await write(m, project, note);
      const r = await m.git.raw(['read-tree', '-m', '-u', expected, sha], view2), failed = r.code !== 0 ? r.err : await own.again().then(index.putBack).then(() => null, String);
      if (failed !== null) {
        m.log('warn', 'Could not update the files in the project folder', { folder: place, detail: failed.slice(-500) });
        return no('busy', `Some files in ${place} couldn't be updated, so nothing was changed. Another program may have them open. Close it, then try again.`);
      }
    }
    return (await lock.commit()) || (await tip()) === sha ? { ok: true } : moved;
  } finally {
    await lock.abort();
    // The same as after a crash: what is ours goes, and if the branch didn't move, neither did the files.
    await release(m, project, note);
  }
}

/** A rebase or merge under way owns the branch, even when git shows no branch checked out. */
async function busyWith(folder: Folder, ref: string, onBranch: boolean): Promise<string | null> {
  const has = (name: string): boolean => existsSync(join(folder.gitDir, name));
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    const name = await readFile(join(folder.gitDir, dir, 'head-name'), 'utf8').catch(() => null);
    if (name?.trim() === ref || (onBranch && has(dir))) return 'rebase';
  }
  if (!onBranch) return null;
  return has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : null;
}

/** Why the open folder can't follow the branch right now, in words for the person. Null when it can. */
async function inTheWay(m: Mirrors, folder: Folder, h: Habits, at: GitOptions, files: Change[], marked: Map<string, string>, sha: string, expected: string): Promise<No | null> {
  const top = folder.top!, then = 'then try again.';
  if (h.sparse || h.splitIndex) return no('rejected', `${top} uses a sparse checkout or a split index, which Crewline doesn't change. Switch to another branch there, ${then}`);
  if (!existsSync(at.index!)) return no('rejected', `${top} has no Git index. Run "git reset" there, ${then}`);
  const touched = files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path]));
  const filtered = h.filters.size ? await withFilter(m, at, touched, sha, h.filters) : [];
  if (filtered.length) return no('rejected', `${some(filtered)} ${filtered.length > 1 ? 'need' : 'needs'} a Git filter such as LFS, which Crewline doesn't run. Switch to another branch in ${top}, ${then}`);
  await m.git.raw(['update-index', '-q', '--refresh', '--ignore-submodules'], at);
  const names = async (args: string[]): Promise<Set<string>> => new Set(split0(await m.git.run([...args, '--name-only', '-z', '--no-renames', '--ignore-submodules=all'], at)));
  const [edited, staged, notNew] = await Promise.all([names(['diff-files']), names(['diff-index', '--cached', expected]), names(['diff-index', '--cached', sha])]);
  // A file whose staged version is already the new one was put there by an earlier try that was cut off.
  const mine = touched.filter((p) => edited.has(p) || (staged.has(p) && notNew.has(p)));
  const hidden = mine.find((p) => marked.has(p));
  const shut = (await Promise.all(mine.map((p) => open(join(top, p), 'r').then((f) => f.close()).then(() => [], (e: NodeJS.ErrnoException) => (['EBUSY', 'EPERM', 'EACCES'].includes(e.code ?? '') ? [p] : []))))).flat();
  if (shut.length) return no('busy', `${some(shut)} in ${top} can't be read. Another program may have ${shut.length > 1 ? 'them' : 'it'} open. Close it, ${then}`);
  if (mine.length) return no('dirty', `You have changes in ${some(mine)} that this merge also changes. ${hidden ? `Git was told to ignore changes in ${hidden}, so "git status" doesn't show them. Run "${marked.get(hidden)} -- ${hidden}", then commit or stash them` : 'Commit or stash them'} in ${top}, ${then}`);
  const inOld = new Set(files.filter((f) => f.change !== 'added').map((f) => f.oldPath ?? f.path)), blocked: string[] = [];
  for (const f of files) if ((f.change === 'added' || f.change === 'renamed') && notNew.has(f.path)) { const by = await occupied(m, at, top, f.path, inOld); if (by) blocked.push(by); }
  if (blocked.length) return no('dirty', `${some([...new Set(blocked)])} in ${top} ${new Set(blocked).size > 1 ? 'aren\'t' : 'isn\'t'} in Git, and this merge would replace ${new Set(blocked).size > 1 ? 'them' : 'it'}. Move or commit ${new Set(blocked).size > 1 ? 'them' : 'it'}, ${then}`);
  return null;
}

/** Git would quietly replace a file it ignores, such as a local .env. Anything in the way that git doesn't hold counts as theirs. */
async function occupied(m: Mirrors, at: GitOptions, top: string, path: string, inOld: Set<string>): Promise<string | null> {
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/'), info = await lstat(join(top, parent)).catch(() => null);
    if (!info) return null;
    if (!info.isDirectory()) return inOld.has(parent) ? null : parent;
  }
  const info = await lstat(join(top, path)).catch(() => null);
  if (!info) return null;
  if (!info.isDirectory()) {
    if (at.config?.some(([k, v]) => k === 'core.ignorecase' && v === 'true')) for (const old of inOld) if (old !== path && old.toLowerCase() === path.toLowerCase()) return null;
    return inOld.has(path) ? null : path;
  }
  return split0(await m.git.run(['ls-files', '--others', '-z', '--', `:(top,literal)${path}`], at))[0] ?? null;
}

async function withFilter(m: Mirrors, at: GitOptions, paths: string[], sha: string, filters: Set<string>): Promise<string[]> {
  const out = new Set<string>();
  for (const source of [[], [`--source=${sha}`]]) {
    const parts = (await m.git.run(['check-attr', ...source, '-z', '--stdin', 'filter'], { ...at, input: `${paths.join('\0')}\0` })).split('\0');
    for (let i = 0; i + 2 < parts.length; i += 3) if (filters.has(parts[i + 2]!)) out.add(parts[i]!);
  }
  return [...out];
}

interface Lock { pid: number; commit(): Promise<boolean>; abort(): Promise<boolean> }
/** Holds git's own lock on the branch, so nothing else can move it. Null when it isn't at `expected` any more, or somebody else holds the lock. Fails when git was ended meanwhile. */
async function lockBranch(m: Mirrors, gitDir: string, ref: string, sha: string, expected: string): Promise<Lock | null> {
  // Hooks set up in config run whatever core.hooksPath says, so each one is turned off by name as well.
  const hooks = split0((await m.git.raw(['config', '--null', '--name-only', '--get-regexp', '^hook\\..*\\.(command|event)$'], { gitDir })).out);
  const off = [...new Set(hooks.map((k) => k.replace(/\.[^.]+$/, '')))].map((k): [string, string] => [`${k}.enabled`, 'false']);
  const child = m.git.start(['update-ref', '-m', 'crewline: merged', '--stdin'], { gitDir, config: off });
  let out = '';
  const ended = new Promise<number | null>((done) => { child.on('close', done); child.on('error', () => done(-1)); });
  child.stdin!.on('error', () => {});
  child.stderr!.resume();
  const heard = new Promise<boolean>((done) => { child.stdout!.on('data', (c: Buffer) => { out += c.toString(); if (out.includes('prepare: ok')) done(true); }); void ended.then(() => done(false)); });
  child.stdin!.write(`start\nupdate ${ref} ${sha} ${expected}\nprepare\n`);
  if (!(await heard)) { if ((await ended) === null) throw new Error('Git was ended while it locked the branch.'); return null; }
  const finish = async (word: 'commit' | 'abort'): Promise<boolean> => { if (child.exitCode === null && child.stdin!.writable) child.stdin!.end(`${word}\n`); return (await ended) === 0; };
  return { pid: child.pid!, commit: () => finish('commit'), abort: () => finish('abort') };
}
