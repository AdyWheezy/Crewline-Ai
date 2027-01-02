import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { Project } from '@crewline/protocol';
import { Refused } from '../ports.ts';
import { parseAddress, reach, type Address, type GitHubLookup } from './access.ts';
import { locate, setting, type Folder } from './folder.ts';
import { branchRef, isSha, safeId, some } from './names.ts';
import { GitError, slashes, type Git, type GitOptions } from './run.ts';

export type Log = (level: 'info' | 'warn' | 'error', message: string, extra?: Record<string, unknown>) => void;
/** Where a project's code really lives, and so where finished work goes. */
export type Origin = { kind: 'folder'; folder: Folder } | { kind: 'remote'; address: Address; url: string; options: Pick<GitOptions, 'config' | 'secrets'>; signedIn: boolean };

/** Attributes come from the work being looked at, and could hide a change by calling it binary. An empty tree has none. */
const EMPTY_TREE = { 40: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', 64: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' } as const;
export const emptyTree = (sha: string): string => EMPTY_TREE[sha.length as 40 | 64] ?? EMPTY_TREE[40];
export const UPLOAD_PACK = `--upload-pack=git -c safe.directory='*' upload-pack`;

/**
 * The server's own bare copy of each project. It holds every commit Crewline works with, so agents never need the
 * original, and nobody but the server writes to it:
 *   <data>/git/<project>/mirror.git   refs/heads/* follow the project; refs/crewline/* are ours
 *   <data>/git/<project>/work/<id>/   one folder per attempt, given to an agent
 *   <data>/git/<project>/state/       what we know about each of those folders, out of the agent's reach
 *   <data>/git/<project>/tmp/         throwaway checkouts
 */
export class Mirrors {
  readonly git: Git; readonly dataDir: string; readonly github: GitHubLookup; readonly log: Log;
  readonly #root: string;
  readonly #queues = new Map<string, Promise<unknown>>();
  /** Things about commits that can never change, so git is asked once. Starting a process is slow on Windows. */
  readonly #facts = new Map<string, string>();
  readonly #waiting = new Map<string, { key: string; done: Promise<void> }>();

  constructor(git: Git, dataDir: string, github: GitHubLookup, log: Log) {
    this.git = git; this.dataDir = resolve(dataDir); this.github = github; this.log = log;
    this.#root = join(this.dataDir, 'git');
  }

