import { execFile } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Config } from './config.ts';
import type { ToolDef } from './agentTools.ts';
import type { Agent, Usage } from './store.ts';
import { idleBrowsers } from './idleBrowser.ts';
import type { Identity } from './sandbox.ts';
import type { RunSkill } from './skills.ts';

/** One agent turn: everything a runner needs, and nothing about how Crewline stores it. */
export type RunInput = {
  agent: Agent;
  kind: string;
  /** The task as the person or lead wrote it. */
  task: string;
  /** The full prompt: task plus context (thread, card, board). */
  prompt: string;
  /** Crewline rules and the agent's own instructions. */
  systemAppend: string;
  model: string;
  cwd: string;
  /** The system user this agent runs as in the sandbox, or null when not sandboxing. */
  identity: Identity | null;
  /** True when cwd is a clone the agent may change. */
  canWrite: boolean;
  cardId: string | null;
  team: Agent[];
  tools: ToolDef[];
  /** Calls a Crewline tool on behalf of this run. */
  call: (name: string, args: Record<string, unknown>) => Promise<string>;
  resume: string | null;
  maxTurns: number;
  signal: AbortSignal;
  /** Skills turned on for this agent: skills-only plugin folders, and any environment their scripts read. */
  skills?: RunSkill[];
  /** Told about each thing the agent does, as it happens. */
  onStep?: (step: StepInput) => void;
  /** Told where the Claude plan's limits stand, when Claude Code says. */
  onLimit?: (limit: { type: string; status: string; used: number | null; resets: number | null }) => void;
  /** Told the session's id as soon as it starts, so a run that is cut off can be continued. */
  onSession?: (id: string) => void;
};

/** One thing an agent did: something it said, a tool it called (text is the call, in short), or the tool's answer. */
export type StepInput = { kind: 'text' | 'tool' | 'result' | 'note'; tool?: string; text: string; ok?: boolean };

export type RunOutput = {
  sessionId: string | null;
  result: string;
  turns: number;
  error: string | null;
  /**
   * What the run used, per model: counted from the replies as they arrived, and (reported) what Claude Code said
   * at the end, which for a resumed session may cover the session's earlier runs too.
   */
  usage?: { counted: Usage[]; reported: Usage[] };
};

const STEP_TEXT = 4000;
const STEP_CALL = 1200;
const STEP_RESULT = 2400;
export const stepResult = (s: string): string => clip(s, STEP_RESULT);
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more characters)` : s);

/** A tool call in one or two lines: the command, the file, the pattern, or the arguments that matter. */
export function describeCall(name: string, input: Record<string, unknown>, cwd = ''): { tool: string; text: string } {
  const rel = (p: unknown) => { const v = String(p ?? ''); return cwd && v.startsWith(cwd) ? v.slice(cwd.length).replace(/^[\\/]+/, '') || '.' : v; };
  const tool = name.replace(/^mcp__crewline__/, '').replace(/^mcp__browser__/, '');
  const one = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
  let text: string;
  switch (name) {
    case 'Bash': text = String(input.command ?? ''); break;
    case 'Read': text = rel(input.file_path) + (input.offset ? ` (from line ${input.offset})` : ''); break;
    case 'Write': text = rel(input.file_path) + (typeof input.content === 'string' ? ` (${input.content.split('\n').length} lines)` : ''); break;
    case 'Edit': text = rel(input.file_path); break;
    case 'Glob': text = one(input.pattern) + (input.path ? ` in ${rel(input.path)}` : ''); break;
    case 'Grep': text = one(input.pattern) + (input.path ? ` in ${rel(input.path)}` : '') + (input.glob ? ` (${one(input.glob)})` : ''); break;
    case 'WebSearch': text = one(input.query); break;
    case 'WebFetch': text = one(input.url); break;
    case 'Skill': text = one(input.skill) + (input.args ? ' ' + one(input.args) : ''); break;
    case 'TodoWrite': {
      const todos = Array.isArray(input.todos) ? (input.todos as { content?: string; status?: string }[]) : [];
      text = todos.map((t) => `${t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]'} ${one(t.content)}`).join('\n');
      break;
    }
    default: {
      // Crewline's own tools, the browser's, and anything else: the arguments, shortest first.
      const parts = Object.entries(input ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${k}: ${typeof v === 'string' ? one(v) : JSON.stringify(v)}`).sort((a, b) => a.length - b.length);
      text = parts.join('\n');
    }
  }
  return { tool, text: clip(text, STEP_CALL) };
}

/** A tool's answer as text: images and other blocks are named, not kept. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b: { type?: string; text?: string }) => (b?.type === 'text' ? String(b.text ?? '') : b?.type ? `[${b.type}]` : '')).filter(Boolean).join('\n');
}

const usageOf = (model: string): Usage => ({ model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, cost: 0 });

export interface AgentRunner {
  readonly name: string;
  /** True when agents get a headless browser (browser_* tools). */
  readonly browser?: boolean;
  run(input: RunInput): Promise<RunOutput>;
}

// ---------------------------------------------------------------------------
// Real agents: Claude Code through the Agent SDK, on the owner's subscription.
// ---------------------------------------------------------------------------

const CODE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'WebSearch', 'WebFetch', 'TodoWrite'];
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite'];
/** Crewline pushes and merges; agents never need to, and have no credentials to try. */
const NEVER = /(^|[;&|(\s`])git\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*(push|remote)\b/;

