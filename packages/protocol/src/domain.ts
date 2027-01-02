import type { Access, EngineId, EngineModel, FailureCode, Probe, SessionRef, SupportTier, ToolKind } from './agent.ts';

/** Every stored row. `version` goes up by one on each change and guards against two writers. */
export interface Row { id: string; version: number; createdAt: string; updatedAt: string }

// ---------------------------------------------------------------- people

export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export interface Member extends Row { name: string; email: string | null; role: Role; disabledAt: string | null; lastSeenAt: string | null }

// ---------------------------------------------------------------- projects

/** What always stops for a person. A flag (tests edited, protected path) and high risk stop whatever is set here. */
export interface CheckWith {
  /** 'important' is the default: plans with more than one task, and every merge except small low-risk ones that are proved. */
  preset: 'everything' | 'important' | 'problems';
  /** Paths (globs) whose changes always need a person. */
  protectedPaths: string[];
  /** Ask before a new dependency lands. */
  dependencies: boolean;
}

export interface CheckDef {
  id: string; name: string; command: string;
  /** Must pass before anything lands. */
  required: boolean;
  timeoutSec: number;
  /** Goes up when the command or what is run before it changes, so old results are not reused. */
  version: number;
  /** A person must approve a check before Crewline runs it. Null while it is only suggested. */
  approvedBy: string | null;
}

export interface Project extends Row {
  name: string;
  /** Short prefix for job numbers, for example SHOP. */
  key: string;
  /** A folder on this machine, or a remote the server clones. */
  source: { kind: 'local'; path: string } | { kind: 'remote'; url: string };
  defaultBranch: string;
  landing: 'merge' | 'pull_request';
  checkWith: CheckWith;
  /** Run once in a fresh checkout before checks, for example `npm ci`. Approved like a check. */
  setup: { command: string; approvedBy: string | null; timeoutSec: number } | null;
  checks: CheckDef[];
  /** Globs of test files, so edits to existing tests can be flagged. */
  testPaths: string[];
  /** Files that clash easily (lockfiles, migrations). Tasks naming them run one after another. */
  exclusivePaths: string[];
  /** Short, curated facts given to every agent. */
  notes: string[];
  instructions: string;
  builderId: string | null; reviewerId: string | null; plannerId: string | null;
  isDemo: boolean;
  /** Set when the default branch broke after a merge. Nothing lands until a person unfreezes it. */
  frozenReason: string | null;
  jobCount: number;
  archivedAt: string | null;
}

// ---------------------------------------------------------------- crew

export type AgentRole = 'builder' | 'reviewer' | 'planner';
export interface Agent extends Row {
  name: string; role: AgentRole; engine: EngineId; model: string | null; effort: string | null;
  instructions: string; access: Access; paused: boolean; archivedAt: string | null;
}

export interface Engine extends Row {
  /** Which engine this is. The row has an id of its own. */
  engine: EngineId; label: string; tier: SupportTier; enabled: boolean;
  /** For custom ACP agents and local model servers. Never holds a secret. */
  config: { command?: string; args?: string[]; baseUrl?: string; provider?: string };
  setup: { install: string; signIn?: string; docs: string; terms?: string };
  probe: Probe | null; probedAt: string | null;
  limits: { name: string; status: 'ok' | 'warning' | 'reached'; usedFraction?: number; resetsAt?: string }[];
}

/** A stored credential. The secret itself never leaves the server. */
export interface Connection extends Row {
  kind: 'github' | 'anthropic' | 'openai' | 'google' | 'openai-compatible';
  label: string; hint: string; baseUrl: string | null; ok: boolean | null; checkedAt: string | null; problem: string | null;
}

// ---------------------------------------------------------------- jobs and tasks

/** A job is one thing somebody asked for. */
export type JobState = 'planning' | 'plan_ready' | 'active' | 'done' | 'dropped';
export interface Job extends Row {
  projectId: string; num: number; title: string; ask: string; state: JobState;
  ownerId: string; paused: boolean;
  planMode: 'auto' | 'always' | 'never';
  builderId: string | null; baseBranch: string;
  /** What the job came to, in plain words, once something is ready to look at. */
  summary: string | null;
  plan: Plan | null;
  attachments: Attachment[];
  usage: UsageTotal; budgetUsd: number | null; budgetTokens: number | null;
  doneAt: string | null;
}
export interface Attachment { id: string; name: string; mime: string; size: number }
export interface Plan {
  version: number; goal: string; acceptance: Criterion[]; tasks: PlannedTask[]; decisions: string[]; notDoing: string[];
  approvedBy: string | null;
}
export interface PlannedTask { key: string; title: string; contract: Contract; dependsOn: string[] }

