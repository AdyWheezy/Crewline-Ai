import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { keepPrivate } from '../auth/private.ts';
import { ConfigError } from '../config.ts';
import type { Config } from '../ports.ts';
import { commandFor } from './program.ts';

const LOCK = 'crewline.lock', RUNNING = 'running.json', DEMO = 'demo-folder.txt', OURS = [LOCK, `${LOCK}-journal`];
export interface Running { url: string; pid: number }

/** Two servers on one folder would both direct the same agents. */
export class AlreadyRunning extends Error {
  readonly running: Running | null;
  constructor(running: Running | null) { super(running ? `Crewline is already running at ${running.url}` : 'Crewline is already using this data folder.'); this.name = 'AlreadyRunning'; this.running = running; }
}
export interface Instance { announce(running: Running): void; release(): void }

/** The lock is an open transaction, so the system lets go of it even when Crewline is killed. A file with a process number in it would need guessing. */
export function takeInstance(dataDir: string): Instance {
  // Somebody who can open the lock can hold it, and then Crewline would never start.
  keepPrivate(join(dataDir, LOCK));
  const db = new DatabaseSync(join(dataDir, LOCK), { timeout: 0 });
  try { db.exec('begin exclusive'); } catch { db.close(); throw new AlreadyRunning(findRunning(dataDir)); }
  const note = join(dataDir, RUNNING);
  return {
    announce: (running) => writeFileSync(note, JSON.stringify(running), { mode: 0o600 }),
    release: () => { rmSync(note, { force: true }); db.close(); },
  };
}
export function findRunning(dataDir: string): Running | null {
  try { return JSON.parse(readFileSync(join(dataDir, RUNNING), 'utf8')) as Running; } catch { return null; }
}
export function isRunning(dataDir: string): boolean {
  if (!existsSync(join(dataDir, LOCK))) return false;
  try { takeInstance(dataDir).release(); return false; } catch (err) { if (err instanceof AlreadyRunning) return true; throw err; }
}

/** Keeps the demo and real work in different folders. Because the demo only ever starts in an empty one, clearing it can't take anything else along. */
export function claimFolder(config: Pick<Config, 'dataDir' | 'demo' | 'program'>): void {
  const { dataDir, demo } = config, mark = join(dataDir, DEMO), marked = existsSync(mark), empty = readdirSync(dataDir).every((f) => OURS.includes(f));
  if (!demo && marked) throw new ConfigError('That folder belongs to the demo. Choose another with --data.');
  if (demo && !marked && !empty) throw new ConfigError('That folder has other things in it. Choose an empty one for the demo with --data.');
  if (demo && !marked) writeFileSync(mark, `The Crewline demo keeps its things here. This clears the folder: ${commandFor(config, 'demo --reset')}\n`);
}
/** Call with the instance lock held. */
export function clearDemo(dataDir: string): void {
  if (!existsSync(join(dataDir, DEMO))) return;
  for (const f of readdirSync(dataDir)) if (!OURS.includes(f) && f !== DEMO) rmSync(join(dataDir, f), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
