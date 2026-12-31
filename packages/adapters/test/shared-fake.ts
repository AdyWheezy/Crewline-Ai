/** What every fake engine shares: which scenario to play, a diary of what happened to it, and lines in and out. */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { readJsonLines } from '../src/shared/lines.ts';

type Json = Record<string, unknown>;
export const scenario = process.env.CREWLINE_FAKE ?? 'hello';

export function note(what: string, extra: Json = {}): void {
  const file = process.env.CREWLINE_FAKE_LOG;
  if (file) appendFileSync(file, `${JSON.stringify({ what, ...extra })}\n`);
}
export const start = (): void => note('start', { pid: process.pid, argv: process.argv.slice(2), env: { ...process.env }, cwd: process.cwd() });
export const raw = (text: string): void => { process.stdout.write(text); };
export const send = (message: Json): void => raw(`${JSON.stringify(message)}\n`);
export const listen = (on: (message: Json) => void, end: () => void): void => readJsonLines(process.stdin, { value: (m) => { note('in', { message: m }); on(m); }, bad: () => {}, end });

/** A command that runs until somebody stops it, as a real tool would start one. */
export function longCommand(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  note('child', { pid: child.pid });
  return child;
}

export const HELLO = ['Hello ', 'there'];
/** What one prompt costs in every fake: 1,070 tokens in all, 900 of them read from a cache. */
export const COST = { input: 100, cacheRead: 900, cacheWrite: 50, output: 20 };
export const RESETS = '2030-01-01T00:00:00.000Z';
export const LONG = 5 * 1024 * 1024;
export const GONE = '00000000-0000-4000-8000-000000000000';
