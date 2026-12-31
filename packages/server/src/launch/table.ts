import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { bashProcesses, type BashProcess } from './gitBash.ts';

export interface ProcessInfo { pid: number; parent: number; group: number; /** When it started, in milliseconds. */ at: number }
/** Something Crewline started. The time tells it from a later process that was given the same number. */
export interface Started { pid: number; at: number; endedAt?: number | null; /** Put in its environment, and inherited by everything it starts. */ mark: string;
  /** Windows only: a file in which bash wrote the number of its group, which outlives it. */ groupFile?: string }

export const MARK = 'CREWLINE_LAUNCH';
/** Clocks and process tables round differently. No system reuses a number this quickly. */
const NEAR = 3000;

/** Everything running on this computer. Quick on Linux and macOS, over half a second on Windows. */
export async function processes(): Promise<ProcessInfo[]> {
  if (process.platform === 'linux') return linux();
  if (process.platform === 'win32') return windows();
  const text = await output('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,lstart='], { LC_ALL: 'C' });
  return text.split('\n').flatMap((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), group: Number(m[3]), at: Date.parse(m[4]!) }] : [];
  });
}

/** What is still running of something Crewline started: itself, what it started, and what those started. */
export async function familyOf(started: Started): Promise<number[]> {
  if (process.platform === 'linux') return marked(started.mark);
  const [list, inBash] = await Promise.all([processes(), bashProcesses()]);
  const win = new Map(inBash.map((p) => [p.pid, p.win]));
  return family(list, started, new Map(inBash.flatMap((p) => { const parent = win.get(p.parent); return parent ? [[p.win, parent]] : []; })), inGroup(inBash, started));
}
/** What bash left running in the background after it ended. */
export async function leftInGroup(started: Started): Promise<number[]> { return started.groupFile ? inGroup(await bashProcesses(), started) : []; }
function inGroup(list: BashProcess[], { groupFile }: Started): number[] {
  if (!groupFile) return [];
  try { const group = Number(readFileSync(groupFile, 'utf8')); return group > 1 ? list.filter((p) => p.group === group).map((p) => p.win) : []; } catch { return []; }
}

/** The same, worked out from a list. Someone whose parent has gone keeps its number on Windows, so children can still be found. */
export function family(list: readonly ProcessInfo[], root: Started, parents: ReadonlyMap<number, number> = new Map(), known: readonly number[] = []): number[] {
  const now = list.find((p) => p.pid === root.pid);
  const same = now && Math.abs(now.at - root.at) < NEAR ? now : null;
  // Another process may have this number by now. What started after it did belongs to it.
  const until = same ? Infinity : Math.min(now?.at ?? Infinity, (root.endedAt ?? Infinity) + NEAR);
  const found = new Map<number, number>(same ? [[same.pid, same.at]] : []);
  const next = [{ pid: root.pid, at: root.at, until }];
  for (const c of list) if (known.includes(c.pid) && c.at >= root.at - NEAR && !found.has(c.pid)) { found.set(c.pid, c.at); next.push({ pid: c.pid, at: c.at, until: Infinity }); }
  for (let p = next.pop(); p; p = next.pop()) {
    for (const c of list) {
      const child = c.parent === p.pid || parents.get(c.pid) === p.pid || (process.platform !== 'win32' && c.group === root.pid && p.pid === root.pid);
      if (!child || c.pid === p.pid || found.has(c.pid) || c.pid === process.pid || c.at < p.at - NEAR || c.at > p.until) continue;
      if (c.pid === root.pid) continue;
      found.set(c.pid, c.at);
      next.push({ pid: c.pid, at: c.at, until: Infinity });
    }
  }
  return [...found.keys()];
}

export async function isRunning(p: Pick<Started, 'pid' | 'at' | 'mark'>): Promise<boolean> {
  if (process.platform === 'linux' && p.mark) return marked(p.mark).includes(p.pid);
  if (!alive(p.pid)) return false;
  const found = (await processes()).find((x) => x.pid === p.pid);
  return !!found && Math.abs(found.at - p.at) < NEAR;
}
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

// ---- Linux: everything is in /proc, and reading it starts nothing

const pids = (): number[] => readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number);
function linux(): ProcessInfo[] {
  const boot = Number(readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)/m)?.[1] ?? 0) * 1000;
  return pids().flatMap((pid) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // The name sits in brackets and may hold anything, so count from the last bracket.
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return f[0] === 'Z' ? [] : [{ pid, parent: Number(f[1]), group: Number(f[2]), at: boot + Number(f[19]) * 10 }];
    } catch { return []; }
  });
}
/** A mark is in the environment even of a process that left its group and lost its parent, as browsers started by tests do. */
export function marked(mark: string): number[] {
  const wanted = `\0${MARK}=${mark}\0`;
  return pids().filter((pid) => {
    if (pid === process.pid) return false;
    try { return `\0${readFileSync(`/proc/${pid}/environ`, 'latin1')}\0`.includes(wanted); } catch { return false; }
  });
}
export function ownedBy(uid: number): number[] {
  return pids().filter((pid) => { try { return statSync(`/proc/${pid}`).uid === uid && !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } });
}

// ---- Windows

export const system32 = (...path: string[]): string => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...path);
const LIST = `Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { if ($_.CreationDate) { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } }`;
async function windows(): Promise<ProcessInfo[]> {
  const text = await output(system32('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', LIST]);
  return text.split(/\r?\n/).flatMap((line) => {
    const [pid, parent, at] = line.trim().split(' ').map(Number);
    return pid && at ? [{ pid, parent: parent ?? 0, group: 0, at }] : [];
  });
}

function output(file: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((done) => {
    execFile(file, args, { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, ...env } }, (_err, stdout) => done(stdout));
  });
}