/**
 * How Claude Code decides on tool calls. Normally it runs in "don't ask" mode: shell commands it can't check
 * ahead of time (scripts fed in with a heredoc, for example) are refused. With full shell access, which the owner
 * grants, every command is allowed: the agent's own system user and its 700 card folder are the limit.
 */
export function permissionOptions(agent: { shellAccess?: string }, builtins: string[], canWrite: boolean) {
  const base = {
    tools: builtins,
    allowedTools: [...builtins, 'mcp__crewline__*', 'mcp__browser__*'],
    disallowedTools: ['Bash(git push:*)', 'Bash(git remote:*)'],
  };
  if (!(canWrite && agent.shellAccess === 'full')) return { ...base, permissionMode: 'dontAsk' as const };
  const allowed = new Set(builtins);
  return {
    ...base,
    permissionMode: 'default' as const,
    canUseTool: async (toolName: string, input: Record<string, unknown>) => {
      if (toolName.startsWith('mcp__crewline__') || toolName.startsWith('mcp__browser__')) return { behavior: 'allow' as const, updatedInput: input };
      if (!allowed.has(toolName)) return { behavior: 'deny' as const, message: `${toolName} isn't available in Crewline.` };
      if (toolName === 'Bash' && NEVER.test(String(input.command ?? ''))) {
        return { behavior: 'deny' as const, message: 'Crewline pushes your branch for you when you call submit_for_review. Do not push or change remotes.' };
      }
      return { behavior: 'allow' as const, updatedInput: input };
    },
  };
}

/**
 * How an agent's skills reach Claude Code: each is a local, skills-only plugin, and only those skills are offered
 * (not any a repository brings with it). Agents without skills get neither, and no Skill tool.
 */
const INSTRUCTIONS_MAX = 40_000;

/**
 * The repository's CLAUDE.md, as text for the system prompt. Read by the server from a folder an agent may control, so
 * it must be a plain file: never a link (which could point at the server's own secrets), and never a hard link to
 * another file. Empty when there is none.
 */
export function projectInstructions(cwd: string): string {
  let fd: number;
  try {
    fd = openSync(path.join(cwd, 'CLAUDE.md'), constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
  } catch {
    return '';
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) return '';
    const buf = Buffer.alloc(Math.min(info.size, INSTRUCTIONS_MAX));
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString('utf8').trim();
    return text ? `\n\n# The project's CLAUDE.md\n\n${text}` : '';
  } catch {
    return '';
  } finally {
    closeSync(fd);
  }
}

export function skillOptions(skills: RunSkill[]): { plugins?: { type: 'local'; path: string; skipMcpDiscovery: boolean }[]; skills?: string[] } {
  if (!skills.length) return {};
  return {
    plugins: skills.map((k) => ({ type: 'local' as const, path: k.dir, skipMcpDiscovery: true })),
    skills: skills.flatMap((k) => [`${k.name}:${k.name}`, k.name]),
  };
}

/** Wakes the agent's browser before a browser call, and lets it be paused again afterwards. */
function browserHooks(uid: number) {
  const matcher = 'mcp__browser__.*';
  const done = async () => { idleBrowsers.end(uid); return {}; };
  return {
    PreToolUse: [{ matcher, hooks: [async () => { await idleBrowsers.begin(uid); return {}; }] }],
    PostToolUse: [{ matcher, hooks: [done] }],
    PostToolUseFailure: [{ matcher, hooks: [done] }],
  };
}

