import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UpdateStatus } from '@crewline/protocol';
import type { Config } from './ports.ts';

/** What the build wrote down about itself: which commit it was made from, and where that came from. */
export interface Built { commit: string | null; branch: string | null; from: string | null }
export type Install = { kind: 'source'; root: string; built: Built } | { kind: 'container' | 'package'; root: null; built: Built };
/**
 * A new version that is built and waits beside the old one. The program that switches over may be older than the one that made this,
 * so names here can be added but never changed or taken away.
 */
export interface Ready { root: string; next: string; before: string; after: string }

const HERE = dirname(fileURLToPath(import.meta.url)), NOT_BUILT: Built = { commit: null, branch: null, from: null };
const FETCH = 120_000, INSTALL = 15 * 60_000, TRY = 120_000, SHOWN = 20;

/** An address anybody may see: without a name or password in it, and as https, so that it also works where there is no ssh key. */
export function publicAddress(url: string): string {
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/.exec(url);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  if (!/^https?:/.test(url) || !URL.canParse(url)) return url;
  const u = new URL(url);
  u.username = ''; u.password = '';
  return u.href;
}

/** How this Crewline got here, because that decides how it can be updated. */
export function findInstall(config: Pick<Config, 'isolation'>, here = HERE): Install {
  let built = NOT_BUILT;
  try { built = { ...NOT_BUILT, ...(JSON.parse(readFileSync(join(here, 'built.json'), 'utf8')) as Partial<Built>) }; } catch { /* runs from source */ }
  if (config.isolation === 'container') return { kind: 'container', root: null, built };
  const root = resolve(here, '..', '..', '..');
  try {
    if (existsSync(join(root, '.git')) && (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string }).name === 'crewline-workspace') return { kind: 'source', root, built };
  } catch { /* something else is there */ }
  return { kind: 'package', root: null, built };
}

/** npm's own program, so that it can be started without a shell. It comes with Node. */
function findNpm(): string | null {
  const beside = dirname(process.execPath), places = [join(beside, 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(beside, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), '/usr/share/nodejs/npm/bin/npm-cli.js'];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) if (dir) places.push(join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  return [process.env.npm_execpath ?? '', ...places].find((p) => p.endsWith('npm-cli.js') && existsSync(p)) ?? null;
}
/** Building needs the tools that a server set to production would leave out, and nothing of what Crewline itself was told. */
const buildEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(npm_|CREWLINE_|NODE_ENV$)/i.test(k)));

/** Something a person can read went wrong. `detail` is what the program said. */
export class UpdateProblem extends Error { readonly detail: string | null; constructor(message: string, detail: string | null = null) { super(message); this.name = 'UpdateProblem'; this.detail = detail; } }

interface Parts {
  config: Pick<Config, 'isolation' | 'version' | 'dataDir' | 'demo'>;
  log: (level: 'info' | 'warn' | 'error', message: string, extra?: Record<string, unknown>) => void;
  /** Ends this Crewline and starts the one that is ready. Without it nothing can be updated from the page. */
  restart?: ((ready: Ready) => void) | undefined;
  install?: Install;
  /** Makes the new version in this folder and shows that it runs. Tests put something quicker here. */
  build?: (dir: string, step: (text: string) => void, signal: AbortSignal) => Promise<void>;
}

