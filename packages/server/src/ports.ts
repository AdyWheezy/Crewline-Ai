/**
 * The seams between the parts of the server. Each part is written against these, and tested with the others faked.
 * Nothing here knows about HTTP or about any one vendor.
 */
import type { Updates } from './updates.ts';
import type { AgentProvider, Candidate, CheckDef, CheckResult, Edition, EngineId, FileChange, FileDiff, Job, Launcher, McpServerSpec, Member, Project, ProjectSuggestion, FolderList, Run, Step, Task } from '@crewline/protocol';
import type { CommandName, CommandOutput, CommandParsed } from '@crewline/protocol/commands';
import type { Store } from './store/store.ts';

export interface Config {
  edition: Edition; version: string; demo: boolean;
  /** Everything Crewline writes lives here: database, mirrors, worktrees, logs, attachments, key. */
  dataDir: string;
  host: string; port: number;
  /** Extra origins allowed to open the app, for example https://crewline.example.com behind a proxy. */
  origins: string[]; trustProxy: boolean;
  /** How far an agent can reach, shown to the person in plain words. */
  isolation: 'local' | 'user' | 'container';
  webDir: string | null;
  demoSpeed: number;
  /** What people type here to run Crewline, for example `npm start --`. `crewline` when it isn't known. */
  program?: string;
}

// ---------------------------------------------------------------- git

export interface Worktree { path: string; branch: string; baseSha: string }
export interface Submission {
  baseSha: string; headSha: string; treeSha: string; commits: number; added: number; removed: number;
  files: Candidate['files'];
  /** Hygiene problems that send the work straight back: uncommitted changes, conflict markers, a secret, no commits, history rewritten. */
  problems: string[];
}
export type Combined = { ok: true; sha: string; treeSha: string; base: string } | { ok: false; conflict: string[]; base: string };
export type Pushed = { ok: true } | { ok: false; reason: 'moved' | 'rejected' | 'dirty' | 'busy' | 'offline'; detail: string };

/**
 * Only this module runs git, and only it holds credentials. A project has a bare mirror in the data folder.
 * Agents work in worktrees (or clones) that have no remote and no credentials.
 */
export interface GitService {
  inspect(source: string): Promise<ProjectSuggestion>;
  folders(path?: string): Promise<FolderList>;
  /** Makes the mirror, or brings it up to date, and returns the latest commit on the branch. */
  sync(project: Project, branch?: string): Promise<string>;
  /**
   * Call it again for the same attempt to keep the work and hand the agent a newer version of the project's branch (`from`), under that
   * branch's own name, so it can merge or rebase onto it. `submit` then compares with the newest version the work contains.
   */
  createWorktree(project: Project, opts: { attemptId: string; branch: string; from: string; /** What the work is compared with, when that isn't where it starts. */ base?: string }): Promise<Worktree>;
  /** Removes the locks that an agent's own git left in its folder when it was ended halfway. Only while nothing works there. */
  unlock(project: Project, worktree: string): Promise<void>;
  /** A throwaway checkout of one exact commit, with no link back. For checks and reviews. */
  checkout(project: Project, sha: string, label: string): Promise<{ path: string; dispose(): Promise<void> }>;
  /** Saves the working folder, untracked files included, without touching the agent's own index or branch. Returns the tree they make, which is the same whenever the files are, or null when nothing changed. */
  snapshot(project: Project, worktree: string, ref: string): Promise<string | null>;
  restore(project: Project, worktree: string, ref: string): Promise<void>;
  /** Freezes what the agent has committed, brings it into the mirror and looks it over. */
  submit(project: Project, worktree: string, baseSha: string): Promise<Submission>;
  /** The changes, file by file, between two commits in the mirror. */
  diff(project: Project, from: string, to: string): Promise<{ files: FileDiff[]; truncated: boolean }>;
  /** One file as it is in a commit in the mirror. Null when it isn't there. */
  file(project: Project, sha: string, path: string): Promise<string | null>;
  /** A throwaway commit: everything from `base`, and over it these files from `from`. For trying new tests on the code as it was. */
  overlay(project: Project, base: string, from: string, paths: string[]): Promise<string>;
  combine(project: Project, headSha: string, message: string, onto?: string): Promise<Combined>;
  /** Compare-and-swap: only moves the branch if it is still exactly `expectedBase`. */
  push(project: Project, sha: string, branch: string, expectedBase: string): Promise<Pushed>;
  /** Puts right what a merge into the person's own folder left there when Crewline was ended in the middle of it. */
  settle(project: Project): Promise<void>;
  /** Pushes a task branch for a pull request. Never the default branch. */
  pushBranch(project: Project, sha: string, branch: string): Promise<Pushed>;
  contains(project: Project, branch: string, sha: string): Promise<boolean>;
  /** `work` says what was made, for when it didn't come in as one merge. */
  revertCommit(project: Project, landedSha: string, message: string, onto?: string, work?: { base: string; head: string }): Promise<Combined>;
  removeWorktree(project: Project, path: string): Promise<void>;
  /** Deletes branches and worktrees that ended more than `days` ago. */
  prune(project: Project, days: number): Promise<number>;
}

