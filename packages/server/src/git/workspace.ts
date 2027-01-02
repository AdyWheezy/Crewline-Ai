import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Project } from '@crewline/protocol';
import { Refused, type Worktree } from '../ports.ts';
import { TooMuch, copyObjects, packsIn, readHead } from './carry.ts';
import { UPLOAD_PACK, move, removeFolder, type Mirrors } from './mirror.ts';
import { branchRef, crewRef, isSha, safeId, split0 } from './names.ts';
import { AUTOCRLF, GitError, slashes, type Config, type GitOptions } from './run.ts';

/** What the server remembers about an agent's folder. Kept outside that folder, so the agent can't rewrite it. */
interface Known {
  attemptId: string; branch: string; baseSha: string;
  /** Every version of the project's branch the agent has been given, oldest first. */
  bases: string[]; baseName: string;
  /** Commits that were put in the folder by us, so they never need to come back. */
  given: string[];
  /** What this disk can do, as git found out when it made the folder. */
  probe: Config;
  packs: string[]; refs: string[];
  last: { tree: string; head: string } | null;
  removedAt: string | null;
}
export interface Scan { tree: string; nested: string[]; skipped: string[] }

/** Never worth saving or complaining about. Also written to the agent's own ignore list, so both sides agree. */
const JUNK = ['node_modules/', '.venv/', '__pycache__/', '.DS_Store', 'Thumbs.db'];
const HUGE = 100 * 1024 * 1024;
const DEVICE = /(^|\/)(con|prn|aux|nul|com\d|lpt\d)(\.[^/]*)?(\/|$)/i;

/**
 * Each agent gets a repository of its own, not a linked git worktree. A linked worktree shares its config, hooks,
 * refs and objects with the original: the agent could move any branch, or leave a hook or setting behind that runs as
 * the server. A shared or hard-linked object store would let it damage the mirror. So the folder holds a full copy of
 * just the history it needs, knows no remote, and work comes back as objects that are copied out, checked and re-hashed.
 */
