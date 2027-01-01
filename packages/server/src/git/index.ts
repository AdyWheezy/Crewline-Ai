import { existsSync, mkdirSync } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Project } from '@crewline/protocol';
import type { GitService } from '../ports.ts';
import { parseAddress, type Address, type GitHubLookup } from './access.ts';
import { settle } from './cutOff.ts';
import { diff } from './diff.ts';
import { locate } from './folder.ts';
import { folders, inspect } from './inspect.ts';
import { combine, push, pushBranch, retireBranches, revertCommit } from './land.ts';
import { Mirrors, type Log } from './mirror.ts';
import { file, overlay } from './overlay.ts';
import { Git } from './run.ts';
import { submit } from './submit.ts';
import { Workspaces } from './workspace.ts';

export { githubFrom, type GitHubLookup } from './access.ts';
export { createPulls } from './pulls.ts';

export interface GitServiceOptions {
  dataDir: string;
  /** The token for a host, or null. See `githubFrom`. */
  github: GitHubLookup;
  log: Log;
}
export interface LocalGit extends GitService {
  /** Where the project lives on its host: its own address, or the folder's origin. */
  remoteOf(project: Project): Promise<Address | null>;
  /** For the health page. `ok` is false when git is too old to combine work safely. */
  version(): Promise<{ version: string; ok: boolean }>;
}

const TIDY_EVERY = 24 * 3_600_000;

export function createGit(o: GitServiceOptions): LocalGit {
  mkdirSync(join(o.dataDir, 'git'), { recursive: true });
  const m = new Mirrors(new Git(join(o.dataDir, 'git')), o.dataDir, o.github, o.log), w = new Workspaces(m);
  return {
    inspect: (source) => inspect(m, source),
    folders,
    async sync(project, branch) { await m.refresh(project); return m.needTip(project, branch ?? project.defaultBranch); },
    createWorktree: (project, opts) => w.alone(opts.attemptId, () => w.create(project, opts)),
    unlock: (project, worktree) => w.alone(worktree, () => w.unlock(project, worktree)),
    checkout: (project, sha, label) => w.checkout(project, sha, label),
    snapshot: (project, worktree, ref) => w.alone(worktree, () => w.snapshot(project, worktree, ref)),
    restore: (project, worktree, ref) => w.alone(worktree, () => w.restore(project, worktree, ref)),
    submit: (project, worktree, baseSha) => w.alone(worktree, () => submit(m, w, project, worktree, baseSha)),
    diff: (project, from, to) => diff(m, project, from, to),
    file: (project, sha, path) => file(m, project, sha, path),
    overlay: (project, base, from, paths) => overlay(m, project, base, from, paths),
    combine: (project, headSha, message, onto) => combine(m, project, headSha, message, onto),
    push: (project, sha, branch, expectedBase) => push(m, project, sha, branch, expectedBase),
    async settle(project) { await m.exclusive(project.id, () => settle(m, project)); },
    pushBranch: (project, sha, branch) => pushBranch(m, project, sha, branch),
    async contains(project, branch, sha) { await m.refresh(project); return m.isAncestor(project, sha, await m.needTip(project, branch)); },
    revertCommit: (project, landedSha, message, onto, work) => revertCommit(m, project, landedSha, message, onto, work),
    removeWorktree: (project, path) => w.alone(path, () => w.remove(project, path)),
    async prune(project, days) {
      const { bare, base } = m.paths(project.id), marker = join(base, 'tidied');
      if (!existsSync(bare)) return 0;
      return m.exclusive(project.id, async () => {
        const gone = await w.prune(project, days) + await retireBranches(m, project, days);
        const old: string[] = [];
        await m.git.lines(['for-each-ref', '--format=%(committerdate:unix) %(refname)', 'refs/crewline/combined/'], m.bare(project), (line) => { const [at, ref] = line.split(' '); if (ref && Number(at) * 1000 < Date.now() - Math.max(days, 1) * 86_400_000) old.push(ref); });
        if (old.length) await m.git.run(['update-ref', '--stdin'], m.bare(project, { input: old.map((r) => `delete ${r}\n`).join('') }));
        if (Date.now() - ((await stat(marker).catch(() => null))?.mtimeMs ?? 0) > TIDY_EVERY) {
          await m.git.raw(['gc', '--quiet', '--prune=2.weeks.ago'], m.bare(project, { timeoutMs: 30 * 60_000 }));
          m.forget();
          await writeFile(marker, '');
        }
        return gone;
      });
    },
    async remoteOf(project) {
      if (project.source.kind === 'remote') return parseAddress(project.source.url);
      return m.folderRemote(await locate(m.git, project.source.path));
    },
    async version() {
      const version = /\d+(\.\d+)+/.exec(await m.git.run(['--version']))?.[0] ?? '0', [major = 0, minor = 0] = version.split('.').map(Number);
      return { version, ok: major > 2 || (major === 2 && minor >= 45) };
    },
  };
}
