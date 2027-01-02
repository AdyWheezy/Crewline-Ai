import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import type { Doctor } from '@crewline/protocol';
import { Accounts } from '../auth/accounts.ts';
import { keepPrivate } from '../auth/private.ts';
import { FileVault } from '../auth/vault.ts';
import { examine } from '../commands/system.ts';
import { ConfigError } from '../config.ts';
import { EngineList } from '../engines.ts';
import { Processes } from '../launch/index.ts';
import type { Config } from '../ports.ts';
import { Store } from '../store/store.ts';
import { findRunning, isRunning } from './instance.ts';
import { commandFor } from './program.ts';

/** What the program can do without being the server, also while the server runs. */
export const databaseOf = (config: Pick<Config, 'dataDir'>): string => join(config.dataDir, 'crewline.db');

/** A copy that is right even while Crewline is writing. */
export async function saveBackup(config: Pick<Config, 'dataDir'>, to: string): Promise<string> {
  const file = resolve(to), from = databaseOf(config);
  if (!existsSync(from)) throw new ConfigError(`There's nothing to back up in ${config.dataDir} yet.`);
  if (existsSync(file)) throw new ConfigError(`${file} already exists. Choose another name.`);
  const db = new DatabaseSync(from, { readOnly: true, timeout: 5000 });
  try { keepPrivate(file); await backup(db, file); } catch (err) { throw new ConfigError(`Crewline couldn't write ${file}: ${err instanceof Error ? err.message : String(err)}`); } finally { db.close(); }
  return file;
}

/** Looks at everything from outside. Works on a copy, so it can't get in the way of a running server. */
export async function lookOver(config: Config): Promise<Doctor> {
  const dir = mkdtempSync(join(tmpdir(), 'crewline-doctor-')), copy = join(dir, 'copy.db'), known = existsSync(databaseOf(config));
  if (known) await saveBackup(config, copy);
  const store = new Store(known ? copy : ':memory:'), place = { ...config, dataDir: dir };
  const processes = new Processes(place);
  try {
    const engines = new EngineList({ store, vault: new FileVault(store, known ? config.dataDir : dir), processes, config: place });
    await engines.probeAll();
    return await examine({ config, store });
  } finally {
    await processes.stopAll();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** A new way in for somebody who can already use this computer. */
export function newLink(config: Pick<Config, 'dataDir' | 'edition' | 'demo' | 'program'>, email?: string): { url: string; name: string } {
  const running = isRunning(config.dataDir) ? findRunning(config.dataDir) : null;
  if (!running) throw new ConfigError(`Crewline isn't running with the data in ${config.dataDir}. Start it first with: ${commandFor(config, config.demo ? 'demo' : '')}\nIf it runs with another folder, name that one with --data.`);
  const store = new Store(databaseOf(config));
  try {
    const accounts = new Accounts(store, config);
    if (!accounts.owner()) return { url: `${running.url}/#setup=${accounts.links.make({ kind: 'setup' }).secret}`, name: 'the first owner' };
    const member = email ? store.list('member').find((m) => m.email === email.toLowerCase()) : accounts.owner();
    if (!member) throw new ConfigError(`Nobody here uses ${email}.`);
    if (member.disabledAt) throw new ConfigError(`${member.name} was removed. Let them back in first.`);
    return { url: `${running.url}/#link=${accounts.signInLink(member.id).secret}`, name: member.name };
  } finally { store.close(); }
}
