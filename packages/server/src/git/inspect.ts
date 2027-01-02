import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { FolderList, ProjectSuggestion } from '@crewline/protocol';
import { Refused } from '../ports.ts';
import { parseAddress, reach } from './access.ts';
import { copyOfIndex } from './cutOff.ts';
import { habits, localPath, locate, setting, view, type Folder } from './folder.ts';
import { removeFolder, trouble, type Mirrors } from './mirror.ts';
import { isSha, split0 } from './names.ts';
import type { GitOptions } from './run.ts';
import { TELLING, agentConfig, suggest } from './suggest.ts';

const MOST_FILES = 200_000, MOST_BYTES = 512 * 1024;

/** Looks at a repository before it is added. Reads only committed files, because that is all an agent will be given. */
export async function inspect(m: Mirrors, source: string): Promise<ProjectSuggestion> {
  const text = source.trim(), local = /^(~|[A-Za-z]:[\\/]|[\\/])/.test(text);
  const blank: ProjectSuggestion = { ok: false, problem: null, name: '', kind: local ? 'local' : 'remote', defaultBranch: null, setup: null, checks: [], agentConfig: [], dirty: false };
  const scratch = join(m.dataDir, 'git', 'inspect');
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(scratch, 'x-'));
  try { return local ? await inspectFolder(m, text, blank, temp) : await inspectRemote(m, text, blank, temp); } catch (err) {
    if (err instanceof Refused) return { ...blank, problem: err.message };
    throw err;
  } finally { await removeFolder(temp).catch(() => {}); }
}