export interface PullRequests {
  available(project: Project): Promise<boolean>;
  open(project: Project, branch: string, into: string, title: string, body: string, marker: string): Promise<{ url: string; number: number }>;
  state(project: Project, url: string): Promise<{ state: 'open' | 'merged' | 'closed'; sha: string | null }>;
}

// ---------------------------------------------------------------- checks

export interface CheckRunner {
  /** Runs an approved command in a clean checkout of one tree. Never sees Crewline's environment or credentials. */
  run(project: Project, check: Pick<CheckDef, 'command' | 'timeoutSec'>, sha: string, opts: { signal: AbortSignal; onOutput?: (chunk: string) => void; logId: string }): Promise<{ status: 'pass' | 'fail' | 'timeout' | 'error'; exitCode: number | null; ms: number; tail: string }>;
  log(logId: string): Promise<{ text: string; truncated: boolean }>;
}

// ---------------------------------------------------------------- engines and secrets

export interface Engines {
  list(): AgentProvider[];
  /** Null when the engine isn't known, or is turned off. */
  get(id: EngineId): AgentProvider | null;
  probe(id: EngineId): Promise<void>;
  probeAll(): Promise<void>;
  /** The allow-listed environment for one engine: PATH, home, locale, and only this engine's own key. */
  env(id: EngineId, home: string): Record<string, string>;
  launcher(opts: { home: string; workspace: string }): Launcher;
  /** Rebuilds the custom ones after a change in settings. */
  reload(): void;
}

export interface Vault {
  put(connectionId: string, secret: string): void;
  get(connectionId: string): string | null;
  remove(connectionId: string): void;
  /** Removes every stored secret, and anything that looks like one, from text that is about to be stored or shown. */
  redact(text: string): string;
}

// ---------------------------------------------------------------- the supervisor

/** Plain code, not a model. Decides what runs, when, and what each result means. */
export interface Supervisor {
  start(): Promise<void>;
  /** Snapshots what is running, stops the agents, and leaves everything ready to carry on. */
  stop(): Promise<void>;
  /**
   * Something changed. Safe to call as often as you like.
   * Commands only write down what a person chose, then wake the supervisor, which works out the rest from the rows: a new job in 'planning',
   * a decision marked 'answered' with its option, a paused or dropped job, a new builder. Work that has moved already is left alone.
   */
  wake(): void;
  /** Starts a job that takes a merge back out again. */
  revert?(landingId: string, by: Member): Promise<Job>;
  stopRun(runId: string, by: Member): Promise<void>;
  /** Passes a person's words to whoever is working on it. */
  say(jobId: string, taskId: string | null, messageId: string): Promise<void>;
  /** Handles one call from an agent, through the run's own token. */
  agentCall(runId: string, epoch: number, tool: string, input: unknown): Promise<{ text: string; isError?: boolean; endTurn?: boolean; images?: { mime: string; data: string }[] }>;
}

/** Hands out and checks the per-run tokens for the agent tools, and says how to reach them. */
export interface AgentDoor {
  issue(run: Run): { mcp: McpServerSpec[]; revoke(): void };
}

export interface StepSink {
  step(step: Step): void;
  live(runId: string, text: string): void;
}

export interface Files {
  save(name: string, mime: string, data: Uint8Array): Promise<{ id: string; name: string; mime: string; size: number }>;
  read(id: string): Promise<Uint8Array | null>;
}

// ---------------------------------------------------------------- putting it together

export interface Services {
  config: Config; store: Store; git: GitService; pulls: PullRequests; checks: CheckRunner; engines: Engines; vault: Vault;
  supervisor: Supervisor; door: AgentDoor; sink: StepSink; files: Files; updates: Updates;
  log(level: 'info' | 'warn' | 'error', message: string, extra?: Record<string, unknown>): void;
}

export interface Caller { member: Member; via: 'browser' | 'cli' }
export type Handlers = { [N in CommandName]?: (s: Services, input: CommandParsed<N>, by: Caller) => Promise<CommandOutput<N>> | CommandOutput<N> };
export class Refused extends Error {
  readonly status: 400 | 403 | 404 | 409 | 422;
  constructor(status: 400 | 403 | 404 | 409 | 422, message: string) { super(message); this.name = 'Refused'; this.status = status; }
}
export type { FileChange, Task, CheckResult };