export class ClaudeRunner implements AgentRunner {
  readonly name = 'claude';
  readonly browser = Object.keys(browserServer('', null)).length > 0;
  private cfg: Config;
  private sdk: Promise<typeof import('@anthropic-ai/claude-agent-sdk')>;

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.sdk = import('@anthropic-ai/claude-agent-sdk');
  }

  async run(input: RunInput): Promise<RunOutput> {
    const { query, tool, createSdkMcpServer } = await this.sdk;
    const crewline = createSdkMcpServer({
      name: 'crewline',
      version: '1.0.0',
      alwaysLoad: true,
      tools: input.tools.map((t) =>
        tool(t.name, t.description, t.shape, async (args: Record<string, unknown>) => {
          try {
            return { content: [{ type: 'text' as const, text: await input.call(t.name, args) }] };
          } catch (err) {
            return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
          }
        }),
      ),
    });
    const skills = input.skills ?? [];
    // A look at another agent's run judges its steps: no files, no shell, no browser.
    const look = input.kind === 'lookin';
    const builtins = look ? [] : [...(input.canWrite ? CODE_TOOLS : READ_TOOLS), ...(skills.length ? ['Skill'] : [])];
    const controller = new AbortController();
    input.signal.addEventListener('abort', () => controller.abort(), { once: true });

    let sessionId: string | null = input.resume;
    let result = '';
    let turns = 0;
    let error: string | null = null;
    const step = (s: StepInput) => { try { input.onStep?.(s); } catch { /* watching never stops the work */ } };
    // Each reply from the model arrives as one message per block, all with the reply's id and usage: counted once.
    const replies = new Map<string, { model: string; input: number; output: number; cacheRead: number; cacheWrite: number }>();
    let reported: Usage[] = [];
    const q = query({
      prompt: input.prompt,
      options: {
        model: input.model,
        cwd: input.cwd,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: input.systemAppend + projectInstructions(input.cwd) },
        ...permissionOptions(input.agent, builtins, input.canWrite),
        // Check-ins read the board and never open a page, so they start without a browser and think less.
        mcpServers: { crewline, ...(input.kind === 'checkin' || look ? {} : browserServer(input.cwd, input.identity)) },
        ...(input.kind === 'checkin' ? { effort: 'low' as const } : {}),
        ...(input.identity ? { hooks: browserHooks(input.identity.uid) } : {}),
        maxTurns: input.maxTurns,
        resume: input.resume ?? undefined,
        abortController: controller,
        // No settings from the checkout (or anywhere on disk). A branch's .claude/settings.json is written by whoever
        // pushed it, a remote agent included: its hooks would run, and its env could point Claude Code (and the
        // token) at another server, in the session of whoever opens the branch. The repository's CLAUDE.md still
        // reaches the agent, as text (projectInstructions).
        settingSources: [],
        ...skillOptions(skills),
        env: { ...this.agentEnv(input.agent, input.identity), ...Object.assign({}, ...skills.map((k) => k.env)) },
        pathToClaudeCodeExecutable: input.identity ? this.cfg.agentLauncher : undefined,
        stderr: (data: string) => {
          if (/error/i.test(data)) console.error(`[agent ${input.agent.id}] ${data.trim().slice(0, 500)}`);
        },
      },
    });
    try {
      for await (const message of q) {
        if (message.type === 'system' && message.subtype === 'init') {
          sessionId = message.session_id;
          try { input.onSession?.(message.session_id); } catch { /* saving it never stops the work */ }
        }
        if (message.type === 'assistant') {
          const m = message.message as unknown as { id?: string; model?: string; usage?: Record<string, number | null | undefined>; content?: unknown };
          if (m.id && m.usage && m.model && m.model !== '<synthetic>') {
            const seen = replies.get(m.id);
            const n = (k: string) => Number(m.usage![k] ?? 0) || 0;
            replies.set(m.id, {
              model: m.model, input: Math.max(seen?.input ?? 0, n('input_tokens')), output: Math.max(seen?.output ?? 0, n('output_tokens')),
              cacheRead: Math.max(seen?.cacheRead ?? 0, n('cache_read_input_tokens')), cacheWrite: Math.max(seen?.cacheWrite ?? 0, n('cache_creation_input_tokens')),
            });
          }
          for (const b of (Array.isArray(m.content) ? m.content : []) as { type?: string; text?: string; name?: string; input?: Record<string, unknown> }[]) {
            if (b.type === 'text' && b.text?.trim()) step({ kind: 'text', text: clip(b.text.trim(), STEP_TEXT) });
            else if (b.type === 'tool_use' && b.name) step({ kind: 'tool', ...describeCall(b.name, b.input ?? {}, input.cwd) });
          }
        }
        if ((message as { type: string }).type === 'rate_limit_event') {
          const info = (message as unknown as { rate_limit_info?: { status?: string; resetsAt?: number; rateLimitType?: string; utilization?: number } }).rate_limit_info;
          if (info?.rateLimitType) {
            // Claude Code gives the reset time in seconds, and how much is used as a fraction or a percentage.
            const used = typeof info.utilization === 'number' ? (info.utilization > 1 ? info.utilization / 100 : info.utilization) : null;
            try { input.onLimit?.({ type: info.rateLimitType, status: info.status ?? 'allowed', used, resets: info.resetsAt ? (info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt) : null }); } catch { /* a reading, never a reason to stop */ }
          }
        }
        if (message.type === 'user') {
          const content = (message.message as { content?: unknown }).content;
          for (const b of (Array.isArray(content) ? content : []) as { type?: string; content?: unknown; is_error?: boolean }[]) {
            if (b.type === 'tool_result') step({ kind: 'result', text: clip(resultText(b.content).trim(), STEP_RESULT), ok: !b.is_error });
          }
        }
        if (message.type === 'result') {
          const perModel = (message as { modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; costUSD?: number }> }).modelUsage ?? {};
          reported = Object.entries(perModel).map(([model, u]) => ({
            model, input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cacheRead: u.cacheReadInputTokens ?? 0, cacheWrite: u.cacheCreationInputTokens ?? 0, requests: 0, cost: u.costUSD ?? 0,
          }));
          sessionId = message.session_id;
          turns = message.num_turns;
          if (message.subtype === 'success' && !message.is_error) result = message.result;
          else error = 'errors' in message && message.errors?.length ? message.errors.join('; ') : `Run ended: ${message.subtype}`;
        }
      }
    } catch (err) {
      error = input.signal.aborted ? 'Stopped.' : err instanceof Error ? err.message : String(err);
    }
    const counted = new Map<string, Usage>();
    for (const r of replies.values()) {
      const u = counted.get(r.model) ?? usageOf(r.model);
      u.input += r.input; u.output += r.output; u.cacheRead += r.cacheRead; u.cacheWrite += r.cacheWrite; u.requests += 1;
      counted.set(r.model, u);
    }
    return { sessionId, result, turns, error, usage: { counted: [...counted.values()], reported } };
  }

  /** Only what Claude Code needs. The server's own secrets (database, GitHub) are not passed on. */
  private agentEnv(agent: Agent, identity: Identity | null): Record<string, string | undefined> {
    const home = identity ? identity.home : process.env.HOME || process.env.USERPROFILE;
    const email = `${agent.id}@agents.crewline.local`;
    return {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: identity?.tmp,
      USERPROFILE: process.env.USERPROFILE,
      SystemRoot: process.env.SystemRoot,
      LANG: 'C.UTF-8',
      TERM: 'dumb',
      CLAUDE_CODE_OAUTH_TOKEN: this.cfg.claudeToken,
      CLAUDE_AGENT_SDK_CLIENT_APP: 'crewline/0.2',
      DISABLE_AUTOUPDATER: '1',
      // Skills and tools that respect it (Impeccable does) send no telemetry.
      DO_NOT_TRACK: '1',
      GIT_AUTHOR_NAME: agent.name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: agent.name,
      GIT_COMMITTER_EMAIL: email,
      // Read by the launcher, which switches to the agent's own user before starting Claude Code.
      CLAUDE_REAL_BIN: identity ? realClaudeBinary() : undefined,
      CREWLINE_AGENT_UID: identity ? String(identity.uid) : undefined,
    };
  }
}