async function inspectFolder(m: Mirrors, source: string, blank: ProjectSuggestion, temp: string): Promise<ProjectSuggestion> {
  const path = localPath(source), inside = relative(m.dataDir, path);
  const out = { ...blank, name: basename(path) || path }, no = (problem: string): ProjectSuggestion => ({ ...out, problem });
  if (!inside.startsWith('..') && !isAbsolute(inside)) return no('That folder belongs to Crewline itself. Pick another one.');
  if (existsSync(path) && !(await stat(path)).isDirectory()) return no('That is a file. Pick the folder it is in.');
  const folder = await locate(m.git, path), at: GitOptions = { gitDir: folder.gitDir };
  if (folder.top && !(await sameFolder(folder.top, path))) return no(`That folder is part of the repository at ${folder.top}. Add that one instead.`);
  const branch = await mainBranch(m, folder, at);
  if (!branch) return no((await m.git.yes(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], at)) ? 'That repository has commits but no branch. Create one with "git switch -c main", then add it.' : 'That repository has no commits yet. Make a first commit, then add it.');
  const sha = (await m.git.run(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`], at)).trim();
  return { ...out, ok: true, defaultBranch: branch, dirty: await isDirty(m, folder, temp), ...(await look(m, at, sha)) };
}
async function sameFolder(a: string, b: string): Promise<boolean> {
  if (resolve(a).toLowerCase() === resolve(b).toLowerCase()) return true;
  const [x, y] = [await stat(a, { bigint: true }), await stat(b, { bigint: true })];
  return x.ino === y.ino && x.dev === y.dev;
}

/** The branch finished work should go to: what the host calls the default, then the usual names, then whatever is open. */
async function mainBranch(m: Mirrors, folder: Folder, at: GitOptions): Promise<string | null> {
  const heads = (await m.git.run(['for-each-ref', '--format=%(refname:lstrip=2)', '--sort=-committerdate', 'refs/heads/'], at)).split('\n').filter(Boolean);
  const said = async (args: string[]): Promise<string> => (await m.git.raw(args, at)).out.trim();
  const remote = (await said(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])).replace(/^refs\/remotes\/origin\//, '');
  const open = (await said(['symbolic-ref', '--quiet', 'HEAD'])).replace(/^refs\/heads\//, '');
  return [remote, 'main', 'master', await setting(m.git, folder, 'init.defaultBranch') ?? '', open, heads[0] ?? ''].find((b) => b && heads.includes(b)) ?? null;
}

/** Whether there is work that isn't committed. Looks through an empty git folder and a copy of the index, so nothing of theirs is read as settings or written. */
async function isDirty(m: Mirrors, folder: Folder, temp: string): Promise<boolean> {
  if (!folder.top) return false;
  const gitDir = join(temp, 'eye.git'), index = join(temp, 'index');
  try {
    const head = (await m.git.raw(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { gitDir: folder.gitDir })).out.trim();
    await copyOfIndex(join(folder.gitDir, 'index'), index);
    await m.git.run(['init', '--bare', '--quiet', '--template=', `--object-format=${head.length === 64 ? 'sha256' : 'sha1'}`, gitDir]);
    const h = await habits(m.git, folder), at = view(gitDir, folder, h, index);
    await m.git.raw(['update-index', '-q', '--refresh', '--ignore-submodules'], at);
    const edited = split0(await m.git.run(['diff-files', '--name-only', '-z', '--ignore-submodules=all'], at));
    if (isSha(head) && !(await m.git.yes(['diff-index', '--cached', '--quiet', '--ignore-submodules=all', head], at))) return true;
    if (split0(await m.git.run(['ls-files', '--others', '--directory', '--exclude-standard', '-z'], at)).length) return true;
    if (!edited.length || !h.filters.size) return edited.length > 0;
    // Without running their filters, such files always look different. Give them the benefit of the doubt.
    const parts = (await m.git.run(['check-attr', '-z', '--stdin', 'filter'], { ...at, input: `${edited.join('\0')}\0` })).split('\0');
    return edited.some((_, i) => !h.filters.has(parts[i * 3 + 2] ?? ''));
  } catch (err) { m.log('warn', 'Could not tell whether the folder has unsaved work', { error: String(err) }); return false; }
}

async function inspectRemote(m: Mirrors, source: string, blank: ProjectSuggestion, temp: string): Promise<ProjectSuggestion> {
  const address = parseAddress(source), to = reach(address, m.github), out = { ...blank, name: address.name };
  const failed = (stderr: string): ProjectSuggestion => ({ ...out, problem: trouble(stderr, address.host, to.signedIn).detail });
  const refs = await m.git.raw(['ls-remote', '--symref', '--', to.url, 'HEAD', 'refs/heads/*'], { ...to.options, timeoutMs: 45_000 });
  if (refs.code !== 0) return failed(refs.err);
  const heads = [...refs.out.matchAll(/^([0-9a-f]+)\trefs\/heads\/(.+)$/gm)].map((x) => x[2]!), said = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(refs.out)?.[1];
  const branch = [said, 'main', 'master', heads[0]].find((b) => b && heads.includes(b));
  if (!branch) return { ...out, problem: 'That repository has no commits yet. Make a first commit, then add it.' };
  const at: GitOptions = { gitDir: join(temp, 'peek.git'), ...to.options, timeoutMs: 5 * 60_000 }, sha256 = /^[0-9a-f]{64}\t/m.test(refs.out);
  await m.git.run(['init', '--bare', '--quiet', '--template=', `--object-format=${sha256 ? 'sha256' : 'sha1'}`, at.gitDir!]);
  const got = await m.git.raw(['fetch', '--quiet', '--no-tags', '--depth=1', `--filter=blob:limit=${MOST_BYTES}`, '--', to.url, `+refs/heads/${branch}:refs/heads/peek`], at);
  if (got.code !== 0) return failed(got.err);
  return { ...out, ok: true, defaultBranch: branch, ...(await look(m, at, 'refs/heads/peek')) };
}

async function look(m: Mirrors, at: GitOptions, commit: string): Promise<Pick<ProjectSuggestion, 'setup' | 'checks' | 'agentConfig'>> {
  const files = split0(await m.git.run(['ls-tree', '-r', '-z', '--name-only', commit], { ...at, maxBytes: 256 * 1024 * 1024 })).slice(0, MOST_FILES), all = new Set(files);
  const texts = new Map<string, string>();
  for (const path of TELLING.filter((t) => all.has(t))) {
    const r = await m.git.raw(['cat-file', 'blob', `${commit}:${path}`], { ...at, maxBytes: MOST_BYTES }).catch(() => null);
    if (r?.code === 0) texts.set(path, r.out);
  }
  return { ...suggest(all, (path) => texts.get(path) ?? null), agentConfig: agentConfig(files) };
}

/** The folders inside a folder, for picking a repository. On Windows "/" lists the drives. */
export async function folders(path?: string): Promise<FolderList> {
  const windows = process.platform === 'win32';
  if (windows && path === '/') {
    const drives = await Promise.all([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(async (d) => ((await stat(`${d}:\\`).catch(() => null)) ? [{ name: `${d}:`, path: `${d}:\\`, isRepo: false }] : [])));
    return { path: '/', parent: null, folders: drives.flat() };
  }
  const here = path?.trim() ? localPath(path) : homedir();
  const entries = await readdir(here, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    throw new Refused(err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 404 : 403, err.code === 'ENOENT' || err.code === 'ENOTDIR' ? `The folder ${here} isn't there.` : `Crewline isn't allowed to open ${here}.`);
  });
  const names = entries.filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !/^[.$]|^System Volume Information$/.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })).slice(0, 1000);
  const found = await Promise.all(names.map(async (name) => {
    const full = join(here, name);
    return (await stat(full).catch(() => null))?.isDirectory() ? [{ name, path: full, isRepo: existsSync(join(full, '.git')) }] : [];
  }));
  const up = dirname(here);
  return { path: here, parent: up !== here ? up : windows ? '/' : null, folders: found.flat() };
}