export class Workspaces {
  readonly #m: Mirrors;
  constructor(mirrors: Mirrors) { this.#m = mirrors; }

  /** One thing at a time in one folder: they share an index and a record. */
  alone<T>(folder: string, work: () => Promise<T>): Promise<T> { return this.#m.exclusive(`folder:${basename(folder)}`, work); }

  async create(project: Project, o: { attemptId: string; branch: string; from: string; base?: string }): Promise<Worktree> {
    const { work } = this.#m.paths(project.id), path = join(work, safeId(o.attemptId));
    branchRef(o.branch);
    if (!isSha(o.from)) throw new Error('A worktree starts from an exact commit.');
    if (!(await this.#m.has(project, o.from))) await this.#m.refresh(project);
    if (!(await this.#m.has(project, o.from))) throw new Refused(409, 'The commit this work starts from no longer exists in the project.');
    const had = await this.#read(project, o.attemptId);
    if (had && !had.removedAt && existsSync(path)) return this.#update(project, path, had, o.from);
    if (existsSync(path)) await rename(path, `${path}.aside-${Date.now()}`);
    // A folder that was lost starts again from the work handed in last. What that work is measured against stays the same.
    const bases = had?.bases.length ? had.bases : [o.base ?? o.from], base = bases.at(-1)!, refs = had?.refs ?? [`refs/crewline/base/${o.attemptId}/1`];
    if (!had) await this.#m.setRef(project, refs[0]!, base);
    const baseName = had?.baseName ?? await this.#nameFor(project, base), making = join(work, `.new-${randomUUID().slice(0, 8)}`);
    try {
      const probe = await this.#build(project, making, { sha: o.from, branch: o.branch, base: { name: baseName, sha: base } });
      await this.#write(project, { attemptId: o.attemptId, branch: o.branch, baseSha: bases[0]!, bases, baseName, given: [o.from, base], probe, packs: await packsIn(making), refs, last: null, removedAt: null });
      await rm(this.#index(project, o.attemptId), { force: true });
      await move(making, path);
    } catch (err) { await removeFolder(making).catch(() => {}); throw err; }
    return { path, branch: o.branch, baseSha: bases[0]! };
  }

  /** The folder is there already: keep the work, and bring in the newest version of the branch it will merge into. */
  async #update(project: Project, path: string, known: Known, from: string): Promise<Worktree> {
    const git = join(path, '.git'), head = await readHead(path);
    await unlock(git);
    if (head && !known.bases.includes(from) && (await this.#m.git.run(['for-each-ref', '--contains', from, '--count=1', 'refs/heads/'], this.#m.bare(project)))) {
      for (const part of [git, join(git, 'objects'), join(git, 'objects', 'pack'), join(git, 'refs'), join(git, 'refs', 'heads')])
        if (!(await lstat(part)).isDirectory()) throw new Refused(409, 'The Git data in the agent\'s folder is damaged.');
      const ref = `refs/crewline/base/${known.attemptId}/${known.bases.length + 1}`;
      await this.#m.setRef(project, ref, from);
      const pack = (await this.#m.isAncestor(project, from, known.bases.at(-1)!)) ? [] : [await this.#m.give(project, from, known.given, join(git, 'objects'))];
      if (head.branch !== known.baseName) await putRef(git, known.baseName, from);
      await this.#write(project, { ...known, bases: [...known.bases, from], given: [...known.given, from], packs: [...known.packs, ...pack], refs: [...known.refs, ref] });
    }
    return { path, branch: known.branch, baseSha: known.baseSha };
  }

  async unlock(project: Project, worktree: string): Promise<void> { await this.#find(project, worktree); await unlock(join(worktree, '.git')); }

  /** The branch a commit is the tip of, so the agent finds its base under a familiar name. */
  async #nameFor(project: Project, sha: string): Promise<string> {
    const names = (await this.#m.git.run(['for-each-ref', '--points-at', sha, '--format=%(refname:lstrip=2)', 'refs/heads/'], this.#m.bare(project))).split('\n').filter(Boolean);
    return names.includes(project.defaultBranch) ? project.defaultBranch : names[0] ?? project.defaultBranch;
  }

  /** A new repository holding one line of history from the mirror, with no remote and no templates. Returns what the disk supports. */
  async #build(project: Project, dir: string, o: { sha: string; branch: string | null; base?: { name: string; sha: string }; depth?: number; files?: boolean }): Promise<Config> {
    const { git } = this.#m, bare = slashes(this.#m.paths(project.id).bare), config = join(dir, '.git', 'config');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await git.run(['init', '--quiet', '--template=', '-b', o.branch ?? 'checkout', `--object-format=${o.sha.length === 64 ? 'sha256' : 'sha1'}`, slashes(dir)]);
    const made = await readFile(config, 'utf8');
    const probe = ['filemode', 'symlinks', 'ignorecase', 'precomposeunicode'].flatMap((k) => { const v = new RegExp(`^\\s*${k} = (\\w+)`, 'm').exec(made)?.[1]; return v ? [[`core.${k}`, v]] : []; }) as Config;
    if (!probe.some(([k]) => k === 'core.symlinks')) probe.push(['core.symlinks', 'true']);
    // The empty helper keeps git from offering the agent a password saved on this computer.
    await appendFile(config, `\tautocrlf = ${AUTOCRLF}\n\teol = lf\n\tsafecrlf = false\n${process.platform === 'win32' ? '\tlongpaths = true\n' : ''}[user]\n\tname = Crewline agent\n\temail = agent@localhost\n` +
      '[credential]\n\thelper =\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n[commit]\n\tgpgSign = false\n[tag]\n\tgpgSign = false\n');
    await mkdir(join(dir, '.git', 'info'), { recursive: true });
    await writeFile(join(dir, '.git', 'info', 'exclude'), `${JUNK.join('\n')}\n`);
    const refs = o.branch === null ? [o.sha] : [`${o.sha}:refs/heads/${o.branch}`, ...(o.base && o.base.name !== o.branch ? [`${o.base.sha}:refs/heads/${o.base.name}`] : [])];
    const at: GitOptions = { gitDir: join(dir, '.git'), workTree: dir, config: probe };
    await git.run(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--update-shallow', '--update-head-ok', ...(o.depth ? [`--depth=${o.depth}`] : []), UPLOAD_PACK, '--', bare, ...refs], at);
    if (o.branch === null) await git.run(['update-ref', '--no-deref', 'HEAD', o.sha], at);
    if (o.files !== false) await git.run(['reset', '--hard', '--quiet'], at);
    return probe;
  }

  async checkout(project: Project, sha: string, label: string): Promise<{ path: string; dispose(): Promise<void> }> {
    if (!(await this.#m.has(project, sha))) throw new Refused(409, 'That commit no longer exists in the project.');
    const path = join(this.#m.paths(project.id).tmp, `${label.replace(/[^\w-]+/g, '-').slice(0, 30)}-${randomUUID().slice(0, 8)}`);
    // Some history, because tools ask for it, but not all of it: this happens for every check.
    try { await this.#build(project, path, { sha, branch: null, depth: 50 }); } catch (err) { await removeFolder(path).catch(() => {}); throw err; }
    return { path, dispose: () => removeFolder(path) };
  }

  // ---- bringing work back

  /** Copies the agent's commits into the mirror. Git re-hashes and checks every object, so a forged one can't get in. */
  async bring(project: Project, worktree: string): Promise<{ known: Known; head: string }> {
    const known = await this.#find(project, worktree), head = await readHead(worktree);
    if (!head) throw new Damaged('The Git data in this folder can\'t be read.');
    if (await this.#whole(project, head.sha, known.given)) return { known, head: head.sha };
    const temp = await this.#m.temp(project.id);
    try {
      await copyObjects(worktree, temp.path, known.packs);
      const from = this.#m.bare(project, { alternates: [temp.path] });
      await this.#m.git.pipe({ args: ['pack-objects', '--revs', '--stdout', '--quiet'], o: { ...from, input: `${head.sha}^{commit}\n${known.given.map((b) => `^${b}\n`).join('')}` } },
        { args: ['index-pack', '--stdin', '--strict'], o: this.#m.bare(project) });
    } catch (err) {
      if (err instanceof TooMuch) throw new Damaged(`${err.message} Crewline can't take that in. Take large files out of the commits.`);
      if (!(err instanceof GitError)) throw err;
      const why = /error: object [0-9a-f]+: (\w+): ([^\n]+)/.exec(err.stderr);
      throw new Damaged(why ? `Git refused this work because it isn't safe: something in it ${why[2]}.` : 'Some of the commits in this folder are damaged or missing.');
    } finally { await temp.dispose().catch(() => {}); }
    if (!(await this.#whole(project, head.sha, known.given))) throw new Damaged('Some of the commits in this folder are missing.');
    return { known, head: head.sha };
  }
  /** Whether the mirror has a commit and everything it needs. */
  async #whole(project: Project, sha: string, given: string[]): Promise<boolean> {
    return (await this.#m.has(project, sha)) && this.#m.git.yes(['rev-list', '--objects', '--quiet', sha, '--not', ...given], this.#m.bare(project));
  }

  /** Keeps a commit from being cleaned up while the attempt is remembered. */
  async keep(project: Project, attemptId: string, ref: string, sha: string): Promise<void> {
    await this.#m.setRef(project, ref, sha);
    const known = await this.#read(project, attemptId);
    if (known && !known.refs.includes(ref)) await this.#write(project, { ...known, refs: [...known.refs, ref] });
  }

  async startOf(project: Project, worktree: string): Promise<string> { return (await this.#find(project, worktree)).baseSha; }

  #view(project: Project, known: Known, worktree: string): GitOptions {
    return this.#m.bare(project, { workTree: worktree, index: this.#index(project, known.attemptId), config: known.probe });
  }

  /**
   * Turns the files in the folder into a tree, using an index and a git folder of ours. The agent's own index, branch
   * and config are neither read nor touched. Nested repositories are left out: looking inside one would read its config.
   */
  async scan(project: Project, known: Known, worktree: string, head: string): Promise<Scan> {
    const { git } = this.#m, at = this.#view(project, known, worktree);
    if (!(await lstat(worktree)).isDirectory()) throw new Damaged('The folder has been replaced by something else.');
    await git.run(['read-tree', '--reset', head], at);
    await git.raw(['update-index', '-q', '--refresh', '--ignore-submodules'], at);
    const exclude = join(worktree, '.git', 'info', 'exclude'), own = await lstat(exclude).then((s) => s.isFile() && s.size < 256 * 1024, () => false);
    const [raw, others] = (await Promise.all([git.run(['diff-files', '--raw', '-z', '--no-renames', '--ignore-submodules=all'], at), git.run(['ls-files', '--others', '-z', '--exclude-standard', ...JUNK.map((j) => `--exclude=${j}`), ...(own ? [`--exclude-from=${slashes(exclude)}`] : [])], at)])).map(split0) as [string[], string[]];
    const changed: string[] = [], nested: string[] = [], skipped: string[] = [], add: string[] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) if (!raw[i]!.startsWith(':160000')) changed.push(raw[i + 1]!);
    for (const path of others) {
      if (path.endsWith('/')) nested.push(path);
      else if (process.platform === 'win32' && DEVICE.test(path)) continue;
      else if (((await lstat(join(worktree, path)).catch(() => null))?.size ?? 0) > HUGE) skipped.push(path);
      else add.push(path);
    }
    const paths = [...changed, ...add];
    if (paths.length) await git.run(['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], { ...at, input: `${paths.join('\0')}\0` });
    return { tree: (await git.run(['write-tree'], at)).trim(), nested, skipped };
  }

  async snapshot(project: Project, worktree: string, ref: string): Promise<string | null> {
    const known = await this.#find(project, worktree), name = crewRef(ref);
    // When the agent has broken its .git, its files are still worth saving on top of the last commit we know.
    const head = await this.bring(project, worktree).then((b) => b.head, (err: unknown) => { if (err instanceof Damaged) return known.last?.head ?? known.baseSha; throw err; });
    const { tree } = await this.scan(project, known, worktree, head);
    const last = known.last ?? { tree: await this.#m.treeOf(project, known.baseSha), head: known.baseSha };
    if (last.tree === tree && last.head === head) return null;
    const sha = (await this.#m.git.run(['commit-tree', tree, '-p', head, '-m', 'Snapshot'], this.#m.bare(project))).trim();
    await this.#m.setRef(project, name, sha);
    const now = (await this.#read(project, known.attemptId)) ?? known;
    await this.#write(project, { ...now, last: { tree, head }, refs: [...new Set([...now.refs, name])] });
    return tree;
  }

  /** Puts the files and the branch back as they were. Ignored files and very large ones are left alone. */
  async restore(project: Project, worktree: string, ref: string): Promise<void> {
    const known = await this.#find(project, worktree), bare = this.#m.bare(project), name = crewRef(ref);
    const [sha, head] = (await this.#m.git.run(['rev-parse', `${name}^{commit}`, `${name}^1`], bare)).trim().split('\n') as [string, string];
    const tree = await this.#m.treeOf(project, sha);
    await mkdir(worktree, { recursive: true });
    const now = await this.bring(project, worktree).catch((err: unknown) => { if (err instanceof Damaged) return null; throw err; });
    if (now) await this.keep(project, known.attemptId, `refs/crewline/kept/${now.head}`, now.head);
    if (now?.head !== head) {
      const temp = await this.#m.temp(project.id), fresh = join(temp.path, 'fresh');
      try {
        await this.#build(project, fresh, { sha: head, branch: known.branch, base: { name: known.baseName, sha: known.bases.at(-1)! }, files: false });
        await this.#m.git.run(['read-tree', head], { gitDir: join(fresh, '.git'), workTree: fresh });
        await removeFolder(join(worktree, '.git'));
        await move(join(fresh, '.git'), join(worktree, '.git'));
      } finally { await temp.dispose().catch(() => {}); }
    } else await unlock(join(worktree, '.git'));
    await this.scan(project, known, worktree, head);
    await this.#m.git.run(['read-tree', '--reset', '-u', tree], this.#view(project, known, worktree));
    const latest = (await this.#read(project, known.attemptId)) ?? known;
    await this.#write(project, { ...latest, last: { tree, head }, ...(now?.head === head ? {} : { packs: await packsIn(worktree), given: [head, known.bases.at(-1)!] }) });
  }

  // ---- clearing up

  async remove(project: Project, path: string): Promise<void> {
    const known = await this.#find(project, path).catch(() => null), { work } = this.#m.paths(project.id);
    if (resolve(dirname(path)) !== resolve(work)) throw new Error('Refusing to delete a folder Crewline didn\'t make.');
    await removeFolder(path);
    if (!known) return;
    await rm(this.#index(project, known.attemptId), { force: true });
    await this.#write(project, { ...known, removedAt: known.removedAt ?? new Date().toISOString() });
  }

  /** Forgets attempts whose folder was removed more than `days` ago, and leftovers from anything that was interrupted. */
  async prune(project: Project, days: number): Promise<number> {
    const { state, tmp, work } = this.#m.paths(project.id), before = Date.now() - days * 86_400_000;
    let gone = 0;
    for (const file of await readdir(state).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const known = await this.#read(project, file.slice(0, -5));
      if (!known?.removedAt || Date.parse(known.removedAt) > before) continue;
      await this.#m.git.run(['update-ref', '--stdin'], this.#m.bare(project, { input: known.refs.map((r) => `delete ${r}\n`).join('') }));
      await rm(join(state, file), { force: true });
      gone++;
    }
    for (const [folder, match] of [[tmp, /./], [work, /^\.new-/]] as const) for (const name of await readdir(folder).catch(() => [])) {
      const path = join(folder, name), made = (await stat(path).catch(() => null))?.mtimeMs ?? Date.now();
      if (match.test(name) && Date.now() - made > 86_400_000) await removeFolder(path).catch(() => {});
    }
    return gone;
  }

  // ---- what we know

  #index(project: Project, attemptId: string): string { return join(this.#m.paths(project.id).state, `${safeId(attemptId)}.index`); }
  async #read(project: Project, attemptId: string): Promise<Known | null> {
    try { return JSON.parse(await readFile(join(this.#m.paths(project.id).state, `${safeId(attemptId)}.json`), 'utf8')) as Known; } catch { return null; }
  }
  async #write(project: Project, known: Known): Promise<void> {
    const { state } = this.#m.paths(project.id), file = join(state, `${known.attemptId}.json`);
    await mkdir(state, { recursive: true, mode: 0o700 });
    await writeFile(`${file}.new`, JSON.stringify(known));
    await move(`${file}.new`, file);
  }
  async #find(project: Project, worktree: string): Promise<Known> {
    const known = resolve(dirname(worktree)) === resolve(this.#m.paths(project.id).work) ? await this.#read(project, basename(worktree)) : null;
    if (!known) throw new Refused(404, 'Crewline doesn\'t know that work folder.');
    return known;
  }
}

/** The agent's folder can't be trusted to hold what it says. The message is written for the agent. */
export class Damaged extends Error { constructor(message: string) { super(message); this.name = 'Damaged'; } }
export type { Known };

const isFolder = (path: string): Promise<boolean> => lstat(path).then((s) => s.isDirectory(), () => false);
/** Removes the locks of a git that was ended halfway. Only while no agent works in the folder. No branch can have a name that ends like this. */
async function unlock(gitDir: string): Promise<void> {
  const clear = async (dir: string, deeper: boolean): Promise<void> => {
    // Never through a link: it could lead to locks that somebody else is using. Node's own recursion follows some of them.
    if (!(await isFolder(dir))) return;
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      if (deeper && await isFolder(path)) await clear(path, true);
      else if (name.endsWith('.lock')) await rm(path, { force: true }).catch(() => {});
    }
  };
  await clear(gitDir, false);
  await clear(join(gitDir, 'refs'), true);
}

/** Writes a branch into a repository we may not run git in. */
async function putRef(gitDir: string, branch: string, sha: string): Promise<void> {
  branchRef(branch);
  const parts = branch.split('/'), file = join(gitDir, 'refs', 'heads', ...parts);
  for (let i = 1; i < parts.length; i++) {
    const dir = join(gitDir, 'refs', 'heads', ...parts.slice(0, i));
    if (existsSync(dir) && !(await isFolder(dir))) throw new Refused(409, 'The Git data in the agent\'s folder is damaged.');
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.lock`, `${sha}\n`, { flag: 'wx' });
  await move(`${file}.lock`, file);
}
