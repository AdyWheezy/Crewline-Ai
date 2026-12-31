import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { isSha, validBranch } from './names.ts';

/**
 * Reads an agent's .git folder as plain data. Git itself is never run there: its config, hooks and links are the
 * agent's to write, and git has many ways to turn config into a running program.
 */

const NO_FOLLOW = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
const isFolder = async (path: string): Promise<boolean> => { try { return (await lstat(path)).isDirectory(); } catch { return false; } };

async function readPlain(path: string, max: number): Promise<string | null> {
  try {
    const info = await lstat(path);
    return info.isFile() && info.size <= max ? await readFile(path, { encoding: 'utf8', flag: constants.O_RDONLY | NO_FOLLOW }) : null;
  } catch { return null; }
}

/** What the folder has checked out: a branch or a bare commit. Null when it can't be read, which means the folder is damaged. */
export async function readHead(worktree: string): Promise<{ sha: string; branch: string | null } | null> {
  const git = join(worktree, '.git');
  if (!(await isFolder(git))) return null;
  const head = (await readPlain(join(git, 'HEAD'), 4096))?.trim();
  if (!head) return null;
  if (isSha(head)) return { sha: head, branch: null };
  const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
  if (!branch || !validBranch(branch)) return null;
  const loose = (await readPlain(join(git, 'refs', 'heads', ...branch.split('/')), 4096))?.trim();
  if (loose && isSha(loose)) return { sha: loose, branch };
  const packed = await readPlain(join(git, 'packed-refs'), 64 * 1024 * 1024);
  const line = packed?.split('\n').find((l) => l.endsWith(` refs/heads/${branch}`));
  const sha = line?.split(' ')[0];
  return sha && isSha(sha) ? { sha, branch } : null;
}

export const packsIn = async (worktree: string): Promise<string[]> => (await readdir(join(worktree, '.git', 'objects', 'pack')).catch(() => [])).filter((n) => /^pack-[0-9a-f]+\.pack$/.test(n));

const MOST_BYTES = 2 * 1024 ** 3;
export class TooMuch extends Error {}

/**
 * Copies the git objects an agent made into a folder of ours, by name and without following links. After that the agent
 * can't change what we are about to check. `known` packs came from us, so they are skipped.
 */
export async function copyObjects(worktree: string, to: string, known: string[]): Promise<void> {
  const from = join(worktree, '.git', 'objects'), jobs: [string, string][] = [];
  if (!(await isFolder(join(worktree, '.git'))) || !(await isFolder(from))) throw new Error('The object folder is missing.');
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (/^[0-9a-f]{2}$/.test(entry.name)) {
      const names = (await readdir(join(from, entry.name))).filter((n) => /^(?:[0-9a-f]{38}|[0-9a-f]{62})$/.test(n));
      if (names.length) await mkdir(join(to, entry.name), { recursive: true });
      for (const n of names) jobs.push([join(from, entry.name, n), join(to, entry.name, n)]);
    } else if (entry.name === 'pack') {
      await mkdir(join(to, 'pack'), { recursive: true });
      const skip = new Set(known.map((n) => n.replace(/\.pack$/, '')));
      // The .idx last: git only looks at a pack once it sees one.
      const names = (await readdir(join(from, 'pack'))).filter((n) => /^pack-[0-9a-f]+\.(?:pack|idx)$/.test(n) && !skip.has(n.replace(/\.\w+$/, ''))).sort().reverse();
      for (const n of names) jobs.push([join(from, 'pack', n), join(to, 'pack', n)]);
    }
  }
  let bytes = 0;
  const next = async (): Promise<void> => {
    for (let job = jobs.pop(); job; job = jobs.pop()) {
      const source = await open(job[0], constants.O_RDONLY | NO_FOLLOW).catch(() => null);
      if (!source) continue;
      try {
        const info = await source.stat();
        if (!info.isFile()) continue;
        if ((bytes += info.size) > MOST_BYTES) throw new TooMuch('There is more than 2 GB of new data.');
        const target = await open(job[1], 'wx');
        await pipeline(source.createReadStream({ autoClose: false, end: Math.max(0, info.size - 1) }), target.createWriteStream());
      } finally { await source.close(); }
    }
  };
  await Promise.all(Array.from({ length: 16 }, next));
}
