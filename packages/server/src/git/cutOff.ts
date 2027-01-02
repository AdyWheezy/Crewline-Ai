import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, link, lstat, open, readFile, readlink, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Project } from '@crewline/protocol';
import { alive, processes, system32 } from '../launch/table.ts';
import { habits, locate, unmark, view, type Folder } from './folder.ts';
import { move, type Mirrors } from './mirror.ts';
import { split0 } from './names.ts';
import type { GitOptions } from './run.ts';

/**
 * A merge into the person's own folder holds git's locks for a moment. When Crewline is ended right then, on Windows git is
 * ended with it, and the locks stay: nobody can commit or merge there any more. So what is about to be taken is written
 * down first, outside their folder, and whoever finds the note puts things right: at the next start, and before the next merge.
 *
 * A lock is removed only when it is certainly ours. Anybody else's, and any we can't tell, is left alone.
 */
export interface Note {
  /** Nobody held a lock at this moment. */
  at: number;
  /** Written in the lock we make ourselves, so it can't be taken for another. */
  token: string;
  path: string; top: string | null; gitDir: string; commonDir: string;
  ref: string; sha: string; expected: string;
  /** The git that holds the branch, and exactly which files its locks are. Null until it has them. */
  holder: { pid: number; locks: Record<string, string> } | null;
  /** From here on their files may be half old and half new. */
  files: boolean;
}

const noteFile = (m: Mirrors, project: Pick<Project, 'id'>): string => join(m.paths(project.id).base, 'merging.json');
const indexLock = (n: Pick<Note, 'gitDir'>): string => join(n.gitDir, 'index.lock');
/** Ours to write, next to the real index so that it can be put in place in one step. Used only while the branch is locked. */
const scratch = (n: Pick<Note, 'gitDir'>) => ({ index: join(n.gitDir, 'crewline.index'), writing: join(n.gitDir, 'crewline.index.lock'), lock: join(n.gitDir, 'crewline.lock') });
const wait = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
const WAITS = [100, 200, 400, 800, 1600];
/** Programs that take a lock without git let go of it again long before this. */
const SURELY_OLD = 10_000, STILL_WRITING = 60_000, LOOK_AGAIN = 5000;

export const newNote = (folder: Folder, ref: string, sha: string, expected: string, top: string | null): Note =>
  ({ at: Date.now(), token: `crewline ${randomUUID()}\n`, path: folder.path, top, gitDir: top ? folder.gitDir : folder.commonDir, commonDir: folder.commonDir, ref, sha, expected, holder: null, files: false });

/** On the disk before anything is locked, also when the power goes. */
export async function write(m: Mirrors, project: Pick<Project, 'id'>, n: Note): Promise<void> {
  const file = noteFile(m, project), f = await open(`${file}.new`, 'w', 0o600);
  try { await f.writeFile(JSON.stringify(n)); await f.sync(); } finally { await f.close(); }
  await move(`${file}.new`, file);
}
export const forget = (m: Mirrors, project: Pick<Project, 'id'>): Promise<void> => rm(noteFile(m, project), { force: true });

interface Seen { id: string; born: number; size: number }
/** A file's identity. One that was removed and made again is a different one, also under the same name. */
// Windows gives a file the birth time of one with the same name that was removed seconds before, so the later of its two times counts.
async function look(path: string): Promise<Seen | null> {
  const s = await lstat(path, { bigint: true }).catch(() => null);
  return s && { id: `${s.dev} ${s.ino} ${s.birthtimeNs} ${s.mtimeNs}`, born: Number(s.birthtimeMs > s.mtimeMs ? s.birthtimeMs : s.mtimeMs), size: Number(s.size) };
}
const isOn = async (gitDir: string, ref: string): Promise<boolean> => (await readFile(join(gitDir, 'HEAD'), 'utf8').catch(() => '')).trim() === `ref: ${ref}`;
/** The files git makes to lock a branch, for both ways it can store them. */
const branchLocks = async (n: Note): Promise<string[]> => [...new Set([join(n.commonDir, `${n.ref}.lock`), ...((await isOn(n.gitDir, n.ref)) ? [join(n.gitDir, 'HEAD.lock')] : []),
  join(n.commonDir, 'reftable', 'tables.list.lock'), join(n.gitDir, 'reftable', 'tables.list.lock')])];

