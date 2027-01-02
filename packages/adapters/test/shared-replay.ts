/** Plays a scripted engine inside the test process, for checking how messages are translated without starting anything. */
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import type { AgentProcess, LaunchCommand, Launcher } from '@crewline/protocol';
import { readJsonLines } from '../src/shared/lines.ts';

type Json = Record<string, unknown>;
export interface Puppet { cmd: LaunchCommand; received: Json[]; say(...messages: Json[]): void; error(text: string): void; exit(code: number | null): void }

export function puppet(on: (message: Json, p: Puppet) => void): { launch: Launcher; last(): Puppet } {
  let last: Puppet;
  return {
    last: () => last,
    launch: (cmd): AgentProcess => {
      const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
      let end!: (e: { code: number | null; signal: null }) => void;
      const exited = new Promise<{ code: number | null; signal: null }>((done) => { end = done; });
      const p: Puppet = last = {
        cmd, received: [],
        say: (...messages) => { for (const m of messages) stdout.write(`${JSON.stringify(m)}\n`); },
        error: (text) => { stderr.write(text); },
        exit: (code) => { stdout.end(); stderr.end(); end({ code, signal: null }); },
      };
      readJsonLines(stdin, { value: (m) => { p.received.push(m); on(m, p); }, bad: () => {}, end: () => p.exit(0) });
      return { pid: undefined, stdin, stdout, stderr, exited, kill: async () => p.exit(null) };
    },
  };
}

export const fixture = (path: string): Json[] => readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Json);