export class Updates {
  readonly install: Install;
  #p: Parts;
  #now: Pick<UpdateStatus, 'state' | 'step' | 'checkedAt' | 'behind' | 'newest' | 'changes' | 'problem' | 'detail'> = { state: 'idle', step: null, checkedAt: null, behind: null, newest: null, changes: [], problem: null, detail: null };
  #where: { remote: string; branch: string; from: string } | null = null;
  #checking: Promise<UpdateStatus> | null = null;
  #stop = new AbortController();
  constructor(parts: Parts) { this.#p = parts; this.install = parts.install ?? findInstall(parts.config); }

  status(): UpdateStatus {
    const { config, restart } = this.#p, { kind, built } = this.install, n = this.#now;
    return {
      ...n, kind, version: config.version, commit: built.commit, branch: this.#where?.branch ?? built.branch, from: this.#where?.from ?? built.from, last: readLast(config.dataDir),
      can: kind === 'source' && !!restart && !config.demo && n.state === 'idle' && !n.problem && (n.behind ?? 0) > 0,
      command: kind === 'source' ? 'crewline update' : kind === 'container' ? 'sh deploy.sh update' : null,
    };
  }

  /** Asks the place this Crewline came from whether there is anything newer. Changes nothing that is in use. */
  check(): Promise<UpdateStatus> {
    if (this.#now.state !== 'idle') return Promise.resolve(this.status());
    return (this.#checking ??= this.#check().finally(() => { this.#checking = null; }));
  }
  async #check(): Promise<UpdateStatus> {
    this.#set({ state: 'checking' });
    try {
      const found = this.install.kind === 'source' ? await this.#lookInSource(this.install.root) : await this.#lookFromOutside();
      this.#set({ state: 'idle', checkedAt: new Date().toISOString(), detail: null, ...found });
    } catch (err) {
      this.#set({ state: 'idle', checkedAt: new Date().toISOString(), behind: null, newest: null, changes: [], problem: plain(err, 'Crewline could not look for a new version.'), detail: err instanceof UpdateProblem ? err.detail : null });
    }
    return this.status();
  }

  async #lookInSource(root: string) {
    const git = (...args: string[]): Promise<string> => this.#git(root, args);
    const branch = await git('symbolic-ref', '--short', '-q', 'HEAD').catch(() => ''), remote = branch && await git('config', '--get', `branch.${branch}.remote`).catch(() => '');
    if (!remote || remote === '.') throw new UpdateProblem(`The folder ${root} doesn't follow a branch on GitHub, so there is nothing to compare it with.`);
    const from = publicAddress(await git('remote', 'get-url', remote));
    this.#where = { remote, branch, from };
    await this.#git(root, ['fetch', '--quiet', '--no-tags', remote], FETCH).catch((err: unknown) => { throw new UpdateProblem(`Crewline could not reach ${from}.`, (err as Error).message); });
    const tip = await git('rev-parse', '--verify', '--quiet', '@{upstream}').catch(() => { throw new UpdateProblem(`The branch ${branch} is no longer at ${from}. Read there which one to follow now.`); });
    // What runs is what was built, which is not always what is in the folder: somebody may have pulled without building.
    const { commit } = this.install.built, at = commit && await git('merge-base', '--is-ancestor', commit, tip).then(() => commit, () => null) || 'HEAD';
    const [count, own, changed, log] = await Promise.all([git('rev-list', '--count', `${at}..${tip}`), git('rev-list', '--count', `${tip}..HEAD`), git('status', '--porcelain', '--untracked-files=no'), git('log', `--max-count=${SHOWN}`, '--format=%H%x1f%s%x1f%cI', `${at}..${tip}`)]);
    const changes = log.split('\n').filter(Boolean).map((l) => { const [c, title, when] = l.split('\x1f'); return { commit: c!, title: title!, at: when! }; }), behind = Number(count);
    const problem = !behind ? null : changed ? `Files in ${root} were changed by hand. Put them back or commit them elsewhere first.` : Number(own) ? `The folder ${root} has commits of its own, so Crewline leaves it alone. Update it with git.` : null;
    return { behind, changes, newest: changes[0] ?? null, problem };
  }
  /** In a container there is no copy of the repository, only a note of where it came from. */
  async #lookFromOutside() {
    const { commit, branch, from } = this.install.built, none = { behind: null, newest: null, changes: [] };
    if (!commit || !branch || !from || !from.startsWith('https:')) return { ...none, problem: 'This Crewline does not know which version on GitHub it was made from, so it can\'t tell whether there is a newer one.' };
    const out = await this.#git(tmpdir(), ['ls-remote', '--', from, `refs/heads/${branch}`], FETCH).catch((err: unknown) => { throw new UpdateProblem(`Crewline could not reach ${from}.`, (err as Error).message); });
    const tip = out.split(/\s/)[0];
    if (!tip) throw new UpdateProblem(`The branch ${branch} is no longer at ${from}. Read there which one to follow now.`);
    return { behind: tip === commit ? 0 : null, newest: tip === commit ? null : { commit: tip, title: null, at: null }, changes: [], problem: null };
  }