/** A lock that is there already and stays there, whoever it belongs to. Null when the way is free. */
export async function inUse(n: Note): Promise<string | null> {
  const all = [...await branchLocks(n), ...(n.top ? [indexLock(n)] : [])];
  for (const ms of [...WAITS, 0]) {
    const found = all.find((p) => existsSync(p));
    if (!found || !ms) return found ?? null;
    await wait(ms);
  }
  return null;
}
/** Writes down which locks git has just made for us. */
export async function holds(n: Note, pid: number): Promise<void> {
  const locks: Record<string, string> = {};
  for (const p of await branchLocks(n)) { const s = await look(p); if (s) locks[p] = s.id; }
  n.holder = { pid, locks };
}

/** Locks the person's index the way git does. The lock appears with our token in it, or not at all. */
export async function takeIndex(n: Note): Promise<boolean> {
  const lock = indexLock(n), made = scratch(n).lock;
  await writeFile(made, n.token);
  try {
    for (const ms of [...WAITS, 0]) {
      try { await link(made, lock); return true; } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          // Some disks have no links.
          try { await writeFile(lock, n.token, { flag: 'wx' }); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
        }
      }
      if (ms) await wait(ms);
    }
    return false;
  } finally { await rm(made, { force: true }); }
}
const haveIndex = async (n: Note): Promise<boolean> => (await readFile(indexLock(n), 'utf8').catch(() => '')) === n.token;

/** Copies an index. Git trusts a file's time only when it is older than the index, so the copy must not look newer, or a change made in the same second is missed. */
export async function copyOfIndex(from: string, to: string): Promise<void> {
  const was = await stat(from);
  await copyFile(from, to);
  if ((await stat(to)).mtimeMs > was.mtimeMs) await utimes(to, was.atimeMs / 1000, was.mtimeMs / 1000 - 1e-6);
}
/** A copy of their index to work in. Theirs is replaced in one step when everything went well, so it is never half done. */
export async function copyIndex(n: Note): Promise<{ file: string; putBack(): Promise<void> }> {
  const index = join(n.gitDir, 'index'), { index: file, writing } = scratch(n);
  for (const f of [file, writing]) await rm(f, { force: true });
  if (existsSync(index)) await copyOfIndex(index, file);
  return { file, putBack: () => move(file, index) };
}

/** Gits that can stay for days and never lock a branch: helpers in the background, and a log or a diff left open in a pager. */
const HARMLESS = /fsmonitor--daemon|credential-cache--daemon|^\S*?("[^"]*)?\bgit(\.exe)?"?( +(-[cC] +("[^"]*"|\S+)|-(?![cC] )\S+))* +(log|show|diff|blame|grep|cat-file)( |$)/;
/** One that is just ending has no command line any more, and some have line breaks in theirs. */
const GITS = `Get-CimInstance Win32_Process -Filter "Name LIKE 'git%'" -Property CreationDate,CommandLine | Where-Object CreationDate | ForEach-Object { '{0} {1}' -f ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), ($_.CommandLine -replace '\\s+', ' ') }; 'end'`;
/** When each running git started and what it does, from lines of a time and a command. */
export const mayHold = (lines: string[], moment: number): boolean => lines.some((l) => {
  const [, ms, day, command] = /^(?:(\d{11,})|(\D{3} .{20}))(?: +(.*))?$/.exec(l) ?? [];
  return !((ms ? Number(ms) : Date.parse(day ?? '')) > moment + 1000) && !HARMLESS.test(command ?? '');
});
/** Whether a git that is still running was there already at this moment, and so could be the one that made something then. Yes when we can't tell. */
async function gitSince(moment: number): Promise<boolean> {
  try {
    if (process.platform === 'linux') {
      for (const p of await processes()) {
        const command = (await readFile(`/proc/${p.pid}/cmdline`, 'utf8').catch(() => '')).replaceAll('\0', ' ');
        if (/^(\S*\/)?git/.test(command) && mayHold([`${Math.round(p.at)} ${command.trim()}`], moment)) return true;
      }
      return false;
    }
    const [file, args] = process.platform === 'win32' ? [system32('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', GITS]] : ['/bin/sh', ['-c', `LC_ALL=C /bin/ps -A -o lstart=,args= | grep -E '^.{24} *([^ ]*/)?git'; echo end`]];
    const out = await new Promise<string>((done) => { execFile(file!, args as string[], { windowsHide: true, timeout: 15_000 }, (_err, text) => done(text)); });
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.pop() !== 'end' || mayHold(lines, moment);
  } catch { return true; }
}

