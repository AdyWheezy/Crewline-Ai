import type { Role } from './domain.ts';
import type { Flag, FileState, LogEventLite } from './lite.ts';
export type { Agent, AgentRole, Attempt, Candidate, Connection, Engine, Job, Member, Project, Role, Settings, Step, Task } from './domain.ts';

export type LogEntry = LogEventLite;
export interface FolderList { path: string; parent: string | null; folders: { name: string; path: string; isRepo: boolean }[] }
export interface ProjectSuggestion {
  ok: boolean; problem: string | null; name: string; kind: 'local' | 'remote'; defaultBranch: string | null;
  /** Suggested from files in the repository. Nothing runs until a person approves it. */
  setup: string | null; checks: { name: string; command: string; why: string }[];
  /** Settings, hooks and MCP servers for coding agents found in the repository. */
  agentConfig: string[]; dirty: boolean;
}
export interface FileDiff {
  path: string; oldPath: string | null; change: FileState; added: number; removed: number; binary: boolean; generated: boolean;
  /** Unified diff of this one file. Null when it's binary or too large. */
  patch: string | null;
}
/** An invite nobody has used yet. Its id can't open anything. */
export interface Invite { id: string; role: Exclude<Role, 'owner'>; label: string; by: string; expiresAt: string }
export interface SearchHit { kind: 'job' | 'task' | 'message' | 'project' | 'agent'; id: string; jobId: string | null; projectId: string | null; title: string; snippet: string; at: string }
export interface UsageLine { key: string; label: string; input: number; cacheRead: number; cacheWrite: number; output: number; costUsd: number | null; runs: number }
export interface UsageReport {
  days: { day: string; input: number; output: number; cacheRead: number; cacheWrite: number; runs: number; costUsd: number | null }[];
  byEngine: UsageLine[]; byAgent: UsageLine[]; byProject: UsageLine[];
  /** How the builder and reviewer pairs did. */
  pairs: { builder: string; reviewer: string; reviews: number; findings: number; confirmed: number; waived: number }[];
  landed: number; sentBack: number; costPerLandedUsd: number | null; unreportedRuns: number;
}
export interface Doctor { ok: boolean; items: { id: string; label: string; state: 'ok' | 'warning' | 'problem'; detail: string; fix: string | null }[] }
/** Whether there is a newer Crewline where this one came from, and how the change to it is going. */
export interface UpdateStatus {
  /** `source` was cloned with git and can update itself. The others say how it is done from outside. */
  kind: 'source' | 'container' | 'package';
  version: string; commit: string | null; branch: string | null;
  /** The address it came from, without a name or password. */
  from: string | null;
  state: 'idle' | 'checking' | 'building' | 'restarting'; step: string | null;
  checkedAt: string | null;
  /** How many changes this one is behind. Null when that isn't known: look at `newest` then. */
  behind: number | null;
  newest: { commit: string; title: string | null; at: string | null } | null;
  changes: { commit: string; title: string; at: string }[];
  /** Why it can't look, or can't update by itself. `detail` is what the program said. */
  problem: string | null; detail: string | null;
  /** The button works. */
  can: boolean;
  /** What to type instead. */
  command: string | null;
  last: { from: string; to: string; at: string; ok: boolean } | null;
}
export type { Flag };
