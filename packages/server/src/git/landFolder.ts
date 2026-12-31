import { existsSync } from 'node:fs';
import { lstat, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Project } from '@crewline/protocol';
import type { Pushed } from '../ports.ts';
import { changes, type Change } from './diff.ts';
import { habits, locate, view, worktrees, type Folder, type Habits } from './folder.ts';
import type { Mirrors } from './mirror.ts';
import { branchRef, some, split0 } from './names.ts';
import type { GitOptions } from './run.ts';

const no = (reason: 'moved' | 'rejected' | 'dirty', detail: string): Pushed => ({ ok: false, reason, detail });

/**
 * Moves a branch in the person's own repository. If they have that branch open, their files move with it, but only when
 * nothing of theirs is in the way: otherwise nothing changes and they are told what to do.
 *
 * The order matters. The branch is locked first, then the files are updated, then the branch moves. Whatever moment
 * this is cut off, their work is intact and doing it again finishes the job.
 */
export async function landInFolder(m: Mirrors, project: Project, folder: Folder, sha: string, branch: string, expected: string): Promise<Pushed> {
  const ref = branchRef(branch), theirs: GitOptions = { gitDir: folder.commonDir };
  const tip = async (): Promise<string> => (await m.git.raw(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], theirs)).out.trim();
  const at = await tip();
  if (!at) return no('rejected', `There is no branch called ${branch} in ${folder.path}.`);
  if (at === sha || (at !== expected && (await m.git.yes(['merge-base', '--is-ancestor', sha, at], theirs)))) return { ok: true };
  const moved = no('moved', `${branch} has new commits since this was tested. It needs to be combined and checked again.`);
  if (at !== expected) return moved;

  let open: Folder | null = null;
  for (const w of await worktrees(m.git, folder)) {
    if (w.gone || !existsSync(w.path)) continue;
    const there = folder.top === resolve(w.path) ? folder : await locate(m.git, w.path).catch(() => null);
    if (!there?.top) continue;
    const busy = await busyWith(there, ref, w.branch === ref);
    if (busy) return no('dirty', `You're in the middle of a ${busy} on ${branch} in ${there.top}. Finish it or cancel it, then try again.`);
    if (w.branch === ref) open = there;
  }

  await m.give(project, sha, [expected], join(folder.commonDir, 'objects'));
  if (!open) {
    const lock = await lockBranch(m, folder.commonDir, ref, sha, expected);
    if (!lock) return (await tip()) === expected ? no('dirty', `Git is busy in ${folder.path}. Try again in a moment.`) : moved;
    return (await lock.commit()) ? { ok: true } : moved;
  }

  const [files, h] = await Promise.all([changes(m, project, expected, sha), habits(m.git, open)]), at2 = view(m.paths(project.id).bare, open, h);
  const lock = await lockBranch(m, open.gitDir, ref, sha, expected);
  if (!lock) return (await tip()) === expected ? no('dirty', `Git is busy in ${open.top}. Try again in a moment.`) : moved;
  try {
    const why = await inTheWay(m, open, h, at2, files, sha, expected);
    if (why) { await lock.abort(); return no('dirty', why); }
    const r = await m.git.raw(['read-tree', '-m', '-u', expected, sha], at2);
    if (r.code !== 0) {
      await undo(m, open, at2, files);
      await lock.abort();
      m.log('warn', 'Could not update the files in the project folder', { folder: open.top, detail: r.err.slice(-500) });
      return no('dirty', `Some files in ${open.top} couldn't be updated, so nothing was changed. Another program may have them open. Close it, then try again.`);
    }
    if (await lock.commit()) return { ok: true };
    // Can't happen while we hold the lock. If it does, the files go back to match the branch.
    await m.git.raw(['read-tree', '-m', '-u', sha, expected], at2);
    return moved;
  } catch (err) { await lock.abort(); throw err; }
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

