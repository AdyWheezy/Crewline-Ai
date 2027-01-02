import { execFile } from 'node:child_process';
import { mkdir, readdir, readlink, rename, rm, symlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { system32 } from '../launch/table.ts';

const run = (file: string, args: string[]): Promise<number> => new Promise((done) => {
  execFile(file, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err) => done(err ? (typeof err.code === 'number' ? err.code : -1) : 0));
});

/**
 * Copies a folder with the system's own tool: tens of thousands of small files, without tying up the server's few file threads.
 * On disks that can, the copy shares its blocks until one side changes. Never hard links: a check that edits its packages would edit everybody's.
 */
export async function copyFolder(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  if (process.platform === 'win32') {
    // Robocopy says how much it did in its exit code. From 8 on, something went wrong. Junctions are left out and made again by the caller.
    const code = await run(system32('robocopy.exe'), [from, to, '/E', '/XJ', '/MT:16', '/R:2', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP']);
    if (code < 0 || code >= 8) throw new Error(`Couldn't copy ${from}.`);
    return;
  }
  if (process.platform === 'linux' && await run('cp', ['-a', '--reflink=auto', `${from}/.`, to]) === 0) return;
  if (await run('cp', ['-a', `${from}/.`, to]) !== 0) throw new Error(`Couldn't copy ${from}.`);
}

/** Instant on the same disk. A virus scanner can hold a new folder for a moment, so it tries a few times before it copies. */
export async function moveFolder(from: string, to: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    try { await rename(from, to); return; } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
      await new Promise((done) => setTimeout(done, 40 * 2 ** i));
    }
  }
  await copyFolder(from, to);
  await rm(from, { recursive: true, force: true }).catch(() => {});
}

export interface Link { at: string; to: string }
/** Links to the project's own packages. npm puts them straight into node_modules, and on Windows they hold a full path, which is wrong after a move. */
export async function fullPathLinks(root: string, modules: string): Promise<Link[]> {
  const found: Link[] = [];
  const look = async (dir: string, deeper: boolean): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const at = join(dir, e.name);
      if (e.isSymbolicLink()) {
        const target = await readlink(at);
        const to = relative(root, target);
        if (isAbsolute(target) && !to.startsWith('..') && !isAbsolute(to)) found.push({ at: relative(root, at), to });
      } else if (deeper && e.isDirectory() && e.name.startsWith('@')) await look(at, false);
    }
  };
  await look(modules, true);
  return found;
}
export async function makeLink(root: string, link: Link): Promise<void> {
  const at = join(root, link.at);
  await mkdir(dirname(at), { recursive: true });
  await rm(at, { recursive: true, force: true });
  await symlink(join(root, link.to), at, 'junction');
}