/**
 * Pages are drawn by the processor (there is no graphics card), and one animated page can take every core there is.
 * All agents' browsers share half of the cores, at a lower priority than the agents themselves.
 */
export function browserLimits(cores = os.cpus().length, usable = os.availableParallelism(), platform: string = process.platform): string[] {
  if (platform !== 'linux') return [];
  // With only some of the machine's cores to use, their numbers aren't known, so only the priority is set.
  const pin = cores > 1 && usable === cores ? ['taskset', '-c', `${Math.ceil(cores / 2)}-${cores - 1}`] : [];
  return [...pin, 'nice', '-n', '5'];
}

/** Where the server looks for a browser agents can drive. Set CREWLINE_BROWSER to use another, or to "off". */
const BROWSER_CANDIDATES = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];

/**
 * A headless browser for the agent (Playwright MCP): open pages, click, type, read the console and take screenshots,
 * which come back to the agent as images. It starts as part of Claude Code, so it runs as the agent's own user and
 * can open only the files that user can. The profile is kept in memory, and screenshots go to the agent's home,
 * not into the clone.
 */
export function browserServer(cwd: string, identity: Identity | null, env: NodeJS.ProcessEnv = process.env): Record<string, { type: 'stdio'; command: string; args: string[]; env?: Record<string, string> }> {
  const choice = env.CREWLINE_BROWSER?.trim();
  if (choice === 'off') return {};
  const exe = choice || BROWSER_CANDIDATES.find((p) => existsSync(p));
  if (!exe) return {};
  let cli: string;
  try {
    // The package exports only its API, so the CLI is found next to its package.json.
    cli = path.join(path.dirname(createRequire(import.meta.url).resolve('@playwright/mcp/package.json')), 'cli.js');
  } catch {
    return {};
  }
  const out = path.join(identity ? identity.home : cwd, '.crewline-browser');
  const [command, ...before] = [...(identity ? browserLimits() : []), process.execPath];
  return {
    browser: {
      type: 'stdio' as const,
      command,
      args: [...before, cli, '--headless', '--isolated', '--browser', 'chromium', '--executable-path', exe,
        // The container has no user namespaces for Chromium's own sandbox; the agent's system user is the limit.
        '--no-sandbox',
        // file:// pages (a mockup in the clone) are allowed; the agent can already read those files.
        '--allow-unrestricted-file-access',
        '--output-dir', out, '--viewport-size', '1280x800'],
      // Its own temp folder: Playwright's /tmp/pw-… has a fixed name that another agent's user may already own.
      ...(identity?.tmp ? { env: { TMPDIR: identity.tmp } } : {}),
    },
  };
}

