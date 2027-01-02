import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, normalize, sep } from 'node:path';
import { findProgram } from '../launch/program.ts';
import { copyFolder, fullPathLinks, makeLink, moveFolder, type Link } from './copy.ts';

/**
 * Installed npm packages, kept between checks so that the second check of the day starts at once.
 *
 * Reusing an install is only safe when it can't depend on anything but what its name is made from. So this keeps exactly one
 * case: `npm ci` with a lockfile that names every package and its hash. It is run once in an empty folder that holds nothing but
 * the lockfile, the package.json files, .npmrc and the listed programs, and all of those are in the name. Code from a branch isn't there,
 * so it can't put anything into packages that another branch will be proved with. Where a project runs a script of its own during the install,
 * or anything else is unusual, the setup runs in full every time. The other package managers already keep a quick store of their own.
 *
 * A check gets a copy, never the original, and never links to it. One more copy is made in the background, so usually it only has to be moved into place.
 */
/** `bins` are the commands that the project's own packages offer. */
export interface Recipe { key: string; files: string[]; dirs: string[]; bins: string[] }

const PLAIN_CI = /^npm (?:ci|clean-install)(?: --(?:no-audit|no-fund|ignore-scripts|prefer-offline|no-progress|omit=(?:dev|optional|peer)|include=(?:dev|optional|peer)|legacy-peer-deps))*$/;
const RUN_BY_INSTALL = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
/** Only sets up git hooks, which a clean checkout never uses. */
const HARMLESS = /^husky(?: install)?(?: \|\| true)?$/;
const SAFE_NPMRC = /^\s*(?:[;#].*|(?:registry|@[\w.-]+:registry|save-exact|save-prefix|legacy-peer-deps|strict-peer-deps|engine-strict|fund|audit|package-lock|loglevel|progress|always-auth)\s*=.*|\/\/\S+:(?:_authToken|always-auth)\s*=.*)?$/;
interface Manifest { scripts?: Record<string, string>; bin?: string | Record<string, string>; gypfile?: boolean }
const inside = (path: string): boolean => !/^(?:\.\.(?:[\\/]|$)|[\\/]|[A-Za-z]:)/.test(normalize(path));

/** What an install depends on, or null when it isn't one that can be reused. */
export async function recipeFor(checkout: string, command: string, env: Record<string, string>): Promise<Recipe | null> {
  if (!PLAIN_CI.test(command.trim().replace(/\s+/g, ' ')) || existsSync(join(checkout, 'node_modules')) || existsSync(join(checkout, 'npm-shrinkwrap.json'))) return null;
  try {
    const lock = JSON.parse(await readFile(join(checkout, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { link?: boolean; resolved?: string }> };
    if (!lock.packages) return null;
    const entries = Object.entries(lock.packages);
    // A package packed inside the repository is a file this doesn't look at.
    if (entries.some(([, p]) => !p.link && p.resolved?.startsWith('file:'))) return null;
    const dirs = entries.map(([path]) => path).filter((path) => !/(?:^|\/)node_modules\//.test(path)).sort();
    if (!dirs.every((d) => d === '' || inside(d))) return null;
    const files = ['package-lock.json'], bins: string[] = [];
    if (existsSync(join(checkout, '.npmrc'))) {
      if (!(await readFile(join(checkout, '.npmrc'), 'utf8')).split(/\r?\n/).every((l) => SAFE_NPMRC.test(l))) return null;
      files.push('.npmrc');
    }
    for (const dir of dirs) {
      const p = JSON.parse(await readFile(join(checkout, dir, 'package.json'), 'utf8')) as Manifest;
      if (p.gypfile || existsSync(join(checkout, dir, 'binding.gyp')) || RUN_BY_INSTALL.some((s) => p.scripts?.[s] && !HARMLESS.test(p.scripts[s]))) return null;
      files.push(join(dir, 'package.json'));
      for (const bin of typeof p.bin === 'string' ? [p.bin] : Object.values(p.bin ?? {})) {
        const path = join(dir, bin);
        if (!inside(path)) return null;
        if (existsSync(join(checkout, path))) { files.push(path); bins.push(path); }
      }
    }
    const hash = createHash('sha256').update(JSON.stringify(['v1', command.trim().replace(/\s+/g, ' '), process.platform, process.arch, tool('node', env), tool('npm', env)]));
    for (const file of files) { const data = await readFile(join(checkout, file)); hash.update(`${file}\0${data.length}\0`).update(data); }
    return { key: hash.digest('hex').slice(0, 40), files, dirs, bins };
  } catch { return null; }
}
/** Another version of Node can need other builds of the same packages. */
function tool(name: string, env: Record<string, string>): string {
  const p = findProgram(name, env), path = p.args.at(-1) ?? p.file, s = statSync(path);
  return `${path}|${s.size}|${s.mtimeMs}`;
}

function orStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T | 'stopped'> {
  return new Promise((done, fail) => {
    const stop = (): void => done('stopped');
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(done, fail).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** An install marks the project's own commands as programs. They are in the checkout and not among the packages, so that has to be done again here. */
async function makeRunnable(checkout: string, bins: string[]): Promise<void> {
  if (process.platform === 'win32' || !bins.length) return;
  const root = await realpath(checkout);
  for (const bin of bins) {
    // A link in the repository could lead out of it, and nothing there is ours to change.
    const file = await realpath(join(checkout, bin)), { mode } = await stat(file);
    if (file.startsWith(root + sep) && (mode & 0o111) !== 0o111) await chmod(file, (mode & 0o777) | 0o111);
  }
}

interface Kept { modules: string[]; links: Link[] }
/** 'stopped' says nothing about the packages, so the next one tries again. */
export type Install = (dir: string) => Promise<'ok' | 'bad' | 'stopped'>;
/** Each can be hundreds of megabytes, twice. */
const KEEP = 3;

export class PackageCache {
  readonly #dir: string;
  readonly #making = new Map<string, Promise<'ok' | 'bad' | 'stopped'>>();
  readonly #bad = new Set<string>();
  readonly #using = new Map<string, number>();
  readonly #sparing = new Map<string, Promise<void>>();
  #background: Promise<void> = Promise.resolve();
  #closed = false;
  constructor(dataDir: string) { this.#dir = join(dataDir, 'cache', 'packages'); }

  /** Puts the packages into the checkout. False when that didn't work, and the setup has to run the ordinary way. */
  async restore(recipe: Recipe, checkout: string, install: Install, signal: AbortSignal): Promise<false | 'made' | 'reused'> {
    const { key } = recipe, home = join(this.#dir, key);
    if (this.#bad.has(key) || this.#closed) return false;
    this.#using.set(key, (this.#using.get(key) ?? 0) + 1);
    try {
      const had = existsSync(join(home, 'kept.json'));
      // Checks of one piece of work start together. The first installs, and the others wait for it.
      while (this.#making.has(key) || !existsSync(join(home, 'kept.json'))) {
        let making = this.#making.get(key);
        if (!making) this.#making.set(key, (making = this.#make(recipe, checkout, install).finally(() => this.#making.delete(key))));
        const how = await orStopped(making, signal);
        if (how === 'bad') this.#bad.add(key);
        if (how === 'bad' || signal.aborted) return false;
      }
      const kept = JSON.parse(await readFile(join(home, 'kept.json'), 'utf8')) as Kept;
      let spare = await this.#claimSpare(home);
      // One that is half done is ready sooner than a second one started next to it.
      if (!spare && this.#sparing.has(key)) { await orStopped(this.#sparing.get(key)!, signal); spare = await this.#claimSpare(home); }
      if (signal.aborted && !spare) return false;
      for (const dir of kept.modules) {
        const to = join(checkout, dir, 'node_modules');
        if (spare) await moveFolder(join(spare, dir, 'node_modules'), to); else await copyFolder(join(home, 'master', dir, 'node_modules'), to);
      }
      for (const link of kept.links) await makeLink(checkout, link);
      await makeRunnable(checkout, recipe.bins);
      if (spare) await rm(spare, { recursive: true, force: true }).catch(() => {});
      const now = new Date();
      await utimes(join(home, 'kept.json'), now, now).catch(() => {});
      this.#later(() => {
        const making = this.#makeSpare(key, kept).finally(() => this.#sparing.delete(key));
        this.#sparing.set(key, making);
        return making;
      });
      return had ? 'reused' : 'made';
    } catch {
      await Promise.all(recipe.dirs.map((d) => rm(join(checkout, d, 'node_modules'), { recursive: true, force: true }).catch(() => {})));
      return false;
    } finally {
      const rest = (this.#using.get(key) ?? 1) - 1;
      if (rest) this.#using.set(key, rest); else this.#using.delete(key);
    }
  }

  /** Waits for the copying in the background, and starts no more. */
  async close(): Promise<void> { this.#closed = true; await this.#background; }
  /** For tests, and for anything that wants a quiet moment. */
  settled(): Promise<void> { return this.#background; }

  async #make(recipe: Recipe, checkout: string, install: Install): Promise<'ok' | 'bad' | 'stopped'> {
    const home = join(this.#dir, recipe.key), master = join(home, 'master');
    await rm(home, { recursive: true, force: true });
    for (const file of recipe.files) {
      await mkdir(dirname(join(master, file)), { recursive: true });
      await copyFile(join(checkout, file), join(master, file));
    }
    const how = await install(master);
    if (how !== 'ok') { await rm(home, { recursive: true, force: true }).catch(() => {}); return how; }
    const kept: Kept = { modules: [], links: [] };
    for (const dir of recipe.dirs) {
      const modules = join(master, dir, 'node_modules');
      if (!existsSync(modules)) continue;
      kept.modules.push(dir);
      kept.links.push(...await fullPathLinks(master, modules));
    }
    // Written last, so a folder that has it is complete.
    await writeFile(join(home, 'kept.new'), JSON.stringify(kept));
    await rename(join(home, 'kept.new'), join(home, 'kept.json'));
    this.#later(() => this.#clean());
    return 'ok';
  }

  async #claimSpare(home: string): Promise<string | null> {
    const mine = join(home, `taken-${randomUUID().slice(0, 8)}`);
    try { await rename(join(home, 'spare'), mine); return mine; } catch { return null; }
  }
  async #makeSpare(key: string, kept: Kept): Promise<void> {
    const home = join(this.#dir, key), spare = join(home, 'spare');
    if (existsSync(spare) || !existsSync(join(home, 'kept.json'))) return;
    const fresh = join(home, `new-${randomUUID().slice(0, 8)}`);
    try {
      for (const dir of kept.modules) await copyFolder(join(home, 'master', dir, 'node_modules'), join(fresh, dir, 'node_modules'));
      await rename(fresh, spare);
    } catch { await rm(fresh, { recursive: true, force: true }).catch(() => {}); }
  }
  /** Keeps the few used last, and removes what a crash left half done. */
  async #clean(): Promise<void> {
    const all = await Promise.all((await readdir(this.#dir)).map(async (key) => ({ key, at: await stat(join(this.#dir, key, 'kept.json')).then((s) => s.mtimeMs, () => 0) })));
    for (const { key } of all.sort((a, b) => b.at - a.at).slice(KEEP)) if (!this.#using.has(key) && !this.#making.has(key)) await rm(join(this.#dir, key), { recursive: true, force: true }).catch(() => {});
    for (const [i, { key }] of all.slice(0, KEEP).entries()) for (const name of await readdir(join(this.#dir, key)).catch(() => [])) {
      // Only the packages in use right now are worth a second copy.
      if ((/^(?:new|taken)-/.test(name) || (i > 0 && name === 'spare')) && !this.#using.has(key)) await rm(join(this.#dir, key, name), { recursive: true, force: true }).catch(() => {});
    }
  }
  #later(work: () => Promise<void>): void { this.#background = this.#background.then(() => (this.#closed ? undefined : work())).catch(() => {}); }
}
