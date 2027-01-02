import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Project } from '@crewline/protocol';
import type { Mirrors } from './mirror.ts';
import { isSha, split0 } from './names.ts';
import { GitError } from './run.ts';

const LARGEST = 4 * 1024 * 1024;

/** One file as it is in a commit. Null when it isn't there, or is too large to be something people write. */
export async function file(m: Mirrors, project: Pick<Project, 'id'>, sha: string, path: string): Promise<string | null> {
  if (!isSha(sha)) throw new Error('A file is read from an exact commit.');
  try {
    const r = await m.git.raw(['cat-file', 'blob', `${sha}:${path}`], m.bare(project, { maxBytes: LARGEST }));
    return r.code === 0 ? r.out : null;
  } catch (err) { if (err instanceof GitError && err.code === -1) return null; throw err; }
}

/** A commit with the files of `base`, and over them these few from another commit. Links are left out: they could bring in anything. */
export async function overlay(m: Mirrors, project: Pick<Project, 'id'>, base: string, from: string, paths: string[]): Promise<string> {
  if (!isSha(base) || !isSha(from)) throw new Error('Files are taken from one exact commit to another.');
  const { tmp } = m.paths(project.id), index = join(tmp, `overlay-${randomUUID()}.index`), wanted = new Set(paths);
  const lines = split0(await m.git.run(['ls-tree', '-r', '-z', '--full-tree', from], m.bare(project, { maxBytes: 256 * 1024 * 1024 })));
  const input = lines.flatMap((l) => { const at = l.indexOf('\t'), [mode, , sha] = l.slice(0, at).split(' '); return mode!.startsWith('100') && wanted.has(l.slice(at + 1)) ? [`${mode} ${sha}\t${l.slice(at + 1)}\0`] : []; }).join('');
  await mkdir(tmp, { recursive: true });
  try {
    await m.git.run(['read-tree', base], m.bare(project, { index }));
    if (input) await m.git.run(['update-index', '-z', '--index-info'], m.bare(project, { index, input }));
    const tree = (await m.git.run(['write-tree'], m.bare(project, { index }))).trim();
    const sha = (await m.git.run(['commit-tree', tree, '-p', base, '-F', '-'], m.bare(project, { input: 'Only the new tests' }))).trim();
    // Kept with the other things Crewline made to try out, and cleared away with them.
    await m.setRef(project, `refs/crewline/combined/${sha}`, sha);
    return sha;
  } finally { await rm(index, { force: true }); }
}
