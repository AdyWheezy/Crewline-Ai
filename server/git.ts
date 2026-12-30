import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, rename, rm, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config } from './config.ts';
import { HttpError } from './store.ts';
import type { Identity, Sandbox } from './sandbox.ts';

type AgentRef = { id: string; num: number };

/**
 * Repositories and agent workspaces.
 *
 * Layout under WORKSPACE_DIR/<project>:
 *   repo.git      bare mirror of the GitHub repo, owned by the server. Only the server pushes from it.
 *   main/         read-only checkout of the default branch, for agents to read the code.
 *   cards/<id>/   one clone per card, owned by the agent user, on branch crewline/<id>.
 *
 * Security: the GitHub token is only ever given to git processes the server runs on its own
 * repositories, through environment variables (never argv, which other users can read). Agents
 * work in their own clones; the server never runs git with the token inside an agent's folder,
 * and runs any git command there as the agent user. Agent work crosses over as a git bundle,
 * which is data only.
 */

export type RepoProject = { id: string; repoUrl: string; defaultBranch: string; token?: string };
/** sha: the commit the branch is at, which is what gets reviewed and merged. Empty when there are no commits. */
export type SubmitResult = { branch: string; commits: number; stat: string; sha: string };

const BRANCH_PREFIX = 'crewline/';
const SAFE_BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;

export class Git {
  private cfg: Config;
  sandbox: Sandbox;

  constructor(cfg: Config, sandbox: Sandbox) {
    this.cfg = cfg;
    this.sandbox = sandbox;
  }