/** The Claude Code binary bundled with the Agent SDK for this platform. */
function realClaudeBinary(): string | undefined {
  const require = createRequire(import.meta.url);
  const platform = `${process.platform}-${process.arch}`;
  for (const pkg of [`@anthropic-ai/claude-agent-sdk-${platform}`, `@anthropic-ai/claude-agent-sdk-${platform}-musl`]) {
    try {
      const dir = path.dirname(require.resolve(`${pkg}/package.json`));
      for (const bin of ['claude', 'claude.exe']) if (existsSync(path.join(dir, bin))) return path.join(dir, bin);
    } catch {
      // not installed for this platform
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Simulated agents: a scripted stand-in for when no Claude token is set, and for tests.
// It drives the same tools as a real agent, so the whole flow is exercised.
// ---------------------------------------------------------------------------

const RISKY = /\b(auth|login|password|secret|token|security|permission|payment|migration|delete|drop|deploy|infra|dependenc)/i;

export class SimulatedRunner implements AgentRunner {
  readonly name = 'simulated';
  private speed: number;

  constructor(speed: number) {
    this.speed = speed;
  }

  async run(input: RunInput): Promise<RunOutput> {
    const wait = (ms: number) => new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms * this.speed);
      input.signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('Stopped.')); }, { once: true });
    });
    // The same trail a real agent leaves: each Crewline tool it calls, and what came back.
    const call = input.call;
    input = { ...input, call: async (name, args) => {
      input.onStep?.({ kind: 'tool', ...describeCall('mcp__crewline__' + name, args) });
      try {
        const out = await call(name, args);
        input.onStep?.({ kind: 'result', text: clip(out, STEP_RESULT), ok: true });
        return out;
      } catch (err) {
        input.onStep?.({ kind: 'result', text: err instanceof Error ? err.message : String(err), ok: false });
        throw err;
      }
    } };
    input.onStep?.({ kind: 'text', text: 'Reading the task. (simulated)' });
    try {
      await wait(1200);
      const text = input.task;
      if (input.kind === 'verify' && input.cardId) {
        if (/\bhangs on staging\b/i.test(text) && !text.startsWith('Second try')) await wait(10_000_000);
        const cards = [...text.matchAll(/^## Verify (\S+) /gm)].map((m) => m[1]);
        for (const id of cards.length ? cards : [input.cardId]) {
          // A card a person already decided is no longer in Verify.
          await input.call('finish_verification', { card_id: id, passed: !/\bbreaks staging\b/i.test(text), notes: 'Checked it on staging: it works. (simulated)' }).catch(() => {});
        }
        return done('');
      }
      if (input.kind === 'checks') {
        await input.call('propose_check', { name: 'unit-tests', command: 'node --version', description: 'Runs the unit tests. (simulated)', timeout_minutes: 5, reason: 'The repository has unit tests. (simulated)' });
        await input.call('post_message', { text: 'I proposed a unit-tests check; it needs approving in the project settings. (simulated)' });
        return done('');
      }
      if (input.kind === 'timeout') {
        await input.call('update_verify_steps', { steps: 'Run the smoke tests on staging; run the full e2e suite with timeout_minutes 15 only for big changes. (simulated)', reason: 'The full suite took the whole time box. (simulated)' });
        await input.call('post_message', { text: 'Report: the full suite took the whole time box, so I changed the steps. (simulated)' });
        return done('');
      }
      if (input.kind === 'lookin') {
        await input.call('judge_run', { going_in_circles: false, why: 'It is working through the task. (simulated)' });
        return done('');
      }
      if (input.kind === 'stalled') {
        await input.call('post_message', { text: 'I read the thread and will sort out what happens next. (simulated)' });
        return done('');
      }
      if (input.kind === 'checkin') {
        await input.call('post_message', { text: 'I looked at the backlog. Nothing needs to start right now. (simulated)' });
        return done('');
      }
      if (input.kind === 'agent') {
        await input.call('post_message', { text: `Thanks, got it. (${input.agent.name}, simulated)` });
        return done('');
      }
      if (input.agent.isLead && input.kind === 'review' && input.cardId) {
        const summary = await input.call('read_thread', { card_id: input.cardId });
        if (RISKY.test(summary)) {
          await input.call('flag_for_human', { card_id: input.cardId, reason: 'This touches a sensitive area, so it needs your approval before it merges.' });
        } else {
          try {
            await input.call('approve_card', { card_id: input.cardId, rationale: 'Small, self-contained change that matches the card.' });
          } catch (err) {
            // For example, settings require the owner to approve every merge.
            await input.call('flag_for_human', { card_id: input.cardId, reason: `Looks good to me, but I can't approve it myself: ${err instanceof Error ? err.message : err}` });
          }
        }
        return done('');
      }
      if (input.agent.isLead && /\b(status|progress|where are we)\b/i.test(text)) {
        const board = await input.call('read_board', {});
        await input.call('post_message', { text: `Here's where things stand:\n${board.split('\n').filter((l) => l.startsWith('- ')).slice(0, 8).join('\n') || 'No cards yet.'}` });
        return done('');
      }
      if (input.agent.isLead) {
        const title = titleFrom(text);
        const created = await input.call('create_card', { title, description: `Requested by the owner: ${text}` });
        const id = created.match(/[A-Z]{2,5}-\d+/)?.[0];
        const worker = pickWorker(input.team, text);
        if (id && worker) {
          await input.call('assign_and_start', { card_id: id, agent_id: worker.id, instructions: `Please handle this: ${text}` });
          await input.call('post_message', { text: `I created ${id} and assigned it to ${worker.name}. I'll review it when it's submitted.` });
        } else {
          await input.call('post_message', { text: id ? `I created ${id}, but there's no agent free to take it.` : 'I couldn\'t create a card for that.' });
        }
        return done('');
      }
      if (input.cardId && (input.kind === 'work' || input.kind === 'changes')) {
        const PLAN = ['Read the card and the code around it', 'Make the change', 'Check it over', 'Submit for review'];
        await input.call('set_progress', { card_id: input.cardId, steps: PLAN.map((title, i) => ({ title, done: i < 1 })) }).catch(() => {});
        if (input.canWrite && existsSync(path.join(input.cwd, '.git'))) {
          const note = `# ${input.cardId}\n\n${text}\n\nWorked on by ${input.agent.name} (simulated) at ${new Date().toISOString()}.\n`;
          await simulatedCommit(input.cwd, input.identity, `${input.cardId}.md`, note, `${input.cardId}: ${titleFrom(text)}`);
        }
        await wait(800);
        await input.call('set_progress', { card_id: input.cardId, steps: PLAN.map((title, i) => ({ title, done: i < 2 })) }).catch(() => {});
        await input.call('post_message', { card_id: input.cardId, text: 'First pass is done. Checking it over before I submit.' });
        await wait(800);
        await input.call('set_progress', { card_id: input.cardId, steps: PLAN.map((title) => ({ title, done: true })) }).catch(() => {});
        await input.call('submit_for_review', { card_id: input.cardId, summary: `Simulated work for ${input.cardId}: ${titleFrom(text)}.` });
        return done('');
      }
      await input.call('post_message', { text: `Got it. I'm ${input.agent.name}, and I'm running in simulated mode, so I can't act on this for real until a Claude token is set up.` });
      return done('');
    } catch (err) {
      return { sessionId: null, result: '', turns: 1, error: err instanceof Error ? err.message : String(err) };
    }

    function done(result: string): RunOutput {
      return { sessionId: null, result, turns: 1, error: null };
    }
  }
}