const again = new Set<string>();
/** Puts right what a cut-off merge left in the person's folder. False when it can't yet; then it looks again by itself. */
export async function settle(m: Mirrors, project: Project): Promise<boolean> {
  const n = await readFile(noteFile(m, project), 'utf8').then((t) => JSON.parse(t) as Note, () => null);
  return n ? release(m, project, n) : true;
}
export async function release(m: Mirrors, project: Project, n: Note): Promise<boolean> {
  const done = await tidy(m, project, n).catch((err: unknown) => { m.log('warn', 'Could not finish clearing up after a merge', { folder: n.path, error: String(err) }); return false; });
  const file = noteFile(m, project);
  if (!done && !again.has(file)) {
    again.add(file);
    setTimeout(() => { again.delete(file); void m.exclusive(project.id, () => settle(m, project)).catch(() => {}); }, LOOK_AGAIN).unref();
  }
  return done;
}

async function tidy(m: Mirrors, project: Project, n: Note): Promise<boolean> {
  for (const path of await branchLocks(n)) {
    const s = await look(path);
    if (!s) continue;
    if (n.holder) {
      if (n.holder.locks[path] !== s.id) continue;
      for (const ms of WAITS) if (alive(n.holder.pid)) await wait(ms);
      if (alive(n.holder.pid) && await gitSince(s.born)) return false;
    } else {
      // Cut off between writing the note and hearing that git had the locks. It looks like ours, and then nobody else may be using it.
      const ours = s.born >= n.at - 2000 && (!s.size || (await readFile(path, 'utf8').catch(() => '')).trim() === n.sha);
      if (!ours) continue;
      if (Date.now() - s.born < SURELY_OLD || await gitSince(s.born)) return false;
    }
    await rm(path, { force: true });
    m.log('info', 'Removed a lock that an interrupted merge left behind', { lock: path });
  }
  const mine = scratch(n);
  if (n.files && n.top) {
    // Where the server is ended but git isn't, it may still be writing files.
    const writing = await look(mine.writing);
    if (writing && Date.now() - writing.born < STILL_WRITING && await gitSince(writing.born)) return false;
    const at = (await m.git.raw(['rev-parse', '--verify', '--quiet', n.ref], { gitDir: n.commonDir })).out.trim();
    // Once the branch has moved the files belong as they are, and if somebody moved it elsewhere they have taken over.
    if (at === n.expected && existsSync(n.top) && await isOn(n.gitDir, n.ref)) {
      if (!(await haveIndex(n)) && !(await takeIndex(n))) return false;
      await putBack(m, project, n);
    }
  }
  if (await haveIndex(n)) await rm(indexLock(n), { force: true });
  if (n.holder && n.top) for (const f of Object.values(mine)) await rm(f, { force: true });
  await forget(m, project);
  return true;
}

