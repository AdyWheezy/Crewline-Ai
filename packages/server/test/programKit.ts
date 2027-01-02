import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Me } from '@crewline/protocol';
import { PAGE_KEY } from '../src/http/pass.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url)), started: ChildProcess[] = [], folders: string[] = [];
export const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** As if somebody had typed it in Crewline's folder, and not npm, with nothing set that could change what it does. */
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(npm_|CREWLINE_)/i.test(k))), CI: '1' };

/** A new, empty folder with a space in its name. */
export const folder = (): string => { const d = mkdtempSync(join(tmpdir(), 'crewline main ')); folders.push(d); return d; };
export async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once('exit', done));
  child.kill('SIGKILL');
  await gone;
}
after(async () => {
  for (const c of started) await kill(c);
  for (const d of folders) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

export interface Said { out: string; code: number | null; child: ChildProcess }
/** Runs the program the way a person does. Settles when it has said `until`, or when it ends. */
export const crewline = (args: string[], until?: RegExp, env: Record<string, string> = {}): Promise<Said> => hear(spawn(process.execPath, [MAIN, ...args], { cwd: ROOT, env: { ...ENV, ...env }, windowsHide: true }), until);
/** Runs a whole line in a terminal, copied from what the program said. */
export const typed = (line: string): Promise<Said> => hear(spawn(line, { cwd: ROOT, env: ENV, windowsHide: true, shell: true }));
function hear(child: ChildProcess, until?: RegExp): Promise<Said> {
  started.push(child);
  let out = '';
  return new Promise((done, fail) => {
    const late = setTimeout(() => { child.kill('SIGKILL'); fail(new Error(`It took too long. It said:\n${out}`)); }, 60_000);
    const end = (code: number | null) => { clearTimeout(late); done({ out, code, child }); };
    for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d; if (until?.test(out)) end(null); });
    child.on('close', end);
  });
}

/** Uses the sign-in link in what the program said. */
export async function enter(out: string) {
  const [, url, secret] = /(http:\/\/127\.0\.0\.1:\d+)\/#link=(\S+)/.exec(out)!;
  const res = await fetch(`${url}/auth/link`, { method: 'POST', headers: { origin: url!, 'content-type': 'application/json' }, body: JSON.stringify({ secret }) });
  return { url: url!, status: res.status, me: (await res.json()) as Me, headers: { cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', [PAGE_KEY]: res.headers.get(PAGE_KEY) ?? '' } };
}
