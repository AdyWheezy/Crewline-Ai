import { basename } from 'node:path';
import type { AgentProcess, LaunchCommand, Launcher } from '@crewline/protocol';
import type { Config } from '../ports.ts';
import { Users, endUser, isolationProblem } from './isolation.ts';
import { Ledger, type Launched } from './ledger.ts';
import { LaunchError, findProgram } from './program.ts';
import { start, sweep, within, type Child, type SpawnOptions } from './spawn.ts';
import { familyOf, isRunning } from './table.ts';

export { LaunchError, envValue, findProgram } from './program.ts';
export { isolationProblem } from './isolation.ts';
export type { Launched } from './ledger.ts';
export type { Child } from './spawn.ts';

export interface StartOptions extends SpawnOptions { workspace?: string; uid?: number; signal?: AbortSignal }
export interface Orphan extends Launched { /** Those still running. */ pids: number[] }

/** Everything Crewline starts, apart from git, goes through here, so that all of it can be ended, now or after a crash. */
export class Processes {
  readonly users: Users | null;
  readonly #ledger: Ledger;
  readonly #graceMs: number | undefined;
  readonly #running = new Set<Child>();
  readonly #owner = { pid: process.pid, at: Date.now() - process.uptime() * 1000 };

  constructor(config: Pick<Config, 'dataDir' | 'isolation'>, opts: { graceMs?: number } = {}) {
    const problem = isolationProblem(config.isolation);
    if (problem) throw new LaunchError('ENOTSUP', problem);
    this.users = config.isolation === 'user' ? new Users(config.dataDir) : null;
    this.#ledger = new Ledger(config.dataDir);
    this.#graceMs = opts.graceMs;
  }

  /** Starts programs for one workspace. Throws a LaunchError with a plain message when it can't. */
  launcher({ home, workspace }: { home: string; workspace: string }): Launcher {
    return (cmd: LaunchCommand): AgentProcess => {
      const program = findProgram(cmd.file, cmd.env);
      let { file, args } = { file: program.file, args: [...program.args, ...cmd.args] };
      const name = basename(program.args.at(-1) ?? program.file);
      const seat = this.users?.enter(workspace, home);
      const env = seat ? { ...moved(cmd.env, home, seat.home), HOME: seat.home, TMPDIR: seat.tmp } : cmd.env;
      if (seat) ({ file, args } = this.users!.as(seat.uid, file, args));
      try {
        const child = this.start({ file, args, cwd: cmd.cwd, env, workspace, uid: seat?.uid, signal: cmd.signal }, name);
        if (seat) void child.gone.finally(seat.leave);
        return child;
      } catch (err) { seat?.leave(); throw err; }
    };
  }

  /** The same without looking anything up. `file` has to be the real program. */
  start(o: StartOptions, name = basename(o.file)): Child {
    if (o.signal?.aborted) throw new LaunchError('ABORTED', 'This was stopped before it started.');
    const child = start({ ...o, graceMs: o.graceMs ?? this.#graceMs });
    const { pid, at, mark } = child.started;
    this.#running.add(child);
    try { this.#ledger.add({ pid, at, mark, groupFile: o.groupFile, program: name, workspace: o.workspace ?? null, uid: o.uid ?? null, owner: this.#owner }); } catch { /* a full disk must not stop the work; only a crash would need this */ }
    const stop = (): void => { void child.kill(); };
    o.signal?.addEventListener('abort', stop, { once: true });
    void child.gone.finally(() => {
      o.signal?.removeEventListener('abort', stop);
      this.#running.delete(child);
      try { this.#ledger.remove({ mark }); } catch { /* found again, and harmless, next time */ }
    });
    return child;
  }

  /** What an earlier Crewline with this data folder left running. Never anything of one that is still going. */
  async findOrphans(): Promise<Orphan[]> {
    const found: Orphan[] = [], owners = new Map<number, Promise<boolean>>();
    for (const one of this.#ledger.all()) {
      if (one.owner.pid === this.#owner.pid) {
        if (Math.abs(one.owner.at - this.#owner.at) < 1000) continue;
        // In a container the first process has the same number after every restart. This one is us, so that one is gone.
      } else {
        if (!owners.has(one.owner.pid)) owners.set(one.owner.pid, isRunning({ ...one.owner, mark: '' }));
        if (await owners.get(one.owner.pid)) continue;
      }
      found.push({ ...one, pids: await familyOf(one) });
    }
    return found;
  }

  /** Ends what `findOrphans` finds, and forgets it. Call once at the start, before anything new begins. */
  async killRecorded(): Promise<Orphan[]> {
    const found = await this.findOrphans();
    for (const one of found) {
      if (one.pids.length) await sweep(one);
      if (one.uid !== null && this.users) endUser(one.uid);
      this.#ledger.remove(one);
    }
    return found.filter((o) => o.pids.length);
  }

  /** Ends everything, for when Crewline itself closes. */
  async stopAll(): Promise<void> {
    await within(Promise.all([...this.#running].map(async (c) => { await c.kill(); await c.gone; })), 15_000);
  }
  get count(): number { return this.#running.size; }
}

/** Settings that point into the shared home, such as where an engine keeps its sessions, follow it to the user's own. */
const moved = (env: Record<string, string>, from: string, to: string): Record<string, string> =>
  Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v === from || v.startsWith(`${from}/`) ? to + v.slice(from.length) : v]));

type Place = Pick<Config, 'dataDir' | 'isolation'>;
export const findOrphans = (config: Place): Promise<Orphan[]> => new Processes(config).findOrphans();
export const killRecorded = (config: Place): Promise<Orphan[]> => new Processes(config).killRecorded();