  paths(projectId: string): { base: string; bare: string; work: string; state: string; tmp: string } {
    const base = join(this.#root, safeId(projectId));
    return { base, bare: join(base, 'mirror.git'), work: join(base, 'work'), state: join(base, 'state'), tmp: join(base, 'tmp') };
  }
  async #fact(project: Pick<Project, 'id'>, what: string, ask: () => Promise<string | null>): Promise<string | null> {
    const key = `${project.id} ${what}`, had = this.#facts.get(key);
    if (had !== undefined) return had;
    const found = await ask();
    if (found !== null) { if (this.#facts.size > 5000) this.#facts.clear(); this.#facts.set(key, found); }
    return found;
  }
  /** After cleaning up, a commit we knew may be gone. */
  forget(): void { this.#facts.clear(); }

  /** Options for a command on the mirror itself. */
  bare(project: Pick<Project, 'id'>, more: GitOptions = {}): GitOptions { return { gitDir: this.paths(project.id).bare, ...more }; }

  /** One change at a time to a project's mirror. Two at once would trip over each other's branches. */
  exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.#queues.get(projectId) ?? Promise.resolve()).then(work, work);
    this.#queues.set(projectId, next.catch(() => {}));
    return next;
  }

  async temp(projectId: string): Promise<{ path: string; dispose(): Promise<void> }> {
    const path = join(this.paths(projectId).tmp, randomUUID().slice(0, 8));
    await mkdir(path, { recursive: true, mode: 0o700 });
    return { path, dispose: () => removeFolder(path) };
  }

  /** A project that uses pull requests follows its host, even when it was added as a folder: that is where work gets merged. */
  async origin(project: Project): Promise<Origin> {
    if (project.source.kind === 'remote') return this.#remote(parseAddress(project.source.url));
    const folder = await locate(this.git, project.source.path);
    if (project.landing === 'pull_request') {
      const address = await this.folderRemote(folder);
      if (address) return this.#remote(address);
    }
    return { kind: 'folder', folder };
  }
  #remote(address: Address): Origin { return { kind: 'remote', address, ...reach(address, this.github) }; }

  async folderRemote(folder: Folder): Promise<Address | null> {
    const url = await setting(this.git, folder, 'remote.origin.url');
    if (!url || isAbsolute(url) || /^file:/i.test(url)) return null;
    try { return parseAddress(url.replace(/^(https?:\/\/)[^/@]*@/i, '$1')); } catch { return null; }
  }

  /** Brings the mirror up to date. A caller who arrives while a refresh is waiting to start shares it. */
  refresh(project: Project): Promise<void> {
    const key = createHash('sha256').update(JSON.stringify([project.source, project.landing])).digest('hex');
    const waiting = this.#waiting.get(project.id);
    if (waiting?.key === key) return waiting.done;
    const entry = { key, done: this.exclusive(project.id, () => {
      if (this.#waiting.get(project.id) === entry) this.#waiting.delete(project.id);
      return this.#fetch(project);
    }) };
    this.#waiting.set(project.id, entry);
    return entry.done;
  }

  async #fetch(project: Project): Promise<void> {
    const origin = await this.origin(project), { bare, base } = this.paths(project.id);
    const from = origin.kind === 'folder' ? slashes(origin.folder.commonDir) : origin.url;
    const options: GitOptions = origin.kind === 'folder' ? {} : { ...origin.options, timeoutMs: 30 * 60_000 };
    if (!existsSync(join(bare, 'HEAD'))) {
      this.forget();
      await mkdir(base, { recursive: true });
      const format = origin.kind === 'folder' ? await this.#format(origin.folder) : await this.#remoteFormat(origin);
      await this.git.run(['init', '--bare', '--quiet', '--template=', `--object-format=${format}`, slashes(bare)]);
    }
    await this.#keepPrivate(project.id);
    try {
      await this.git.run(['fetch', '--quiet', '--prune', '--no-tags', '--no-write-fetch-head', '--update-shallow', ...(origin.kind === 'folder' ? [UPLOAD_PACK] : []), '--', from, '+refs/heads/*:refs/heads/*'], this.bare(project, options));
    } catch (err) { throw explain(err, origin); }
  }
  /**
   * Where each agent has a system user of its own, it may pass through to its own folder and see nothing else: not the
   * mirror, which holds everybody's commits, and no names of other folders. Set each time, for folders made before this was so.
   */
  async #keepPrivate(projectId: string): Promise<void> {
    const { base, bare, work, state, tmp } = this.paths(projectId);
    for (const [dir, mode] of [[base, 0o711], [bare, 0o700], [state, 0o700], [work, 0o711], [tmp, 0o711]] as const) {
      await mkdir(dir, { recursive: true, mode });
      if (process.platform !== 'win32') await chmod(dir, mode);
    }
  }
  async #format(folder: Folder): Promise<string> { return (await this.git.run(['rev-parse', '--show-object-format'], { gitDir: folder.gitDir })).trim(); }
  async #remoteFormat(origin: Extract<Origin, { kind: 'remote' }>): Promise<string> {
    try {
      const out = await this.git.run(['ls-remote', '--', origin.url, 'HEAD'], { ...origin.options, timeoutMs: 60_000 });
      return out.split('\t')[0]!.length === 64 ? 'sha256' : 'sha1';
    } catch (err) { throw explain(err, origin); }
  }

