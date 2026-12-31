import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { envValue } from './program.ts';

/** The bash that comes with Git for Windows. Never the one in System32: that one starts a separate Linux. */
export function gitBash(from: Record<string, string | undefined> = process.env): string | null {
  const beside = (envValue(from, 'PATH') ?? '').split(delimiter).filter((d) => d && existsSync(join(d, 'git.exe'))).flatMap((d) => [join(dirname(d), 'bin', 'bash.exe'), join(dirname(dirname(d)), 'bin', 'bash.exe')]);
  const usual = [envValue(from, 'ProgramFiles'), envValue(from, 'ProgramW6432'), envValue(from, 'LOCALAPPDATA') && join(envValue(from, 'LOCALAPPDATA')!, 'Programs')].flatMap((d) => (d ? [join(d, 'Git', 'bin', 'bash.exe')] : []));
  return [...beside, ...usual].find((p) => existsSync(p)) ?? null;
}

/** `win` is the number Windows knows it by. The others are bash's own. */
export interface BashProcess { pid: number; parent: number; group: number; win: number }
let ps: string | null | undefined;

/**
 * Everything started from Git's bash. What bash runs gets a parent, in the eyes of Windows, that is gone a moment later,
 * so Windows alone can't say who a program such as npm belongs to. Bash's own list can, and it is quick.
 */
export function bashProcesses(): Promise<BashProcess[]> {
  if (ps === undefined) {
    const bash = process.platform === 'win32' ? gitBash() : null, at = bash && join(dirname(dirname(bash)), 'usr', 'bin', 'ps.exe');
    ps = at && existsSync(at) ? at : null;
  }
  const file = ps;
  if (!file) return Promise.resolve([]);
  return new Promise((done) => {
    execFile(file, ['-e', '-l'], { windowsHide: true, timeout: 5000 }, (_err, out) => done(out.split(/\r?\n/).flatMap((line) => {
      const m = line.match(/^\S?\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s/);
      return m ? [{ pid: Number(m[1]), parent: Number(m[2]), group: Number(m[3]), win: Number(m[4]) }] : [];
    })));
  });
}
