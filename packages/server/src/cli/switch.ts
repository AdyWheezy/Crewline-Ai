import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../ports.ts';
import { writeLast, type Ready } from '../updates.ts';
import { databaseOf, saveBackup } from './offline.ts';

/** Set for a Crewline that another one started after an update. It hands the next update to that one, so they don't pile up. */
export const KEPT = 'CREWLINE_KEPT';
/** What the two say to each other. A newer version talks to an older one here, so add to this but never change it. */
type Word = { crewline: 'ready' } | { crewline: 'switch'; ready: Ready };
const START = 120_000, BACKUPS = 5, SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
const say = (text: string): void => { process.stdout.write(`${text}\n`); };
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const remove = (path: string): void => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/** On Windows a scanner can hold on to a folder for a moment. */
async function move(from: string, to: string): Promise<void> {
  for (let left = 25; ; left--) try { renameSync(from, to); return; } catch (err) { if (!left) throw err; await wait(200); }
}

/** Saves the data, and puts the new program where the old one was. Call it while nothing runs. Gives back how to undo all of it. */
export async function putInPlace(config: Pick<Config, 'dataDir'>, ready: Ready): Promise<{ backup: string | null; goBack(): Promise<void>; done(): void }> {
  const pack = join(ready.root, 'packages', 'crewline'), dist = join(pack, 'dist'), old = join(pack, '.dist-before'), db = databaseOf(config), folder = join(config.dataDir, 'backups');
  let backup: string | null = null;
  if (existsSync(db)) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    backup = await saveBackup(config, join(folder, `${new Date().toISOString().replace(/[:.]/g, '-')}-before-${ready.after.slice(0, 7)}.db`));
    for (const f of readdirSync(folder).filter((n) => /-before-\w+\.db$/.test(n)).sort().slice(0, -BACKUPS)) rmSync(join(folder, f), { force: true });
  }
  remove(old);
  if (existsSync(dist)) await move(dist, old);
  try { await move(ready.next, dist); } catch (err) { if (existsSync(old)) await move(old, dist); throw err; }
  return {
    backup,
    async goBack() {
      remove(dist);
      await move(old, dist);
      // Files nobody touched go back with it. Anything else stays, and git says so.
      try { execFileSync('git', ['reset', '--quiet', '--keep', ready.before], { cwd: ready.root, stdio: 'ignore', windowsHide: true }); } catch { /* the program is back, which is what counts */ }
      if (!backup) return;
      // The new version may have changed the data in a way the old one can't read. Nobody worked with it yet, so the copy from a moment ago is complete.
      for (const end of ['', '-wal', '-shm']) if (existsSync(db + end)) { if (end) rmSync(db + end, { force: true }); else { remove(`${db}.not-used`); await move(db, `${db}.not-used`); } }
      copyFileSync(backup, db);
    },
    done: () => remove(old),
  };
}

/**
 * Starts the new version in the same terminal or service, and stays behind it until it ends. Whoever started Crewline, a person or a service manager,
 * still sees one program that runs. If the new version doesn't come up, the old one comes back with its data as it was.
 */
export async function carryOnWith(config: Pick<Config, 'dataDir'>, line: readonly string[], first: Ready): Promise<never> {
  let child: ChildProcess | null = null, stopping = false;
  for (const signal of SIGNALS) {
    process.removeAllListeners(signal);
    // Windows tells every program in a terminal by itself, and passing it on there would end the other one at once.
    if (signal !== 'SIGBREAK' || process.platform === 'win32') process.on(signal, () => { stopping = true; if (process.platform !== 'win32') child?.kill(signal); });
  }
  const args = [...process.execArgv, join(first.root, 'packages', 'crewline', 'bin', 'crewline.cjs'), ...line.filter((w) => w !== '--reset' && w !== '--no-open'), '--no-open'];
  const launch = async (): Promise<{ up: boolean; end: Promise<{ code: number; next: Ready | null }> }> => {
    const c = spawn(process.execPath, args, { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: { ...process.env, [KEPT]: '1' } });
    child = c;
    let next: Ready | null = null, up = (_: boolean): void => {};
    const began = new Promise<boolean>((done) => { up = done; });
    c.on('message', (m) => { const w = m as Word; if (w?.crewline === 'ready') up(true); else if (w?.crewline === 'switch') next = w.ready; });
    const end = new Promise<{ code: number; next: Ready | null }>((done) => { const over = (code: number | null): void => { up(false); done({ code: code ?? 1, next }); }; c.once('error', () => over(1)).once('exit', over); });
    const late = setTimeout(() => up(false), START), ok = await began;
    clearTimeout(late);
    if (!ok) { c.kill('SIGKILL'); await end; }
    return { up: ok, end };
  };

  for (let ready = first; ;) {
    const at = new Date().toISOString(), { before: from, after: to } = ready;
    let now: Awaited<ReturnType<typeof launch>>;
    try {
      const place = await putInPlace(config, ready);
      now = await launch();
      if (!now.up && stopping) process.exit(0);
      if (now.up) { place.done(); writeLast(config.dataDir, { from, to, at, ok: true }); }
      else {
        say('The new version did not start. Crewline goes back to the one before it.');
        await place.goBack();
        writeLast(config.dataDir, { from, to, at, ok: false });
        now = await launch();
      }
    } catch (err) {
      say(`The update could not be put in place: ${(err as Error).message}`);
      writeLast(config.dataDir, { from, to, at, ok: false });
      now = await launch();
    }
    const { code, next } = await now.end;
    if (!next || stopping) process.exit(code);
    ready = next;
  }
}

/** For a Crewline that another one started: says that it is up, and ends with it. */
export function answerKeeper(stop: () => void): { ready(): void; handOver(ready: Ready): Promise<void> } | null {
  const kept = process.env[KEPT] === '1' && !!process.send;
  // Agents and checks are programs of their own, and this is none of their business.
  delete process.env[KEPT];
  if (!kept) return null;
  process.once('disconnect', stop);
  const tell = (w: Word): Promise<void> => new Promise((done) => process.send!(w, () => done()));
  return { ready: () => void tell({ crewline: 'ready' }), handOver: (ready) => tell({ crewline: 'switch', ready }) };
}