  /** The commit a branch is at in the mirror, or null. */
  async tip(project: Pick<Project, 'id'>, branch: string): Promise<string | null> {
    return (await this.git.raw(['rev-parse', '--verify', '--quiet', `${branchRef(branch)}^{commit}`], this.bare(project))).out.trim() || null;
  }
  async needTip(project: Project, branch: string): Promise<string> {
    const sha = await this.tip(project, branch);
    if (sha) return sha;
    const heads = (await this.git.run(['for-each-ref', '--count=6', '--format=%(refname:lstrip=2)', 'refs/heads/'], this.bare(project))).split('\n').filter(Boolean);
    throw new Refused(409, heads.length ? `${project.name} has no branch called ${branch}. It has ${some(heads, 5)}.` : `${project.name} has no commits yet. Make a first commit, then try again.`);
  }
  async has(project: Pick<Project, 'id'>, sha: string): Promise<boolean> {
    return isSha(sha) && (await this.#fact(project, `has ${sha}`, async () => ((await this.git.yes(['cat-file', '-e', `${sha}^{commit}`], this.bare(project))) ? 'yes' : null))) !== null;
  }
  /** A commit counts as its own ancestor. */
  async isAncestor(project: Pick<Project, 'id'>, older: string, newer: string): Promise<boolean> {
    if (!isSha(older) || !isSha(newer)) return false;
    if (older === newer) return this.has(project, older);
    return (await this.#fact(project, `in ${older} ${newer}`, async () => ((await this.git.yes(['merge-base', '--is-ancestor', older, newer], this.bare(project))) ? 'yes' : null))) !== null;
  }
  async treeOf(project: Pick<Project, 'id'>, sha: string): Promise<string> {
    return (await this.#fact(project, `tree ${sha}`, async () => (await this.git.run(['rev-parse', '--verify', `${sha}^{tree}`], this.bare(project))).trim()))!;
  }
  async setRef(project: Pick<Project, 'id'>, ref: string, sha: string): Promise<void> { await this.git.run(['update-ref', ref, sha], this.bare(project)); }

  /**
   * Copies commits from the mirror into another repository's object folder, as a pack that git checks on the way in.
   * Runs with the mirror's settings, so nothing in the other repository's config is read. Returns the pack's name.
   */
  async give(project: Pick<Project, 'id'>, want: string, have: string[], objects: string): Promise<string> {
    const out = await this.git.pipe({ args: ['pack-objects', '--revs', '--stdout', '--quiet'], o: this.bare(project, { input: `${want}\n${have.map((h) => `^${h}\n`).join('')}` }) },
      { args: ['index-pack', '--stdin'], o: this.bare(project, { objects }) });
    return `pack-${out.trim().split('\t').at(-1)}.pack`;
  }
}

/** Deletes a folder. Links inside it are removed, never followed. */
export async function removeFolder(path: string): Promise<void> { await rm(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); }

/** Virus scanners on Windows hold new files open for a moment, and a rename fails until they let go. */
export async function move(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); } catch (err) {
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      await new Promise((done) => setTimeout(done, 50 * 2 ** Math.min(attempt, 4)));
    }
  }
}

const lastLine = (text: string): string => text.split('\n').map((l) => l.replace(/^(fatal|error|remote): */i, '').trim()).filter(Boolean).at(-1) ?? '';

/** What went wrong with a remote, in words a person can act on. */
export function trouble(stderr: string, host: string, signedIn: boolean): { reason: 'offline' | 'rejected'; detail: string } {
  if (/could not resolve host|failed to connect|couldn't connect|connection (timed out|refused|reset)|network is unreachable|timed out|took too long|early eof|unexpected disconnect|remote end hung up|HTTP 5\d\d|returned error: 5\d\d|temporary failure/i.test(stderr))
    return { reason: 'offline', detail: `Crewline couldn't reach ${host}. It will work again when the connection does.` };
  if (/host key verification failed/i.test(stderr)) return { reason: 'rejected', detail: `This computer hasn't connected to ${host} over ssh before. Connect to it once in a terminal, or use the https address.` };
  if (/authentication failed|could not read username|permission denied|access denied|returned error: 40[13]|HTTP 40[13]|write access|not authorized/i.test(stderr))
    return { reason: 'rejected', detail: signedIn ? `${host} didn't accept the token. Check that it hasn't expired and may read and write this repository.` : `${host} wants you to sign in, or has no such repository. Check the address, and add a token under Keys if it is private.` };
  if (/not found|returned error: 404|does not appear to be a git repository|does not exist/i.test(stderr))
    return { reason: 'rejected', detail: signedIn ? `${host} says that repository doesn't exist, or the token can't see it.` : `${host} says that repository doesn't exist, or it's private. Add a token under Keys if it's private.` };
  return { reason: 'rejected', detail: `${host} said no: ${lastLine(stderr).slice(0, 300) || 'it gave no reason'}` };
}

function explain(err: unknown, origin: Origin): unknown {
  if (!(err instanceof GitError)) return err;
  if (origin.kind === 'remote') return new Refused(409, trouble(err.stderr, origin.address.host, origin.signedIn).detail);
  if (/missing|promisor|lazy|could not fetch|bad object/i.test(err.stderr)) return new Refused(409, 'Some of the history in that folder is missing or was never downloaded. Fetch it in full with Git, then try again.');
  return new Refused(409, `Git couldn't read ${origin.folder.path}: ${lastLine(err.stderr).slice(0, 300)}`);
}