export interface Criterion {
  id: string; text: string;
  /** `check:<id>` a named project check, `test` a test that covers it, `person` only a person can judge. */
  proof: `check:${string}` | 'test' | 'person';
}
export type Risk = 'low' | 'normal' | 'high';
export interface Contract {
  goal: string; acceptance: Criterion[]; outOfScope: string[]; expectedPaths: string[];
  provides: { name: string; shape: string }[]; consumes: { name: string; from: string }[];
  risk: Risk;
}

export type Phase = 'draft' | 'ready' | 'building' | 'proving' | 'reviewing' | 'approving' | 'landing' | 'done' | 'dropped';
export type HoldKind = 'question' | 'permission' | 'budget' | 'limit' | 'stuck' | 'paused' | 'dispute' | 'environment';
export interface Hold { kind: HoldKind; reason: string; since: string; until: string | null }
export interface Counters { attempts: number; repairs: number; reviews: number; ejects: number; moved: number; infra: number }

export interface Task extends Row {
  projectId: string; jobId: string; num: number; title: string;
  contract: Contract; contractVersion: number;
  phase: Phase; hold: Hold | null; counters: Counters;
  dependsOn: string[];
  builderId: string; reviewerId: string | null;
  attemptId: string | null; candidateId: string | null; branch: string | null;
  /** The agent's own checklist. Shown as the agent's words, never as proof. */
  checklist: { text: string; done: boolean }[];
  /** The latest real thing that happened, as a sentence, and when. */
  activity: string | null; activityAt: string | null;
  /** Findings, failures or a person's words waiting for the builder's next turn. */
  feedback: Feedback[];
  doneAt: string | null; landedSha: string | null;
}
export interface Feedback { from: 'check' | 'review' | 'person' | 'landing' | 'system'; text: string; at: string; files?: Attachment[];
  /** Good to know, but no reason to send back work that is handed in already. */
  note?: true }

export interface Attempt extends Row {
  taskId: string; n: number; branch: string; worktree: string; builderId: string; engine: EngineId;
  /** The commit this work started from. */
  baseSha?: string | null;
  status: 'active' | 'submitted' | 'landed' | 'superseded' | 'abandoned';
  /** Goes up whenever a run takes over. Commands from an older epoch are refused. */
  epoch: number; session: SessionRef | null; handoff: Handoff | null; snapshots: number;
}
export interface Handoff { understanding: string; done: string[]; failed: string[]; uncertain: string[]; next: string }

export type RunKind = 'plan' | 'build' | 'review' | 'chat';
export type RunOutcome = 'completed' | 'infra' | 'stalled' | 'limit' | 'budget' | 'interrupted' | 'cancelled' | 'auth';
export interface Run extends Row {
  kind: RunKind; projectId: string; jobId: string; taskId: string | null; attemptId: string | null; candidateId: string | null;
  agentId: string; agentName: string; engine: EngineId; model: string | null;
  epoch: number; status: 'queued' | 'starting' | 'running' | 'ended'; outcome: RunOutcome | null; error: string | null;
  failure: FailureCode | null;
  session: SessionRef | null; pid: number | null; leaseUntil: string | null;
  startedAt: string | null; endedAt: string | null; lastEventAt: string | null; steps: number;
  usage: UsageTotal;
}
export interface UsageTotal {
  input: number; cacheRead: number; cacheWrite: number; output: number;
  /** Null means nobody reported a cost. Never show it as zero. */
  costUsd: number | null; costBasis: 'provider-reported' | 'client-estimate' | null;
}

/** One line of what an agent did. High volume: kept outside the event log and the snapshot. */
export interface Step {
  runId: string; n: number; at: string;
  kind: 'message' | 'reasoning' | 'tool' | 'notice' | 'note' | 'plan';
  tool: ToolKind | null; name: string | null; title: string; body: string | null;
  status: 'running' | 'ok' | 'failed' | 'denied' | 'cancelled' | null; exitCode: number | null; ms: number | null;
}

// ---------------------------------------------------------------- proof

export type Flag = 'tests-changed' | 'protected-path' | 'dependency' | 'large' | 'check-config' | 'binary' | 'no-checks';
/** A frozen piece of work. A new commit is a new candidate and starts with no proof. */
export interface Candidate extends Row {
  taskId: string; jobId: string; attemptId: string; n: number; baseSha: string; headSha: string; treeSha: string; contractVersion: number;
  summary: string; files: { path: string; change: FileState; added: number; removed: number }[];
  added: number; removed: number; commits: number; flags: Flag[];
  /** The files behind a flag, where it is about files. */
  flagged?: Partial<Record<Flag, string[]>>;
  /** What the builder says proves each criterion. Crewline checks it; on its own it proves nothing. */
  claims: { criterionId: string; checkId: string | null; files: string[]; note: string }[];
  /** Files worth reading first, chosen by the builder. */
  startHere: { path: string; why: string }[];
  voided: boolean;
}
export type FileState = 'added' | 'modified' | 'deleted' | 'renamed';