/** Why the open folder can't follow the branch right now, as a sentence for the person. Null when it can. */
async function inTheWay(m: Mirrors, folder: Folder, h: Habits, at: GitOptions, files: Change[], sha: string, expected: string): Promise<string | null> {
  const top = folder.top!, then = 'then try again.';
  if (h.sparse || h.splitIndex) return `${top} uses a sparse checkout or a split index, which Crewline doesn't change. Switch to another branch there, ${then}`;
  if (!existsSync(at.index!)) return `${top} has no Git index. Run "git status" there, ${then}`;
  const touched = files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path]));
  const filtered = h.filters.size ? await withFilter(m, at, touched, sha, h.filters) : [];
  if (filtered.length) return `${some(filtered)} ${filtered.length > 1 ? 'need' : 'needs'} a Git filter such as LFS, which Crewline doesn't run. Switch to another branch in ${top}, ${then}`;
  await m.git.raw(['update-index', '-q', '--refresh', '--ignore-submodules'], at);
  const names = async (args: string[]): Promise<Set<string>> => new Set(split0(await m.git.run([...args, '--name-only', '-z', '--no-renames', '--ignore-submodules=all'], at)));
  const [edited, staged, notNew] = await Promise.all([names(['diff-files']), names(['diff-index', '--cached', expected]), names(['diff-index', '--cached', sha])]);
  // A file whose staged version is already the new one was put there by an earlier try that was cut off.
  const mine = touched.filter((p) => edited.has(p) || (staged.has(p) && notNew.has(p)));
  if (mine.length) return `You have changes in ${some(mine)} that this merge also changes. Commit or stash them in ${top}, ${then}`;
  const inOld = new Set(files.filter((f) => f.change !== 'added').map((f) => f.oldPath ?? f.path)), blocked: string[] = [];
  for (const f of files) if ((f.change === 'added' || f.change === 'renamed') && notNew.has(f.path)) { const by = await occupied(m, at, top, f.path, inOld); if (by) blocked.push(by); }
  if (blocked.length) return `${some([...new Set(blocked)])} in ${top} ${new Set(blocked).size > 1 ? 'aren\'t' : 'isn\'t'} in Git, and this merge would replace ${new Set(blocked).size > 1 ? 'them' : 'it'}. Move or commit ${new Set(blocked).size > 1 ? 'them' : 'it'}, ${then}`;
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

/** Puts back files that a failed update had already written. They were all unchanged from git's copy a moment ago, so nothing is lost. */
async function undo(m: Mirrors, folder: Folder, at: GitOptions, files: Change[]): Promise<void> {
  const edited = new Set(split0((await m.git.raw(['diff-files', '--name-only', '-z', '--no-renames', '--ignore-submodules=all'], at)).out));
  const back = files.flatMap((f) => (f.change === 'added' ? [] : [f.oldPath ?? f.path])).filter((p) => edited.has(p));
  if (back.length) await m.git.raw(['checkout-index', '-f', '-u', '-z', '--stdin'], { ...at, input: `${back.join('\0')}\0` });
  const fresh = new Set(split0((await m.git.raw(['ls-files', '--others', '-z'], at)).out));
  for (const f of files) if ((f.change === 'added' || f.change === 'renamed') && fresh.has(f.path)) await rm(join(folder.top!, f.path), { force: true }).catch(() => {});
}

interface Lock { commit(): Promise<boolean>; abort(): Promise<boolean> }
/** Holds git's own lock on the branch, so nothing else can move it. Null when it isn't at `expected` any more, or somebody else holds the lock. */
async function lockBranch(m: Mirrors, gitDir: string, ref: string, sha: string, expected: string): Promise<Lock | null> {
  // Hooks set up in config run whatever core.hooksPath says, so each one is turned off by name as well.
  const hooks = split0((await m.git.raw(['config', '--null', '--name-only', '--get-regexp', '^hook\\..*\\.(command|event)$'], { gitDir })).out);
  const off = [...new Set(hooks.map((k) => k.replace(/\.[^.]+$/, '')))].map((k): [string, string] => [`${k}.enabled`, 'false']);
  const child = m.git.start(['update-ref', '-m', 'crewline: merged', '--stdin'], { gitDir, config: off });
  let out = '';
  const ended = new Promise<number>((done) => { child.on('close', (code) => done(code ?? -1)); child.on('error', () => done(-1)); });
  child.stdin!.on('error', () => {});
  child.stderr!.resume();
  const heard = new Promise<boolean>((done) => { child.stdout!.on('data', (c: Buffer) => { out += c.toString(); if (out.includes('prepare: ok')) done(true); }); void ended.then(() => done(false)); });
  child.stdin!.write(`start\nupdate ${ref} ${sha} ${expected}\nprepare\n`);
  if (!(await heard)) return null;
  const finish = async (word: 'commit' | 'abort'): Promise<boolean> => { if (child.exitCode === null && child.stdin!.writable) child.stdin!.end(`${word}\n`); return (await ended) === 0; };
  return { commit: () => finish('commit'), abort: () => finish('abort') };
}