interface Entry { path: string; mode: string; blob: string; change: string }
/**
 * Takes a merge that didn't happen out of the files again. A file goes back only when it is missing, or holds the new version
 * or the beginning of it: nothing else can have come from us, and nothing of that is lost. All else is the person's and stays.
 */
async function putBack(m: Mirrors, project: Project, n: Note): Promise<void> {
  const top = n.top!, folder = await locate(m.git, top), copy = await copyIndex(n);
  const at = view(m.paths(project.id).bare, folder, await habits(m.git, folder), copy.file);
  const raw = split0(await m.git.run(['diff-tree', '-r', '-z', '--raw', '--no-renames', n.expected, n.sha], at)), all: Entry[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) { const [, mode, , blob, change] = raw[i]!.split(' ') as [string, string, string, string, string]; all.push({ path: raw[i + 1]!, mode, blob, change }); }
  const own = await unmark(m.git, at, all.map((e) => e.path)), index = await m.git.raw(['read-tree', '-i', '-m', n.sha, n.expected], at);
  if (index.code !== 0) { m.log('warn', 'The folder has been changed since a merge was cut off, so it is left as it is', { folder: top, detail: index.err.slice(-300) }); return; }
  await m.git.raw(['update-index', '-q', '--refresh', '--ignore-submodules'], at);
  const edited = new Set(split0(await m.git.run(['diff-files', '--name-only', '-z', '--no-renames', '--ignore-submodules=all'], at)));
  const there = new Map<string, Awaited<ReturnType<typeof lstat>>>();
  for (const e of all) if (e.change === 'A' || edited.has(e.path)) { const s = await lstat(join(top, e.path)).catch(() => null); if (s) there.set(e.path, s); }
  const same = await unchanged(m, at, all.filter((e) => there.get(e.path)?.isFile()));
  const ours = async (e: Entry): Promise<boolean> => same.has(e.path) || startsLike(m, at, e, join(top, e.path), there.get(e.path)!.isSymbolicLink());
  const leaf = (e: Entry): boolean => there.has(e.path) && !there.get(e.path)!.isDirectory(), back: string[] = [];
  for (const e of all) if (e.change === 'A' && e.mode !== '160000' && leaf(e) && await ours(e)) await rm(join(top, e.path), { force: true });
  // After that, because a new name that differs only in case is the same file on some disks.
  for (const e of all) if (e.change !== 'A' && e.mode !== '160000' && (!(await look(join(top, e.path))) || (e.change !== 'D' && edited.has(e.path) && leaf(e) && await ours(e)))) back.push(e.path);
  if (back.length) await m.git.run(['checkout-index', '-f', '-u', '-z', '--stdin'], { ...at, input: `${back.join('\0')}\0` });
  await own.again();
  await copy.putBack();
  m.log('info', 'Put the files of an unfinished merge back as they were', { folder: top });
}
/** The files that hold exactly the new version, asked in one go because there can be thousands. */
async function unchanged(m: Mirrors, at: GitOptions, files: Entry[]): Promise<Set<string>> {
  const ask = files.filter((e) => !/^"|\n/.test(e.path));
  if (!ask.length) return new Set();
  const r = await m.git.raw(['hash-object', '--stdin-paths'], { ...at, input: ask.map((e) => `${e.path}\n`).join('') }), got = r.out.split('\n');
  return new Set(ask.filter((e, i) => got[i] === e.blob).map((e) => e.path));
}
/** A file that git was still writing when it was ended holds the beginning of the new version. */
async function startsLike(m: Mirrors, at: GitOptions, e: Entry, file: string, isLink: boolean): Promise<boolean> {
  try {
    const plain = (t: string): string => t.replaceAll('\r\n', '\n').replace(/\r$/, '');
    const now = isLink ? await readlink(file, 'latin1') : await readFile(file, 'latin1');
    return plain((await m.git.run(['cat-file', 'blob', e.blob], { ...at, latin1: true }))).startsWith(plain(now));
  } catch { return false; }
}