  /** Starts on the version that was shown, and answers at once. What happens next is in `status()`. */
  begin(commit: string): UpdateStatus {
    const now = this.status();
    if (!now.can) throw new UpdateProblem(now.state !== 'idle' ? 'An update is already under way.' : now.problem ?? 'There is nothing newer to change to.');
    if (now.newest?.commit !== commit) throw new UpdateProblem('Something newer came in while you were looking. Look again first.');
    void this.prepare(commit).then((ready) => { this.#set({ state: 'restarting', step: 'Switching over' }); this.#p.restart!(ready); }, () => { /* said in the status */ });
    return this.status();
  }

  /** Makes the new version beside the one that runs. Nothing that is in use changes until all of it has worked. */
  async prepare(commit: string): Promise<Ready> {
    if (this.install.kind !== 'source') throw new UpdateProblem('Only a Crewline that was cloned with git can do this by itself.');
    const { root } = this.install, { dataDir } = this.#p.config, dir = join(dataDir, 'update'), next = join(root, 'packages', 'crewline', '.dist-next');
    const step = (text: string): void => { this.#set({ state: 'building', step: text }); this.#p.log('info', `Updating: ${text}`); };
    const clear = async (): Promise<void> => { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); await this.#git(root, ['worktree', 'prune']).catch(() => ''); };
    try {
      step('Getting the new version');
      await clear();
      const before = await this.#git(root, ['rev-parse', 'HEAD']);
      await this.#git(root, ['worktree', 'add', '--quiet', '--detach', dir, commit], FETCH);
      await (this.#p.build ?? buildAndTry)(dir, step, this.#stop.signal);
      step('Putting it in place');
      rmSync(next, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      cpSync(join(dir, 'packages', 'crewline', 'dist'), next, { recursive: true });
      // Only ever forwards. If files are in the way git says so, and everything stays as it was.
      await this.#git(root, ['merge', '--quiet', '--ff-only', commit], FETCH).catch((err: unknown) => { throw new UpdateProblem('Git could not bring the folder up to date.', (err as Error).message); });
      return { root, next, before, after: commit };
    } catch (err) {
      this.#p.log('error', 'The update did not work, so nothing was changed', { error: err });
      rmSync(next, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      this.#set({ state: 'idle', step: null, problem: plain(err, 'The update did not work.'), detail: err instanceof UpdateProblem ? err.detail : (err as Error).message });
      throw err;
    } finally { await clear().catch((err: unknown) => this.#p.log('warn', 'The folder of the update could not be removed', { error: err })); }
  }

  close(): void { this.#stop.abort(); }
  #set(patch: Partial<UpdateStatus>): void { this.#now = { ...this.#now, ...patch }; }
  /** Hooks stay off: they belong to somebody working on Crewline, not to an update. And git never waits for a password nobody will type. */
  #git(cwd: string, args: string[], timeout = 30_000): Promise<string> {
    return new Promise((done, fail) => execFile('git', ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, ...args], { cwd, timeout, windowsHide: true, maxBuffer: 2 ** 24, signal: this.#stop.signal, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } },
      (err, out, said) => { if (err) fail(new Error(said.trim() || err.message)); else done(out.trim()); }));
  }
}
const plain = (err: unknown, otherwise: string): string => (err instanceof UpdateProblem ? err.message : otherwise);

async function buildAndTry(dir: string, step: (text: string) => void, signal: AbortSignal): Promise<void> {
  const npm = findNpm();
  if (!npm) throw new UpdateProblem('npm was not found. It comes with Node, and the update needs it to build the new version.');
  const run = (what: string, args: string[], ms: number, until?: RegExp): Promise<void> => new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: dir, env: { ...buildEnv(), CI: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', over = false, seen = false;
    const end = (err?: Error): void => { if (over) return; over = true; clearTimeout(late); signal.removeEventListener('abort', stop); child.kill('SIGKILL'); if (err) fail(err); else done(); };
    const stop = (): void => end(new UpdateProblem('The update was stopped.')), late = setTimeout(() => end(new UpdateProblem(`${what} took too long.`, out.slice(-2000))), ms);
    signal.addEventListener('abort', stop, { once: true });
    for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => { out = (out + d).slice(-20_000); if (!seen && until?.test(out)) { seen = true; child.kill('SIGKILL'); } });
    child.once('error', (err) => end(err)).once('close', (code) => end(seen || (code === 0 && !until) ? undefined : new UpdateProblem(`${what} did not work.`, out.slice(-2000).trim())));
  });
  step('Installing what it needs');
  await run('Installing what the new version needs', [npm, 'ci', '--include=dev', '--no-audit', '--no-fund'], INSTALL);
  step('Building it');
  await run('Building the new version', [npm, 'run', 'build'], INSTALL);
  step('Trying it out');
  // The demo, in an empty folder of its own: every part has to start, and no real data is near it.
  const data = mkdtempSync(join(tmpdir(), 'crewline-try-'));
  try { await run('Starting the new version', [join(dir, 'packages', 'crewline', 'bin', 'crewline.cjs'), 'demo', '--no-open', '--port', '0', '--data', data], TRY, /Running at http/); } finally { rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
}

const LAST = 'update.json';
export function readLast(dataDir: string): UpdateStatus['last'] { try { return JSON.parse(readFileSync(join(dataDir, LAST), 'utf8')) as UpdateStatus['last']; } catch { return null; } }
export function writeLast(dataDir: string, last: NonNullable<UpdateStatus['last']>): void { mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, LAST), JSON.stringify(last), { mode: 0o600 }); }
