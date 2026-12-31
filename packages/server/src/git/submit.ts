import type { Project } from '@crewline/protocol';
import type { Submission } from '../ports.ts';
import { changes } from './diff.ts';
import { lookOver } from './hygiene.ts';
import type { Mirrors } from './mirror.ts';
import { isSha, some, split0 } from './names.ts';
import { Damaged, type Workspaces } from './workspace.ts';

const MOST_FILES = 3000;

/**
 * Freezes what the agent has committed. The commit is copied into the mirror first, and from then on only that exact
 * commit is looked at, checked and merged: nothing the agent does afterwards can change it.
 */
export async function submit(m: Mirrors, w: Workspaces, project: Project, worktree: string, baseSha: string): Promise<Submission> {
  const nothing = async (problem: string): Promise<Submission> => { const start = isSha(baseSha) ? baseSha : await w.startOf(project, worktree); return { baseSha: start, headSha: start, treeSha: await m.treeOf(project, start), commits: 0, added: 0, removed: 0, files: [], problems: [problem] }; };
  let brought;
  try { brought = await w.bring(project, worktree); } catch (err) { if (err instanceof Damaged) return nothing(err.message); throw err; }
  const { known, head } = brought, problems: string[] = [];

  // The branch may have been brought up to date since. Then the newest version it contains is what it is compared with.
  let base: string | null = null;
  for (const b of [...known.bases].reverse()) if (await m.isAncestor(project, b, head)) { base = b; break; }
  if (!base && (await m.isAncestor(project, baseSha, head))) base = baseSha;
  if (!base) return nothing('The history was rewritten, so this branch no longer starts from the commit it was given. Put the work back on top of that commit.');

  const [{ tree, nested }, treeSha, commits, files] = await Promise.all([w.scan(project, known, worktree, head), m.treeOf(project, head),
    m.git.run(['rev-list', '--count', head, `^${base}`], m.bare(project)).then(Number), changes(m, project, base, head)]);
  if (tree !== treeSha) {
    const loose = split0(await m.git.run(['diff-tree', '-r', '-z', '--name-only', '--no-renames', treeSha, tree], m.bare(project)));
    problems.push(`${some(loose)} ${loose.length > 1 ? 'have' : 'has'} changes that aren't committed. Commit them, and delete anything that isn't part of the work.`);
  }
  if (nested.length) problems.push(`${some(nested)} ${nested.length > 1 ? 'are repositories of their own' : 'is a repository of its own'} inside this one, so ${nested.length > 1 ? 'their' : 'its'} files wouldn't be included. Remove the .git folder in there, or delete it.`);

  if (!commits) problems.push('Nothing has been committed yet.');
  else if (!files.length) problems.push('The commits don\'t change anything compared with where the work started.');
  else problems.push(...await lookOver(m, project, base, head, files));
  await w.keep(project, known.attemptId, `refs/crewline/kept/${head}`, head);
  return { baseSha: base, headSha: head, treeSha, commits, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0),
    files: files.slice(0, MOST_FILES).map(({ path, change, added, removed }) => ({ path, change, added, removed })), problems };
}