function pickWorker(team: Agent[], text: string): Agent | undefined {
  const workers = team.filter((a) => !a.isLead && !a.paused && !a.archived);
  const named = workers.find((a) => new RegExp(`\\b${a.name}\\b`, 'i').test(text));
  if (named) return named;
  const by = (re: RegExp, id: string) => (re.test(text) ? workers.find((a) => a.id === id) : undefined);
  return by(/\b(ui|page|css|style|button|layout|frontend|screen)\b/i, 'pixel')
    ?? by(/\b(test|tests|qa|bug|regression)\b/i, 'scout')
    ?? by(/\b(doc|docs|readme|guide|changelog)\b/i, 'quill')
    ?? workers.find((a) => a.canCode)
    ?? workers[0];
}

function titleFrom(raw: string): string {
  let t = raw.replace(/@\{[^}]*\}|@[A-Za-z]+/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^(hey|hi|ok|okay)[,!.]?\s+/i, '')
    .replace(/^(can|could|would) you\s+(please\s+)?/i, '')
    .replace(/^please\s+/i, '')
    .replace(/[?.!]+$/, '')
    .trim();
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (t.length < 3) t = 'Follow-up task';
  return t.length > 70 ? t.slice(0, 67).trimEnd() + '…' : t;
}

/**
 * A simulated agent's edit and commit, made the way a real agent's would be: in Docker, as the agent's own user, so
 * links in the folder only lead where that user could write anyway. The folder and the repository are not the
 * server's to trust, so git gets a bare environment (no server secrets), no hooks and no fsmonitor, and outside
 * Docker the note is never written through a link.
 */
