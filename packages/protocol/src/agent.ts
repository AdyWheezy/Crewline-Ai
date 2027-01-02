/**
 * The provider contract. Everything Crewline knows about a coding agent goes through here,
 * so nothing outside packages/adapters may mention a vendor's protocol.
 */
export type EngineId = 'claude' | 'codex' | 'opencode' | 'demo' | `acp:${string}`;
export type SupportTier = 'supported' | 'experimental' | 'demo';

/** A session belongs to one engine and one folder. Never resume it with another engine. */
export interface SessionRef { engine: EngineId; nativeId: string; cwd: string }

export interface Capabilities {
  resume: 'yes' | 'replays-history' | 'no';
  /** Whether a person can be asked in the middle of a turn. */
  approvals: 'interactive' | 'preset-only';
  systemPrompt: 'append' | 'prompt-only';
  mcp: { stdio: boolean; http: boolean };
  models: 'listed' | 'free-text' | 'fixed';
  /** Whether a note can reach the agent while it is working. */
  steer: boolean;
  usage: 'per-model' | 'per-turn' | 'context-only' | 'none';
  cost: 'reported' | 'estimated' | 'none';
  /** Whether read-only access is enforced by the engine, or only asked for. */
  readOnly: 'enforced' | 'requested';
  /** Whether it can be stopped from loading settings, hooks and MCP servers that a repository brings with it. */
  ignoresRepoConfig: 'yes' | 'partly' | 'no';
}

export interface EngineModel { id: string; label: string; efforts?: string[]; contextTokens?: number }

export interface Probe {
  installed: boolean;
  version?: string;
  /** False when the version is outside the range the adapter was tested with. A warning, not a block. */
  versionOk?: boolean;
  /** The kind of sign-in only. Never a token, a key or an email address. */
  auth: 'api-key' | 'subscription' | 'local' | 'signed-out' | 'unknown';
  capabilities: Capabilities;
  models: EngineModel[];
  problems: { code: string; message: string; fix?: string }[];
}

export type Access = 'read-only' | 'workspace-write' | 'full';

export type McpServerSpec = { name: string } & (
  | { type: 'http'; url: string; headers: Record<string, string> }
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> });

export interface SessionSpec {
  runId: string;
  cwd: string;
  model?: string;
  effort?: string;
  instructions: string;
  access: Access;
  resume?: SessionRef;
  /** Crewline's own tools. The token inside is per run and dies with it. */
  mcpServers: McpServerSpec[];
  /** Built from an allow-list. The server's own environment is never passed on. */
  env: Record<string, string>;
  launch: Launcher;
}

export interface LaunchCommand { file: string; args: string[]; cwd: string; env: Record<string, string>; signal?: AbortSignal }
export type Launcher = (cmd: LaunchCommand) => AgentProcess;
export interface AgentProcess {
  pid: number | undefined;
  stdin: NodeJS.WritableStream; stdout: NodeJS.ReadableStream; stderr: NodeJS.ReadableStream;
  exited: Promise<{ code: number | null; signal: string | null }>;
  /** Ends the whole process tree. */
  kill(): Promise<void>;
}

export type ToolKind = 'read' | 'edit' | 'execute' | 'search' | 'fetch' | 'mcp' | 'subagent' | 'other';

export interface PermissionRequest {
  id: string; toolId?: string; kind: ToolKind; title: string;
  command?: string; paths?: string[]; url?: string; diff?: string; input?: unknown;
}
export type PermissionAnswer = { allow: true; remember?: 'session' } | { allow: false; reason: string; stop?: boolean };

export interface Host {
  /** Crewline's policy decides first; a person is asked only when it says "ask". */
  decide(req: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
}

export interface AgentProvider {
  readonly id: EngineId;
  readonly label: string;
  readonly tier: SupportTier;
  /** How to install and sign in, as commands the person runs themselves. */
  readonly setup: { install: string; signIn?: string; docs: string; terms?: string };
  /** No model call and no cost. Safe at start-up and from a "Check again" button. */
  probe(env: Record<string, string>, launch: Launcher): Promise<Probe>;
  open(spec: SessionSpec, host: Host, signal: AbortSignal): Promise<AgentSession>;
}

export interface AgentSession {
  readonly ref: SessionRef;
  readonly capabilities: Capabilities;
  /** One turn. Always ends with exactly one turn.completed, including when stopped or crashed. */
  prompt(input: PromptPart[], signal: AbortSignal): AsyncIterable<AgentEvent>;
  steer?(input: PromptPart[]): Promise<void>;
  /** Ends the session and leaves no process behind. */
  close(): Promise<void>;
}
export type PromptPart = { type: 'text'; text: string } | { type: 'image'; mime: string; data: string };

export type FileChange = { path: string; change: 'add' | 'edit' | 'delete' | 'move'; diff?: string };

export type FailureCode =
  | 'auth' | 'limit' | 'overloaded' | 'model' | 'context-full' | 'refused' | 'turn-limit' | 'protocol' | 'crashed' | 'unknown';
export type TurnOutcome =
  | { status: 'done'; text: string }
  | { status: 'stopped' }
  | { status: 'failed'; code: FailureCode; message: string; retryAt?: string };

export interface TokenUsage {
  model: string | null;
  /** 'cumulative' replaces the last reading for this session and model; the others add up. */
  scope: 'call' | 'turn' | 'cumulative';
  /** Input that was neither read from nor written to a cache. */
  input: number; cacheRead: number; cacheWrite: number;
  /** Includes reasoning. */
  output: number; reasoning?: number;
  cost?: { usd: number; basis: 'provider-reported' | 'client-estimate' };
}

export type AgentEvent = { childOf?: string } & (
  | { type: 'session.started'; ref: SessionRef; model?: string; version?: string }
  | { type: 'message.delta'; id: string; text: string }
  | { type: 'message.completed'; id: string; text: string; final?: boolean }
  | { type: 'reasoning'; id: string; text: string }
  | { type: 'tool.started'; id: string; kind: ToolKind; name: string; title: string; input?: unknown }
  | { type: 'tool.output'; id: string; chunk: string }
  | { type: 'tool.completed'; id: string; status: 'ok' | 'failed' | 'denied' | 'cancelled'; output?: string; exitCode?: number; files?: FileChange[] }
  | { type: 'plan.updated'; steps: { text: string; status: 'pending' | 'active' | 'done' }[] }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'context'; usedTokens: number; windowTokens?: number }
  | { type: 'limit'; name: string; status: 'ok' | 'warning' | 'reached'; usedFraction?: number; resetsAt?: string }
  | { type: 'notice'; level: 'info' | 'warning'; code: string; message: string }
  | { type: 'turn.completed'; outcome: TurnOutcome });
