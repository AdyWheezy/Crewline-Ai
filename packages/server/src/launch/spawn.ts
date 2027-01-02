import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { PassThrough, Readable } from 'node:stream';
import type { AgentProcess } from '@crewline/protocol';
import { LaunchError } from './program.ts';
import { MARK, familyOf, leftInGroup, marked, system32, type Started } from './table.ts';

const POSIX = process.platform !== 'win32';

export interface SpawnOptions {
  file: string; args: readonly string[]; cwd: string; env: Record<string, string>;
  /** Nothing to say to it. Its input is closed from the start. */
  noInput?: boolean;
  /** Windows only: pass the arguments on exactly as they are, for cmd.exe. */
  verbatim?: boolean;
  /** Windows only: see Started. */
  groupFile?: string;
  /** How long it gets to end by itself before it is ended. */
  graceMs?: number;
}
export interface Child extends AgentProcess {
  readonly pid: number;
  readonly started: Started;
  /** Settles once it has ended and nothing it started is left. */
  readonly gone: Promise<void>;
}

/** Starts a program in a process group of its own, so that everything it starts can be ended with it. */
export function start(o: SpawnOptions): Child {
  if (!isFolder(o.cwd)) throw new LaunchError('ENOENT', `The folder ${o.cwd} no longer exists.`);
  const mark = randomUUID(), at = Date.now();
  let child;
  try {
    child = spawn(o.file, o.args, { cwd: o.cwd, env: { ...o.env, [MARK]: mark }, detached: POSIX, windowsHide: true, windowsVerbatimArguments: o.verbatim ?? false, stdio: [o.noInput ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  } catch (err) { throw cannotStart(o.file, err); }
  let problem: unknown = null;
  child.on('error', (err) => { problem ??= err; });
  // The reason arrives later as an event, but a missing number already says that nothing started.
  if (child.pid === undefined) throw cannotStart(o.file, problem);

  const pid = child.pid, started: Started = { pid, at, mark, endedAt: null, groupFile: o.groupFile };
  // Writing to a program that has just ended is normal. Without these it would stop the whole server.
  for (const s of [child.stdin, child.stdout, child.stderr]) s?.on('error', () => {});
  const stderr = overflow(child.stderr!);

  const closed = new Promise<void>((done) => { child.once('close', () => done()); });
  const ended = new Promise<{ code: number | null; signal: string | null }>((done) => {
    child.once('exit', (code, signal) => { started.endedAt = Date.now(); done({ code, signal }); });
  });
  let ending: Promise<void> | null = null;

  const exited = ended.then(async (how) => {
    // What it left running may hold the output open, and has no business staying.
    await within(closed, POSIX ? 50 : 300);
    // Asking Windows for the whole list is slow, so not after every short command that ended cleanly.
    const left = POSIX ? [] : await leftInGroup(started);
    if (left.length) await endWindowsTree(...left);
    if (POSIX || !(await within(closed, 0)) || Date.now() - at > 10_000) await sweep(started);
    await within(closed, 2000);
    return how;
  });
  const gone = exited.then(() => ending ?? undefined).then(() => {});

  const kill = (): Promise<void> => (ending ??= (async () => {
    // macOS has no way to find those who left the group once their parent is gone, so look first.
    const before = process.platform === 'darwin' && started.endedAt === null ? await familyOf(started) : [];
    const asked = !child.stdin || child.stdin.writableEnded;
    child.stdin?.end();
    if (started.endedAt === null) {
      if (POSIX) signalGroup(pid, 'SIGTERM');
      // Windows has no polite signal for these programs. Closing their input is how most are told.
      const grace = o.graceMs ?? (POSIX ? 2000 : 1000);
      if (POSIX || !asked) await within(ended, grace);
    }
    await sweep(started, before);
    if (started.endedAt === null) child.kill('SIGKILL');
    // Something may have started in the moment between looking and ending.
    if (!POSIX && !(await within(closed, 500))) await sweep(started);
    // Something that escaped could still hold these open, and would keep the server from closing.
    if (!(await within(closed, 2000))) { child.stdout!.destroy(); child.stderr!.destroy(); }
  })());

  return { pid, started, stdin: child.stdin ?? new PassThrough().end(), stdout: child.stdout!, stderr, exited, gone, kill };
}

/** Ends whatever is left of something Crewline started. Safe to call when there is nothing. */
export async function sweep(started: Started, also: readonly number[] = []): Promise<number> {
  let ended = 0;
  // macOS can't say whose they were once their parent is gone, so look before ending anything.
  const before = process.platform === 'darwin' && !started.endedAt ? await familyOf(started) : [];
  if (POSIX && signalGroup(started.pid, 'SIGKILL')) ended++;
  for (let round = 0; round < 5; round++) {
    const left = [...new Set([...(process.platform === 'linux' ? marked(started.mark) : round === 0 ? await familyOf(started) : []), ...(round === 0 ? [...before, ...also] : [])])];
    if (!left.length) break;
    ended += left.length;
    if (POSIX) for (const pid of left) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    else await endWindowsTree(...left);
    await new Promise((done) => setTimeout(done, 20));
  }
  return ended;
}

function endWindowsTree(...pids: number[]): Promise<void> {
  return new Promise((done) => {
    execFile(system32('taskkill.exe'), ['/F', '/T', ...pids.slice(0, 200).flatMap((p) => ['/PID', String(p)])], { windowsHide: true, timeout: 15_000 }, () => done());
  });
}
function signalGroup(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean {
  try { process.kill(-pid, signal); return true; } catch { return false; }
}

const KEEP = 256 * 1024;
/** A program stops when nobody reads its error output and the pipe fills up. This always reads, and forgets what nobody wanted. */
function overflow(from: Readable): Readable {
  const to = new Readable({ highWaterMark: KEEP, read() { /* pushed as it comes */ } });
  from.on('data', (chunk: Buffer) => { if (to.readableLength < KEEP) to.push(chunk); });
  const end = (): void => { if (!to.readableEnded && !to.destroyed) to.push(null); from.removeListener('close', end); };
  from.once('close', end);
  return to;
}

export async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([promise.then(() => true), new Promise<false>((done) => { timer = setTimeout(() => done(false), ms); })]); } finally { clearTimeout(timer); }
}
function isFolder(path: string): boolean { try { return statSync(path).isDirectory(); } catch { return false; } }
function cannotStart(file: string, err: unknown): LaunchError {
  const code = (err as NodeJS.ErrnoException | null)?.code ?? 'EUNKNOWN';
  return new LaunchError(code, `${file} couldn't be started. Check that it's installed and that you're allowed to run it.`);
}
