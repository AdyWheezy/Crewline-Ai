import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { Refused } from '../ports.ts';
import { split0 } from './names.ts';
import { slashes, type Config, type Git, type GitOptions } from './run.ts';

/** A repository in a folder the person chose. It is theirs: we read it, and move one branch when they say so. */
export interface Folder {
  path: string;
  /** The top of the working folder, or null for a bare repository. */
  top: string | null;
  /** Differs from `commonDir` when the folder is a linked worktree. */
  gitDir: string; commonDir: string;
}

/** Full paths on this machine only. On Windows a network path would sign in to that server with the person's account. */
export function localPath(input: string): string {
  const text = input.trim().replace(/^~(?=$|[\\/])/, homedir());
  if (process.platform === 'win32' && /^[\\/]{2}/.test(text)) throw new Refused(400, 'Pick a folder on this computer. Network folders don\'t work.');
  if (!isAbsolute(text) || text.includes('\0')) throw new Refused(400, 'Give the whole path to the folder.');
  return resolve(text);
}

export async function locate(git: Git, input: string): Promise<Folder> {
  const path = localPath(input);
  if (!existsSync(path)) throw new Refused(404, `The folder ${path} isn't there.`);
  const r = await git.raw(['rev-parse', '--path-format=absolute', '--is-bare-repository', '--git-dir', '--git-common-dir', '--show-toplevel'], { at: path });
  // A bare repository has no top: git then prints the rest and complains.
  const [bare, gitDir, commonDir, top] = r.out.split('\n');
  if (!gitDir || !commonDir || (bare !== 'true' && !top)) throw new Refused(422, `${path} isn't a Git repository. Run "git init" there and make a first commit, then try again.`);
  return { path, top: bare === 'true' ? null : resolve(top!), gitDir: resolve(gitDir), commonDir: resolve(commonDir) };
}

/** One value from the repository's own config. Reading config runs nothing. */
export async function setting(git: Git, folder: Folder, key: string): Promise<string | null> {
  const r = await git.raw(['config', '--local', '--null', '--get', key], { gitDir: folder.commonDir });
  return r.code === 0 ? r.out.replace(/\0$/, '') || null : null;
}

const HARMLESS = ['core.autocrlf', 'core.eol', 'core.filemode', 'core.symlinks', 'core.ignorecase', 'core.precomposeunicode'];
export interface Habits {
  /** How this person likes files written: line endings, links, the executable bit. Nothing here can run a program. */
  config: Config;
  sparse: boolean; splitIndex: boolean;
  /** Names of filters that would run a program, such as lfs. */
  filters: Set<string>;
}
/** Reads the person's settings, their own and the repository's, and keeps only the ones that are plain data. */
export async function habits(git: Git, folder: Folder): Promise<Habits> {
  const r = await git.raw(['config', '--null', '--get-regexp', '^(core\\.|filter\\.)'], { gitDir: folder.gitDir, personal: true });
  const found = new Map(split0(r.out).map((line): [string, string] => { const at = line.indexOf('\n'); return at < 0 ? [line, 'true'] : [line.slice(0, at), line.slice(at + 1)]; }));
  const on = (key: string): boolean => /^(true|yes|on|1)$/i.test(found.get(key) ?? '');
  const config: Config = HARMLESS.flatMap((k) => (found.has(k) ? [[k, found.get(k)!]] : [])) as Config;
  if (!found.has('core.autocrlf')) config.push(['core.autocrlf', 'false']);
  if (!found.has('core.eol')) config.push(['core.eol', 'native']);
  const attributes = join(folder.commonDir, 'info', 'attributes');
  if (existsSync(attributes)) config.push(['core.attributesFile', slashes(attributes)]);
  const filters = new Set([...found.keys()].map((k) => /^filter\.(.+)\.(?:clean|smudge|process)$/s.exec(k)?.[1]).filter((n) => n !== undefined));
  return { config, sparse: on('core.sparsecheckout'), splitIndex: on('core.splitindex'), filters };
}

/**
 * Looks at a working folder through a git folder of ours, with the person's index. The folder's own config, hooks and
 * filters are then never read, so nothing in it can make git run a program.
 */
export function view(gitDir: string, folder: { top: string | null; gitDir: string; commonDir: string }, h: Pick<Habits, 'config'>, index = join(folder.gitDir, 'index')): GitOptions {
  return { gitDir, workTree: folder.top!, index, alternates: [join(folder.commonDir, 'objects')], config: h.config };
}

/**
 * People tell Git not to look at a file they keep their own settings in. In a copy of their index such files become ordinary
 * ones for a moment, so that changes in them are seen like any other. `again` marks them as they were.
 */
export async function unmark(git: Git, at: GitOptions, paths: string[]): Promise<{ /** With the command that unmarks it for good. */ marked: Map<string, string>; again(): Promise<void> }> {
  const wanted = new Set(paths), quiet: string[] = [], skipped: string[] = [];
  const each = async (names: string[], ...flags: string[]): Promise<void> => { for (const flag of names.length ? flags : []) await git.run(['update-index', flag, '-z', '--stdin'], { ...at, input: `${names.join('\0')}\0` }); };
  for (const l of split0(await git.run(['ls-files', '-v', '-z'], at))) {
    const tag = l[0]!, path = l.slice(2);
    if (!wanted.has(path)) continue;
    if (tag !== tag.toUpperCase()) quiet.push(path);
    if (tag.toUpperCase() === 'S') skipped.push(path);
  }
  const marked = new Map([...quiet.map((p): [string, string] => [p, 'git update-index --no-assume-unchanged']), ...skipped.map((p): [string, string] => [p, 'git update-index --no-skip-worktree'])]);
  await each(quiet, '--no-assume-unchanged');
  await each(skipped, '--no-skip-worktree');
  return { marked, async again() {
    if (!marked.size) return;
    const left = new Set(split0(await git.run(['ls-files', '-z'], at)));
    await each(quiet.filter((p) => left.has(p)), '--assume-unchanged');
    await each(skipped.filter((p) => left.has(p)), '--skip-worktree');
  } };
}

export interface LinkedWorktree { path: string; branch: string | null; gone: boolean }
export async function worktrees(git: Git, folder: Folder): Promise<LinkedWorktree[]> {
  const out = await git.run(['worktree', 'list', '--porcelain', '-z'], { gitDir: folder.commonDir });
  return out.split('\0\0').filter(Boolean).flatMap((block) => {
    const lines = block.split('\0').filter(Boolean), get = (k: string) => lines.find((l) => l === k || l.startsWith(`${k} `))?.slice(k.length + 1);
    if (lines.includes('bare')) return [];
    return [{ path: get('worktree') ?? '', branch: get('branch') ?? null, gone: lines.some((l) => l.startsWith('prunable')) }];
  });
}