  /** Accepts https or ssh GitHub URLs and returns the https form; local paths only when allowed. */
  normalizeRepoUrl(input: string): string {
    const url = input.trim();
    if (!url) return '';
    const ssh = url.match(/^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
    if (ssh) return `https://github.com/${ssh[1]}/${ssh[2]}.git`;
    const https = url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
    if (https) return `https://github.com/${https[1]}/${https[2]}.git`;
    if (this.cfg.allowLocalRepos && path.isAbsolute(url)) return url;
    throw new HttpError(400, 'Use a GitHub repository address, like https://github.com/owner/repo.');
  }

  validBranch(name: string): boolean {
    return SAFE_BRANCH.test(name) && !name.includes('..') && !name.startsWith('-');
  }

  paths(projectId: string) {
    const base = path.resolve(this.cfg.workspaceDir, projectId);
    return { base, bare: path.join(base, 'repo.git'), main: path.join(base, 'main'), cards: path.join(base, 'cards') };
  }

  cardDir(projectId: string, cardId: string): string {
    return path.join(this.paths(projectId).cards, cardId);
  }

  scratchDir(agentId: string): string {
    return path.resolve(this.cfg.workspaceDir, '_scratch', agentId);
  }

  async ensureScratch(agent: AgentRef): Promise<string> {
    const dir = this.scratchDir(agent.id);
    await mkdir(dir, { recursive: true });
    await this.giveTo(dir, this.sandbox.identityFor(agent));
    return dir;
  }

  /** Checks the server can reach the repo and the branch exists. */
  async testAccess(project: RepoProject): Promise<string> {
    const out = await this.server(['ls-remote', '--heads', project.repoUrl, project.defaultBranch], { token: project.token });
    if (!out.trim()) throw new HttpError(400, `Connected, but the branch "${project.defaultBranch}" doesn't exist in that repository.`);
    return 'Connected. Crewline can read the repository and the branch exists.';
  }

  /** Per project: the end of the queue of work on the server's copy, and a refresh that is queued but not started. */
  private queues = new Map<string, Promise<unknown>>();
  private refreshes = new Map<string, { key: string; done: Promise<string> }>();

  /** One thing at a time on a project's server copy. Two at once would write its config, or delete each other's branches. */
  private exclusive<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(projectId) ?? Promise.resolve()).then(work, work);
    this.queues.set(projectId, next.catch(() => {}));
    return next;
  }

  /**
   * Creates or refreshes the bare mirror and the read-only main checkout. Returns the main checkout. A caller that
   * arrives while a refresh is waiting to start shares it: that one still sees everything pushed before the call.
   */
  sync(project: RepoProject): Promise<string> {
    const key = [project.repoUrl, project.defaultBranch, project.token].join('\n');
    const waiting = this.refreshes.get(project.id);
    if (waiting?.key === key) return waiting.done;
    const entry = { key, done: this.exclusive(project.id, () => {
      if (this.refreshes.get(project.id) === entry) this.refreshes.delete(project.id);
      return this.refresh(project);
    }) };
    this.refreshes.set(project.id, entry);
    return entry.done;
  }

  /** The commit a branch is at, from a fresh copy. Empty when there is no such branch. */
  async commitOf(project: RepoProject, branch: string): Promise<string> {
    if (!this.validBranch(branch)) return '';
    await this.sync(project);
    return (await this.server(['-C', this.paths(project.id).bare, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).catch(() => '')).trim();
  }

  private async refresh(project: RepoProject): Promise<string> {
    const p = this.paths(project.id);
    await mkdir(p.base, { recursive: true });
    if (!existsSync(p.bare)) {
      await this.server(['init', '--bare', '--quiet', p.bare]);
      await this.server(['-C', p.bare, 'remote', 'add', 'origin', project.repoUrl]);
    } else if ((await this.server(['-C', p.bare, 'config', '--get', 'remote.origin.url']).catch(() => '')).trim() !== project.repoUrl) {
      // Only when it changed: every write replaces the config file, and anything reading it at that moment fails.
      await this.server(['-C', p.bare, 'remote', 'set-url', 'origin', project.repoUrl]);
    }
    // The bare repo mirrors GitHub's branches; crewline/* branches are pushed to GitHub before anything relies on them.
    await this.server(['-C', p.bare, 'fetch', '--quiet', '--prune', 'origin', '+refs/heads/*:refs/heads/*'], { token: project.token });
    const ref = `refs/heads/${project.defaultBranch}`;
    if (!existsSync(p.main)) {
      await this.server(['-C', p.bare, 'worktree', 'add', '--quiet', '--detach', p.main, ref]);
    } else {
      await this.server(['-C', p.main, 'checkout', '--quiet', '--detach', '--force', ref]);
      await this.server(['-C', p.main, 'clean', '-fdq']);
    }
    return p.main;
  }

  /**
   * A read-only checkout of a card's submitted branch (crewline/<card>), for agents who review it but don't
   * work on it. Null when nothing has been submitted on that branch. With `sha`, it is that submitted commit, even if
   * the branch has moved on since.
   */
  async reviewCheckout(project: RepoProject, cardId: string, sha?: string | null): Promise<{ dir: string; branch: string } | null> {
    const p = this.paths(project.id);
    const branch = BRANCH_PREFIX + cardId;
    await this.sync(project);
    if (!(await this.server(['-C', p.bare, 'branch', '--list', branch])).trim()) return null;
    const dir = this.reviewDir(project.id, cardId);
    const ref = sha && (await this.hasCommit(p.bare, sha)) ? sha : `refs/heads/${branch}`;
    if (!existsSync(dir)) {
      await mkdir(path.dirname(dir), { recursive: true });
      await this.server(['-C', p.bare, 'worktree', 'prune']);
      await this.server(['-C', p.bare, 'worktree', 'add', '--quiet', '--detach', dir, ref]);
    } else {
      await this.server(['-C', dir, 'checkout', '--quiet', '--detach', '--force', ref]);
      await this.server(['-C', dir, 'clean', '-fdq']);
    }
    return { dir, branch };
  }

  /** True when the server's copy has this commit (a full sha). */
  private async hasCommit(bare: string, sha: string): Promise<boolean> {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) return false;
    return this.server(['-C', bare, 'cat-file', '-e', `${sha}^{commit}`]).then(() => true, () => false);
  }

  reviewDir(projectId: string, cardId: string): string {
    return path.join(this.paths(projectId).base, 'review', cardId);
  }

  /** Gives an agent its own clone for a card, on branch crewline/<card>. Reuses it if it exists. */
  async prepareCard(project: RepoProject, cardId: string, agent: AgentRef): Promise<{ dir: string; branch: string }> {
    const branch = BRANCH_PREFIX + cardId;
    const dir = this.cardDir(project.id, cardId);
    const who = this.sandbox.identityFor(agent);
    // The folder belongs to the agent working the card, and only that agent can open it.
    await mkdir(dir, { recursive: true });
    // If the card moved to another agent, the old clone is never handed over: its git config and hooks, written by the
    // previous agent, would run as the new one. It is set aside (only the server can open it, so nothing is lost)
    // and the new agent starts from a fresh clone of the server's copy, which has any work already submitted.
    if (who && existsSync(path.join(dir, '.git')) && (await lstat(dir)).uid !== who.uid) await this.setAside(project.id, cardId);
    await mkdir(dir, { recursive: true });
    await this.giveTo(dir, who);
    if (existsSync(path.join(dir, '.git'))) return { dir, branch };
    await this.sync(project);
    const p = this.paths(project.id);
    await this.agent(['clone', '--quiet', '--no-hardlinks', p.bare, dir], who);
    const remoteBranch = (await this.server(['-C', p.bare, 'branch', '--list', branch])).trim();
    const start = remoteBranch ? `origin/${branch}` : `origin/${project.defaultBranch}`;
    await this.agent(['-C', dir, 'checkout', '--quiet', '-B', branch, start], who);
    return { dir, branch };
  }

  /** Copies the agent's committed work into the server's repo and pushes the branch to GitHub. */
  async submitCard(project: RepoProject, cardId: string, agent: AgentRef): Promise<SubmitResult> {
    const who = this.sandbox.identityFor(agent);
    const dir = this.cardDir(project.id, cardId);
    const branch = BRANCH_PREFIX + cardId;
    if (!existsSync(path.join(dir, '.git'))) throw new HttpError(400, 'There is no workspace for this card yet.');
    const dirty = await this.agent(['-C', dir, 'status', '--porcelain'], who);
    if (dirty.trim()) throw new HttpError(400, 'You have uncommitted changes. Commit them (git add -A && git commit), then submit again.');
    // Inside the agent's own folder, so no other agent can read it.
    const bundle = path.join(dir, '.git', 'crewline-submit.bundle');
    try {
      await this.agent(['-C', dir, 'bundle', 'create', '--quiet', bundle, 'HEAD'], who);
      const p = this.paths(project.id);
      await this.sync(project);
      // Until the branch is on GitHub, a refresh would remove it from the server's copy again.
      return await this.exclusive(project.id, async () => {
        await this.server(['-C', p.bare, 'fetch', '--quiet', bundle, `+HEAD:refs/heads/${branch}`]);
        const commits = Number((await this.server(['-C', p.bare, 'rev-list', '--count', `${project.defaultBranch}..${branch}`])).trim());
        // No commits and nothing uncommitted: the card's result is in its thread (a review, an investigation, a report).
        if (!commits) return { branch, commits: 0, stat: '', sha: '' };
        const sha = (await this.server(['-C', p.bare, 'rev-parse', `refs/heads/${branch}`])).trim();
        const stat = (await this.server(['-C', p.bare, 'diff', '--stat', `${project.defaultBranch}...${sha}`])).trim();
        await this.server(['-C', p.bare, 'push', '--quiet', '--force', 'origin', `${sha}:refs/heads/${branch}`], { token: project.token });
        return { branch, commits, stat, sha };
      });
    } finally {
      await rm(bundle, { force: true });
    }
  }

  /**
   * For remote agents, which push crewline/<card> to GitHub themselves: fetches it and describes
   * the change. Returns null if no such branch was pushed.
   */
  async checkPushedCard(project: RepoProject, cardId: string): Promise<SubmitResult | null> {
    const p = this.paths(project.id);
    const branch = BRANCH_PREFIX + cardId;
    await this.sync(project);
    if (!(await this.server(['-C', p.bare, 'branch', '--list', branch])).trim()) return null;
    const commits = Number((await this.server(['-C', p.bare, 'rev-list', '--count', `${project.defaultBranch}..${branch}`])).trim());
    if (!commits) throw new HttpError(400, `${branch} has no commits beyond ${project.defaultBranch}. Commit and push your work, then submit again.`);
    const sha = (await this.server(['-C', p.bare, 'rev-parse', `refs/heads/${branch}`])).trim();
    const stat = (await this.server(['-C', p.bare, 'diff', '--stat', `${project.defaultBranch}...${sha}`])).trim();
    return { branch, commits, stat, sha };
  }

  /**
   * A throwaway clone of one branch, owned by the agent: for running checks or trying things out. It is never
   * submitted (submit_for_review only takes the card's own folder), and the caller deletes it when done.
   */
  /** `as` clones it as another user than the agent's own (a check's user); left out, it is the agent's. */
  async disposableCheckout(project: RepoProject, ref: string, agent: AgentRef, label: string, as?: Identity | null): Promise<{ dir: string; branch: string; sha: string }> {
    const p = this.paths(project.id);
    const branch = (ref || project.defaultBranch).trim();
    if (!this.validBranch(branch)) throw new HttpError(400, `"${branch}" isn't a valid branch name.`);
    await this.sync(project);
    if (!(await this.server(['-C', p.bare, 'branch', '--list', branch])).trim()) {
      throw new HttpError(400, `There is no branch "${branch}" in the repository. Use ${project.defaultBranch}, or a card's branch like crewline/CARD-ID once its work is submitted.`);
    }
    const dir = path.join(p.base, 'scratch', `${agent.id}-${label}`.replace(/[^A-Za-z0-9._-]/g, '-'));
    await this.removeCheckout(dir);
    await mkdir(dir, { recursive: true });
    const who = as !== undefined ? as : this.sandbox.identityFor(agent);
    await this.giveTo(dir, who);
    await this.agent(['clone', '--quiet', '--no-hardlinks', '--branch', branch, p.bare, dir], who);
    const sha = (await this.agent(['-C', dir, 'rev-parse', 'HEAD'], who)).trim();
    return { dir, branch, sha };
  }

  /**
   * Deletes a checkout. A folder an agent owns is emptied as that agent's own user, never by root: the agent can swap
   * anything inside it for a link while it is being deleted, and root would follow the link and delete what it points
   * to. As the agent, the worst a swap can do is delete the agent's own files. Root then removes the empty folder,
   * which sits in a folder only root can change, so it can't be swapped.
   */
  async removeCheckout(dir: string): Promise<void> {
    let info;
    try {
      info = await lstat(dir);
    } catch {
      return;
    }
    if (!info.isDirectory()) return rm(dir, { force: true });
    const owner = info.uid;
    if (!this.sandbox.enabled || owner === 0) return rm(dir, { recursive: true, force: true, maxRetries: 3 });
    const [cmd, ...prefix] = this.sandbox.as({ uid: owner, home: dir });
    for (let attempt = 0; attempt < 3; attempt++) {
      // Fails at the end, removing dir itself (its parent is root's); everything inside is gone.
      await run(cmd, [...prefix, 'rm', '-rf', '--one-file-system', '--', dir], { PATH: process.env.PATH }, '').catch(() => {});
      try {
        await rmdir(dir);
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      }
    }
    throw new Error(`Couldn't delete all of ${dir}: its owner can't remove some of what is in it, or keeps adding to it.`);
  }

  /** Moves a card's clone out of the way, into a folder only the server can open. */
  private async setAside(projectId: string, cardId: string): Promise<void> {
    const held = path.join(this.paths(projectId).base, 'set-aside');
    await mkdir(held, { recursive: true });
    await chmod(held, 0o700);
    // rename moves the entry itself and never follows a link.
    await rename(this.cardDir(projectId, cardId), path.join(held, `${cardId}-${Date.now()}`));
  }

  /** True when crewline/<card> exists, on GitHub and in the server's copy (fetched first). */
  async hasBranch(project: RepoProject, cardId: string): Promise<boolean> {
    await this.sync(project);
    return !!(await this.server(['-C', this.paths(project.id).bare, 'branch', '--list', BRANCH_PREFIX + cardId])).trim();
  }

  /**
   * The card's change. Once merged (`merged`, the merge commit), what that merge changed in the project's branch, which
   * still works after the card's branch is deleted. Before that, the submitted commit (`sha`) when known, otherwise the
   * server's copy of the branch.
   */
  async diff(project: RepoProject, cardId: string, maxChars = 30000, sha?: string | null, merged?: string | null): Promise<string> {
    const p = this.paths(project.id);
    const branch = BRANCH_PREFIX + cardId;
    if (!existsSync(p.bare)) return 'No repository has been set up for this project yet.';
    if (merged && (await this.hasCommit(p.bare, merged))) {
      const range = [`${merged}^1`, merged];
      const stat = await this.server(['-C', p.bare, 'diff', '--stat', ...range]);
      let diff = await this.server(['-C', p.bare, 'diff', ...range]);
      if (diff.length > maxChars) diff = diff.slice(0, maxChars) + `\n… diff truncated at ${maxChars} characters.`;
      return `Merged into ${project.defaultBranch} as ${merged.slice(0, 7)}.\n${stat.trim()}\n\n${diff}`;
    }
    const exists = (await this.server(['-C', p.bare, 'branch', '--list', branch])).trim();
    if (!exists) return `No work has been submitted on ${branch} yet.`;
    const target = sha && (await this.hasCommit(p.bare, sha)) ? sha : branch;
    const stat = await this.server(['-C', p.bare, 'diff', '--stat', `${project.defaultBranch}...${target}`]);
    let diff = await this.server(['-C', p.bare, 'diff', `${project.defaultBranch}...${target}`]);
    if (diff.length > maxChars) diff = diff.slice(0, maxChars) + `\n… diff truncated at ${maxChars} characters.`;
    return `${stat.trim()}\n\n${diff}`;
  }

  /**
   * Merges crewline/<card> into the default branch and pushes it. A branch that has fallen behind is
   * first rebased onto the latest default branch, so what merges is the change on top of current code;
   * if the rebase conflicts, a plain merge is tried instead. Throws a 409 when that conflicts too.
   *
   * Only the commit that was submitted and reviewed (`submitted`) is merged. Anyone who can push to GitHub could move
   * the branch after review, so if it no longer points there this throws a 412 and merges nothing.
   */
  async mergeCard(project: RepoProject, cardId: string, message: string, submitted: string | null): Promise<{ sha: string; full: string; rebased: boolean }> {
    await this.sync(project);
    return this.exclusive(project.id, () => this.mergeSynced(project, cardId, message, submitted));
  }

  private async mergeSynced(project: RepoProject, cardId: string, message: string, submitted: string | null): Promise<{ sha: string; full: string; rebased: boolean }> {
    const p = this.paths(project.id);
    const branch = BRANCH_PREFIX + cardId;
    if (!(await this.server(['-C', p.bare, 'branch', '--list', branch])).trim()) {
      throw new HttpError(409, `Nothing to merge: ${branch} doesn't exist. The agent needs to submit its work first.`);
    }
    const now = (await this.server(['-C', p.bare, 'rev-parse', `refs/heads/${branch}`])).trim();
    if (!submitted) throw new HttpError(412, `${branch} was submitted before Crewline recorded which commit was reviewed, so it needs to be submitted again.`);
    if (now !== submitted) {
      throw new HttpError(412, `${branch} changed after it was submitted (it was ${submitted.slice(0, 7)}, now ${now.slice(0, 7)}), so nothing was merged. It needs to be submitted and reviewed again.`);
    }
    const { rebased, head } = await this.rebaseCard(project, branch, cardId, submitted);
    const tmp = path.join(p.base, `merge-${cardId}-${Date.now()}`);
    await this.server(['-C', p.bare, 'worktree', 'add', '--quiet', '--detach', tmp, `refs/heads/${project.defaultBranch}`]);
    try {
      try {
        // The commit itself, not the branch name: a fetch for another card could move the branch meanwhile.
        await this.server(['-C', tmp, 'merge', '--no-ff', '--quiet', '-m', message, head]);
      } catch {
        await this.server(['-C', tmp, 'merge', '--abort']).catch(() => {});
        throw new HttpError(409, `${branch} conflicts with ${project.defaultBranch}. It needs rebasing before it can merge.`);
      }
      await this.server(['-C', tmp, 'push', '--quiet', 'origin', `HEAD:refs/heads/${project.defaultBranch}`], { token: project.token });
      const sha = (await this.server(['-C', tmp, 'rev-parse', '--short', 'HEAD'])).trim();
      const full = (await this.server(['-C', tmp, 'rev-parse', 'HEAD'])).trim();
      await this.server(['-C', p.bare, 'fetch', '--quiet', 'origin', `+refs/heads/${project.defaultBranch}:refs/heads/${project.defaultBranch}`], { token: project.token });
      return { sha, full, rebased };
    } finally {
      await this.server(['-C', p.bare, 'worktree', 'remove', '--force', tmp]).catch(() => rm(tmp, { recursive: true, force: true }));
    }
  }

  /**
   * Replays a card's commits onto the latest default branch and pushes the result to crewline/<card>.
   * Returns true if it rebased, false if the branch was already up to date or the rebase conflicted
   * (then the branch is left exactly as it was).
   */
  /** Rebases the submitted commit onto the latest default branch. Returns the commit to merge. */
  private async rebaseCard(project: RepoProject, branch: string, cardId: string, start: string): Promise<{ rebased: boolean; head: string }> {
    const p = this.paths(project.id);
    const main = `refs/heads/${project.defaultBranch}`;
    const behind = Number((await this.server(['-C', p.bare, 'rev-list', '--count', `${start}..${main}`])).trim());
    if (!behind) return { rebased: false, head: start };
    const tmp = path.join(p.base, `rebase-${cardId}-${Date.now()}`);
    await this.server(['-C', p.bare, 'worktree', 'add', '--quiet', '--detach', tmp, start]);
    try {
      try {
        await this.server(['-C', tmp, 'rebase', '--quiet', main]);
      } catch {
        await this.server(['-C', tmp, 'rebase', '--abort']).catch(() => {});
        return { rebased: false, head: start };
      }
      const head = (await this.server(['-C', tmp, 'rev-parse', 'HEAD'])).trim();
      await this.server(['-C', tmp, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`], { token: project.token });
      await this.server(['-C', p.bare, 'update-ref', `refs/heads/${branch}`, head]);
      return { rebased: true, head };
    } finally {
      await this.server(['-C', p.bare, 'worktree', 'remove', '--force', tmp]).catch(() => rm(tmp, { recursive: true, force: true }));
    }
  }

  /** Removes a finished card's clone to save disk space. */
  /**
   * Pushes one branch of the server's mirror to a repository on another machine, over SSH with that
   * machine's key (sshCommand). No GitHub token is involved: the machine gets commits, nothing else.
   * Returns the commit pushed.
   */
  async pushTo(projectId: string, branch: string, url: string, targetRef: string, sshCommand: string): Promise<string> {
    if (!this.validBranch(branch)) throw new HttpError(400, `"${branch}" isn't a valid branch name.`);
    const bare = this.paths(projectId).bare;
    const sha = (await this.server(['-C', bare, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).catch(() => '')).trim();
    if (!sha) throw new Error(`There is no branch "${branch}" in the repository.`);
    await this.server(['-C', bare, 'push', '--quiet', '--force', '--no-verify', url, `${sha}:${targetRef}`], { sshCommand });
    return sha;
  }

  /**
   * Deletes crewline/<card> on GitHub and in the server's copy, but only when everything on it is already in the
   * project's branch: a finished card's branch has nothing left that isn't merged. Returns whether it deleted it.
   */
  async retireBranch(project: RepoProject, cardId: string): Promise<boolean> {
    const p = this.paths(project.id);
    const branch = BRANCH_PREFIX + cardId;
    await this.sync(project);
    if (!(await this.server(['-C', p.bare, 'branch', '--list', branch])).trim()) return false;
    const merged = await this.server(['-C', p.bare, 'merge-base', '--is-ancestor', `refs/heads/${branch}`, `refs/heads/${project.defaultBranch}`]).then(() => true, () => false);
    if (!merged) return false;
    await this.server(['-C', p.bare, 'push', '--quiet', 'origin', '--delete', `refs/heads/${branch}`], { token: project.token });
    await this.server(['-C', p.bare, 'branch', '-D', branch]).catch(() => {});
    return true;
  }

  async cleanupCard(projectId: string, cardId: string): Promise<void> {
    await rm(this.cardDir(projectId, cardId), { recursive: true, force: true });
    const review = this.reviewDir(projectId, cardId);
    if (existsSync(review)) {
      await rm(review, { recursive: true, force: true });
      await this.server(['-C', this.paths(projectId).bare, 'worktree', 'prune']).catch(() => {});
    }
  }

  // ---------- running git ----------

  private baseEnv(): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      LANG: 'C.UTF-8',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: this.cfg.gitName,
      GIT_AUTHOR_EMAIL: this.cfg.gitEmail,
      GIT_COMMITTER_NAME: this.cfg.gitName,
      GIT_COMMITTER_EMAIL: this.cfg.gitEmail,
    };
  }

  /** git on the server's own repositories: no hooks, no user config, and the token if asked. */
  private server(args: string[], opts: { token?: string; sshCommand?: string } = {}): Promise<string> {
    const config: [string, string][] = [
      ['safe.directory', '*'],
      // A folder that never exists: no repository hooks ever run with the server's credentials.
      ['core.hooksPath', path.resolve(this.cfg.workspaceDir, '.no-hooks')],
      ['init.defaultBranch', 'main'],
    ];
    if (opts.token) {
      const basic = Buffer.from(`x-access-token:${opts.token}`).toString('base64');
      config.push(['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${basic}`]);
    }
    const env: NodeJS.ProcessEnv = { ...this.baseEnv(), HOME: os.homedir(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: String(config.length) };
    // Ignore the server user's own git config. (Windows has no /dev/null file git can open.)
    if (process.platform !== 'win32') env.GIT_CONFIG_GLOBAL = '/dev/null';
    if (opts.sshCommand) env.GIT_SSH_COMMAND = opts.sshCommand;
    config.forEach(([k, v], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = k;
      env[`GIT_CONFIG_VALUE_${i}`] = v;
    });
    return run('git', args, env, opts.token ?? '');
  }

  /**
   * git inside an agent's folder, as that agent's own user when sandboxing. The folder's own config and hooks are the
   * agent's to write, so no hook and no fsmonitor command from them runs when the server calls git there.
   */
  private agent(args: string[], who: Identity | null): Promise<string> {
    const config: [string, string][] = [
      ['safe.directory', '*'],
      ['core.hooksPath', path.resolve(this.cfg.workspaceDir, '.no-hooks')],
      ['core.fsmonitor', 'false'],
    ];
    const env: NodeJS.ProcessEnv = {
      ...this.baseEnv(),
      HOME: who ? who.home : os.homedir(),
      // The system config stays on (it is root's, and git's local clone needs its safe.directory).
      GIT_CONFIG_COUNT: String(config.length),
    };
    config.forEach(([k, v], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = k;
      env[`GIT_CONFIG_VALUE_${i}`] = v;
    });
    if (who) {
      const [cmd, ...prefix] = this.sandbox.as(who);
      return run(cmd, [...prefix, 'git', ...args], env, '');
    }
    return run('git', args, env, '');
  }

  /** Makes a folder private to one agent's user. -h: never follow links an agent may have left there. */
  private async giveTo(dir: string, who: Identity | null): Promise<void> {
    if (!who) return;
    await run('chown', ['-R', '-h', `${who.uid}:${who.uid}`, dir], { PATH: process.env.PATH }, '');
    await chmod(dir, 0o700);
  }
}

/** How often a command is tried again when another git process holds the repository's lock, and the first wait in ms (it doubles). */
const LOCK_RETRIES = 6, LOCK_WAIT = 80;
/**
 * Runs a command. Two runs can use one repository at the same moment (a card being verified while
 * another is being changed), and git gives up at once if the other holds its lock file. Nothing has
 * been done at that point, so the command is simply tried again shortly after.
 */
function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, secret: string, attempt = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env, maxBuffer: 32 * 1024 * 1024, timeout: 5 * 60_000 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      if (attempt < LOCK_RETRIES && /Unable to create '[^']*\.lock': File exists/.test(stderr || '')) {
        setTimeout(() => run(cmd, args, env, secret, attempt + 1).then(resolve, reject), LOCK_WAIT * 2 ** attempt);
        return;
      }
      let detail = (stderr || err.message).trim();
      if (secret) detail = detail.split(secret).join('***');
      const failure = new Error(`git ${args.find((a) => !a.startsWith('-') && !a.includes(path.sep)) ?? ''} failed: ${detail.slice(-600)}`);
      reject(failure);
    });
  });
}
