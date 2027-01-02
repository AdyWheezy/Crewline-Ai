import { join } from 'node:path';
import { DiskFiles } from './files.ts';
import { Processes } from './launch/index.ts';
import { LocalChecks } from './checks/index.ts';
import { keepDatabasePrivate } from './auth/private.ts';
import { FileVault } from './auth/vault.ts';
import { setUpDemo } from './cli/demo.ts';
import { addFirstCrew } from './cli/firstCrew.ts';
import { claimFolder, takeInstance } from './cli/instance.ts';
import { databaseOf } from './cli/offline.ts';
import { settings } from './commands/shared.ts';
import { loadConfig, prepareDataDir } from './config.ts';
import { createDoor, createSupervisor, tidyUp } from './engine/index.ts';
import { EngineList } from './engines.ts';
import { createGit, createPulls, githubFrom } from './git/index.ts';
import { isLoopback } from './http/gate.ts';
import { Front } from './http/listen.ts';
import { createLog, type Log } from './log.ts';
import type { Config, Services } from './ports.ts';
import { Store } from './store/store.ts';
import { Updates, type Ready } from './updates.ts';

export interface RunningServer {
  /** The address people open. */
  url: string;
  /** Where it listens on this computer. Something else when there is a proxy in front. */
  local: string;
  services: Services;
  /** A one-time way in for the owner, or for whoever becomes the owner. */
  signInLink(): { kind: 'link' | 'setup'; url: string; secret: string };
  /** Settles once the engines have been looked at and the first crew has been added. Nothing has to wait for it. */
  ready: Promise<void>;
  /** Stops the agents with their work saved, closes every tab and lets go of the folder. Safe to call twice. */
  close(): Promise<void>;
}
const KEEP_DAYS = 14, DAILY = 24 * 60 * 60_000;

/** Puts all the parts together and starts them. Anything not given comes from the environment and the defaults. */
export async function createServer(overrides: Partial<Config> = {}, options: { log?: Log; otherPort?: () => Promise<number>; /** Ends this one and starts the version that is ready. */ restart?: (ready: Ready) => void } = {}): Promise<RunningServer> {
  const config: Config = loadConfig({ overrides });
  prepareDataDir(config);
  const instance = takeInstance(config.dataDir), undo: (() => unknown)[] = [() => instance.release()];
  /** In the opposite order to starting. One part that can't stop doesn't keep the others going. */
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => (closing ??= (async () => {
    for (const step of undo.reverse()) try { await step(); } catch (err) { log('error', 'A part of Crewline did not stop well', { error: err }); }
  })());
  let log: Log = options.log ?? createLog();
  try {
    claimFolder(config);
    prepareDataDir(config, join(config.dataDir, 'git'));
    // Agents with a user of their own may pass through the data folder, so what is in it has to be closed to them as well.
    keepDatabasePrivate(databaseOf(config));
    const store = new Store(databaseOf(config));
    undo.push(() => store.close());
    const vault = new FileVault(store, config.dataDir);
    log = options.log ?? createLog({ redact: (t) => vault.redact(t) });
    settings(store);
    const processes = new Processes(config);
    // First of all: agents that an earlier Crewline left behind would still be writing.
    const left = await processes.killRecorded();
    if (left.length) log('warn', 'Ended what an earlier Crewline left running', { programs: left.map((o) => o.program) });
    undo.push(() => processes.stopAll());

    const github = githubFrom(store, vault), git = createGit({ dataDir: config.dataDir, github, log });
    const checks = new LocalChecks({ config, git, processes, redact: (t) => vault.redact(t) });
    undo.push(() => checks.close());
    const front = new Front(store, config);
    const partial = { config, store, vault, git, checks, log, files: new DiskFiles(config.dataDir), sink: front.hub,
      pulls: createPulls({ github, remoteOf: (p) => git.remoteOf(p), log }), engines: new EngineList({ store, vault, processes, config }) } as unknown as Services;
    const updates = partial.updates = new Updates({ config, log, restart: options.restart });
    undo.push(() => updates.close());
    // These two need each other, so each gets the same object and finds the other in it once both are there.
    const services = partial, door = createDoor(services, { url: () => `${front.local}/agent/mcp` });
    services.door = door;
    services.supervisor = createSupervisor(services);

    // On this computer, whoever can start Crewline may own it. Anywhere else somebody has to show they can read its log.
    if (config.edition === 'solo' && isLoopback(config.host)) front.accounts.ensureOwner();
    const signInLink: RunningServer['signInLink'] = () => {
      const owner = front.accounts.owner(), kind = owner ? 'link' as const : 'setup' as const;
      const { secret } = owner ? front.accounts.signInLink(owner.id) : front.accounts.links.make({ kind: 'setup' });
      return { kind, secret, url: `${front.url}/#${kind}=${secret}` };
    };
    if (config.demo) await setUpDemo(services, front.accounts.ensureOwner().id);

    undo.push(() => front.close());
    await front.listen(services, (request) => door.handleAgentMcp(request), options.otherPort);
    instance.announce({ url: front.url, pid: process.pid });
    undo.push(() => services.supervisor.stop());
    await services.supervisor.start();

    // Looking at engines means starting programs, which can take seconds. People can come in meanwhile.
    const ready = services.engines.probeAll().catch((err: unknown) => log('error', 'The engines could not be looked at', { error: err })).then(() => {
      services.supervisor.wake();
      if (config.demo || closing) return;
      // Chosen once every engine has answered, so the best one wins and not the quickest. If none is ready, somebody will install one later.
      addFirstCrew(services);
      undo.push(store.onEvent((e) => { if (e.type === 'engine.checked') setImmediate(() => { if (!closing) addFirstCrew(services); }); }));
    });
    const tidy = (): void => {
      for (const p of store.list('project')) void git.prune(p, KEEP_DAYS).catch((err: unknown) => log('warn', 'Old branches could not be tidied', { project: p.id, error: err }));
      void tidyUp(services, () => closing !== null).catch((err: unknown) => log('warn', 'Old records could not be tidied', { error: err }));
    };
    const daily = setInterval(tidy, DAILY), first = setTimeout(tidy, 60_000);
    daily.unref(); first.unref();
    undo.push(() => { clearInterval(daily); clearTimeout(first); });

    // One question to where Crewline came from, and nothing about this one goes along with it.
    const look = (): void => { if (!config.demo && settings(store).checkUpdates !== false) void updates.check(); };
    const lookDaily = setInterval(look, DAILY), lookFirst = setTimeout(look, 30_000);
    lookDaily.unref(); lookFirst.unref();
    undo.push(() => { clearInterval(lookDaily); clearTimeout(lookFirst); });

    return { url: front.url, local: front.local, services, signInLink, ready, close };
  } catch (err) { await close(); throw err; }
}

export { AlreadyRunning } from './cli/instance.ts';
export type { Config, Services } from './ports.ts';
