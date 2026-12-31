import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, constants, existsSync, fchmodSync, fchownSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { Config } from '../ports.ts';
import { LaunchError, findProgram } from './program.ts';
import { ownedBy } from './table.ts';

/**
 * 'user' isolation, for a Linux server that runs as root, as in the container image. Each workspace gets a system user of
 * its own, so one agent can't read another's files, sign-in or processes, and none can read the server's.
 */
export function isolationProblem(mode: Config['isolation'], platform: string = process.platform, uid: number | undefined = process.getuid?.()): string | null {
  if (mode !== 'user') return null;
  if (platform !== 'linux') return `A separate system user for each agent only works on Linux. Leave the isolation setting out to run agents as you.`;
  if (uid !== 0) return `Crewline has to run as root to give each agent a system user of its own. Run the container image, or leave the isolation setting out.`;
  return null;
}

/** Below every workspace's own number, and never shared by two at once. */
const CHECKS = { first: 19_000, end: 20_000 }, WORKSPACES = { first: 20_000, end: 60_000 };

/** Becomes that user for good: no extra groups, and no way back through sudo or a setuid program. */
export const runAs = (uid: number, setpriv: string, file: string, args: readonly string[]): { file: string; args: string[] } =>
  ({ file: setpriv, args: [`--reuid=${uid}`, `--regid=${uid}`, '--clear-groups', '--no-new-privs', '--', 'nice', '-n', '10', file, ...args] });

export class Users {
  readonly #dataDir: string;
  readonly #setpriv: string;
  readonly #active = new Map<number, number>();
  readonly #checks = new Set<number>();

  constructor(dataDir: string) { this.#dataDir = dataDir; this.#setpriv = findProgram('setpriv', process.env).file; }

  as(uid: number, file: string, args: readonly string[]): { file: string; args: string[] } { return runAs(uid, this.#setpriv, file, args); }

  /**
   * Prepares a workspace and a home for one more process. Before the first, whatever an earlier run left behind is ended and
   * the files are handed over. After the last, everything of that user is ended, however it was started.
   * `home` is shared by an agent's runs, which can be in two workspaces at once, so each gets a folder of its own inside it.
   */
  enter(workspace: string, home: string): { uid: number; home: string; tmp: string; leave(): void } {
    for (const dir of [workspace, home]) this.#mustBeInside(dir);
    const uid = this.#uidFor(workspace);
    const n = this.#active.get(uid) ?? 0;
    const own = join(home, `u${uid}`);
    if (!n) { endUser(uid); addUser(uid, own); giveTree(workspace, uid); }
    mkdirSync(home, { recursive: true, mode: 0o711 });
    giveDir(own, uid);
    // Shared /tmp collides: tools that use a fixed name there refuse a folder another user made first.
    const tmp = join(own, 'tmp');
    giveDir(tmp, uid);
    this.#active.set(uid, n + 1);
    let left = false;
    return { uid, home: own, tmp, leave: () => {
      if (left) return;
      left = true;
      const rest = (this.#active.get(uid) ?? 1) - 1;
      if (rest) this.#active.set(uid, rest);
      else { this.#active.delete(uid); endUser(uid); }
    } };
  }

  /** A user no agent ever runs as, for one check. A check runs a branch's code, so it must not reach an agent's folder. */
  borrow(home: string): { uid: number; give(dir: string): void; /** Back to the server, and out of its reach. */ take(dir: string): void; release(): void } {
    let uid = CHECKS.first;
    while (this.#checks.has(uid)) if (++uid >= CHECKS.end) throw new LaunchError('EAGAIN', 'Too many checks are running at once. Try again when some have finished.');
    this.#checks.add(uid);
    endUser(uid);
    addUser(uid, home);
    giveDir(home, uid);
    return { uid, give: (dir) => { endUser(uid); giveTree(dir, uid); }, take: (dir) => { endUser(uid); giveTree(dir, 0); }, release: () => { endUser(uid); this.#checks.delete(uid); } };
  }

  /** Changing who owns a folder as root is only safe where nobody else decides what is in the path. */
  #mustBeInside(dir: string): void {
    const rel = relative(this.#dataDir, dir);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new LaunchError('EPERM', `${dir} is outside Crewline's data folder, so it can't be handed to an agent's own user.`);
  }

  /** The same workspace always gets the same user, also after a restart. */
  #uidFor(workspace: string): number {
    const file = join(this.#dataDir, 'users.json');
    let known: Record<string, number> = {};
    try { known = JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>; } catch { /* the first one */ }
    const had = known[workspace];
    if (had) return had;
    const taken = Object.values(known);
    let uid = Math.max(WORKSPACES.first - 1, ...taken) + 1;
    if (uid >= WORKSPACES.end) {
      for (const dir of Object.keys(known)) if (!existsSync(dir)) delete known[dir];
      const used = new Set(Object.values(known));
      uid = WORKSPACES.first;
      while (used.has(uid)) uid++;
      if (uid >= WORKSPACES.end) throw new LaunchError('EAGAIN', 'There are too many workspaces. Remove some finished work first.');
    }
    known[workspace] = uid;
    writeFileSync(`${file}.new`, JSON.stringify(known), { mode: 0o600 });
    renameSync(`${file}.new`, file);
    return uid;
  }
}

/** Ends everything running as a user. Goes round again because a process can start another while it is being ended. */
export function endUser(uid: number): void {
  if (uid < CHECKS.first || uid >= WORKSPACES.end) return;
  for (let round = 0; round < 20; round++) {
    const running = ownedBy(uid);
    if (!running.length) return;
    for (const pid of running) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

/** Git, Node and others expect a user to be listed. */
function addUser(uid: number, home: string): void {
  if (readFileSync('/etc/passwd', 'utf8').split('\n').some((line) => line.split(':')[2] === String(uid))) return;
  appendFileSync('/etc/passwd', `crew${uid}:x:${uid}:${uid}:Crewline agent:${home}:/bin/sh\n`);
  appendFileSync('/etc/group', `crew${uid}:x:${uid}:\n`);
}

/** Links are handed over themselves, never what they point to. Only called while nothing runs as that user, so nothing can be swapped meanwhile. */
function giveTree(dir: string, uid: number): void {
  giveDir(dir, uid);
  execFileSync('chown', ['-R', '-h', '-P', `${uid}:${uid}`, dir], { stdio: 'ignore', timeout: 120_000 });
}

/**
 * Makes `dir` a real folder that only `uid` can open. The user may have put a link there, so it is changed through a handle
 * opened without following links, never by path: swapping it afterwards changes nothing.
 */
export function giveDir(dir: string, uid: number): void {
  for (let attempt = 0; attempt < 5; attempt++) {
    try { mkdirSync(dir); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
    let fd: number;
    try { fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== 'ELOOP' && code !== 'ENOTDIR') throw err;
      // This removes the link itself, never what it points to.
      if (!lstatSync(dir).isDirectory()) unlinkSync(dir);
      continue;
    }
    try { fchownSync(fd, uid, uid); fchmodSync(fd, 0o700); return; } finally { closeSync(fd); }
  }
  throw new LaunchError('EPERM', `${dir} keeps changing, so Crewline can't set it up safely.`);
}