async function simulatedCommit(cwd: string, identity: Identity | null, file: string, note: string, message: string): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: identity ? identity.home : os.homedir(),
    LANG: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Crewline Agent', GIT_AUTHOR_EMAIL: 'agent@crewline.local',
    GIT_COMMITTER_NAME: 'Crewline Agent', GIT_COMMITTER_EMAIL: 'agent@crewline.local',
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*',
    // A hooks folder that can never exist.
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: '/dev/null/no-hooks',
    GIT_CONFIG_KEY_2: 'core.fsmonitor', GIT_CONFIG_VALUE_2: 'false',
  };
  const as = identity ? ['setpriv', `--reuid=${identity.uid}`, `--regid=${identity.uid}`, '--clear-groups', '--'] : [];
  const exec = (args: string[], stdin?: string) => new Promise<void>((resolve, reject) => {
    const [cmd, ...rest] = [...as, ...args];
    const child = execFile(cmd, rest, { cwd, env }, (err, _o, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve()));
    if (stdin !== undefined) child.stdin?.end(stdin);
  });
  if (identity) {
    await exec(['sh', '-c', 'mkdir -p crewline-notes && cat > "crewline-notes/$1"', 'sh', file], note);
  } else {
    const dir = path.join(cwd, 'crewline-notes');
    await mkdir(dir, { recursive: true });
    if ((await lstat(dir)).isSymbolicLink()) throw new Error('crewline-notes is a link, so the simulated agent left it alone.');
    const handle = await open(path.join(dir, file), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0));
    try {
      await handle.writeFile(note);
    } finally {
      await handle.close();
    }
  }
  await exec(['git', 'add', '-A']);
  await exec(['git', 'commit', '--quiet', '-m', message]);
}