export interface CheckResult extends Row {
  projectId: string; taskId: string; checkId: string; checkVersion: number; name: string; treeSha: string;
  /**
   * 'candidate' the branch by itself, 'combined' merged with the latest default branch, 'base' the default branch alone,
   * 'without' the code as it was with only the new tests added, where a test that shows something has to fail.
   */
  on: 'candidate' | 'combined' | 'base' | 'without';
  status: 'queued' | 'running' | 'pass' | 'fail' | 'timeout' | 'error'; flaky: boolean; reused: boolean;
  exitCode: number | null; ms: number | null; tail: string | null; logId: string | null;
}

export interface Finding {
  id: string; severity: 'blocking' | 'advice'; file: string | null; line: number | null; claim: string;
  evidence: { kind: 'failing_command' | 'criterion' | 'reasoning'; detail: string };
  topic: 'correctness' | 'security' | 'data-loss' | 'other';
  /** Whether Crewline saw the command fail itself. Null when it may not or could not run it, so a person has to judge. */
  confirmed: boolean | null;
  answer: { kind: 'fixed' | 'disputed'; why: string } | null;
  waivedBy: string | null;
}
export interface Review extends Row {
  taskId: string; candidateId: string; runId: string; reviewerId: string; reviewerName: string; engine: EngineId; round: number;
  status: 'running' | 'done' | 'failed'; verdict: 'clear' | 'blocking' | null;
  criteria: { id: string; met: boolean; evidence: string }[]; findings: Finding[];
}

export interface Landing extends Row {
  projectId: string; taskId: string; candidateId: string; target: string; expectedBase: string | null; combinedSha: string | null;
  status: 'queued' | 'combining' | 'proving' | 'pushing' | 'landed' | 'ejected' | 'pr_open'; reason: string | null;
  approvedBy: string | null; rule: string; prUrl: string | null; revertedBy: string | null; landedAt: string | null;
}

// ---------------------------------------------------------------- needs you

export type DecisionKind = 'plan' | 'question' | 'permission' | 'land' | 'budget' | 'stuck' | 'dispute' | 'environment' | 'check' | 'frozen';
/** One thing waiting for a person. This is the only inbox. */
export interface Decision extends Row {
  kind: DecisionKind; projectId: string; jobId: string | null; taskId: string | null; runId: string | null; candidateId: string | null;
  title: string; detail: string;
  options: { id: string; label: string; hint?: string; needsText?: boolean }[];
  suggested: string | null; allowText: boolean;
  payload: { command?: string; paths?: string[]; cwd?: string; planVersion?: number; checkId?: string; resumeAt?: string;
    /** The branch that broke, or the engine that can't work, when that is what this is about. */
    branch?: string; engine?: EngineId;
    /** It is the limit for the whole crew that is used up, not only what this job may use. */
    daily?: boolean } | null;
  status: 'open' | 'answered' | 'expired'; snoozedUntil: string | null;
  answer: { option: string; text: string | null; by: string; at: string } | null;
}

export interface Message extends Row {
  jobId: string; taskId: string | null; from: { kind: 'person' | 'agent' | 'system'; id: string; name: string }; text: string;
  attachments: Attachment[];
  /** What a person meant it as, when they said so: something to know, or something that has to change. */
  intent?: 'note' | 'change';
  /** For a person's note to an agent: whether it reached it, and how. Null when no agent has to read it. */
  delivery: 'queued' | 'delivered' | 'next-turn' | null;
}

export interface Settings extends Row {
  /** Agents working at once, across every project. */
  maxRunning: number; maxPerProject: number;
  /** Minutes with no sign of life before a run is nudged, then restarted. */
  quietMinutes: number;
  dailyBudgetUsd: number | null;
  instructions: string;
  /** How many days the steps of finished runs are kept. 30 when it isn't set. */
  keepStepsDays?: number;
  /** Looks once a day whether there is a newer Crewline. Yes when it isn't set. */
  checkUpdates?: boolean;
}

// ---------------------------------------------------------------- tables

export interface Tables {
  member: Member; project: Project; agent: Agent; engine: Engine; connection: Connection; job: Job; task: Task; attempt: Attempt;
  run: Run; candidate: Candidate; check_result: CheckResult; review: Review; landing: Landing; decision: Decision; message: Message; settings: Settings;
}
export type TableName = keyof Tables;
export const TABLES = ['member', 'project', 'agent', 'engine', 'connection', 'job', 'task', 'attempt', 'run', 'candidate', 'check_result', 'review',
  'landing', 'decision', 'message', 'settings'] as const satisfies readonly TableName[];

export const NO_USAGE: UsageTotal = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: null, costBasis: null };
export type { EngineModel };
