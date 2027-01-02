import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createScriptedProvider, type Script, type ScriptedOptions } from '@crewline/adapters/demo';
import type { Agent, AgentProvider, Attachment, Capabilities, Decision, EngineId, Job, LogEvent, Member, Project, Task } from '@crewline/protocol';
import { NO_USAGE } from '@crewline/protocol';
import type { CommandName, CommandOutput, CommandParsed } from '@crewline/protocol/commands';
import { jobs } from '../src/commands/jobs.ts';
import { needsYou } from '../src/commands/needsYou.ts';
import { projects } from '../src/commands/projects.ts';
import { createDoor, createSupervisor, type Timing } from '../src/engine/index.ts';
import { createGit } from '../src/git/index.ts';
import { smallGit } from './crewGit.ts';
import { Processes } from '../src/launch/index.ts';
import type { GitService, Handlers, PullRequests, Services, Supervisor } from '../src/ports.ts';
import { Store } from '../src/store/store.ts';

export type Scripts = Partial<Record<'plan' | 'build' | 'review' | 'chat', Script>>;
export type Checks = Record<string, (at: string) => string | null | Promise<string | null>>;
/** Where the next call to git or a check may be cut off, as `before push` or `after push`. */
export type CrashAt = `${'before' | 'after'} ${'sync' | 'combine' | 'push' | 'submit' | 'check' | 'contains'}`;
export interface KitOptions {
  /** Real git, for what is about merging, folders or crashes. Otherwise a small one in memory. */
  real?: boolean; files?: Record<string, string>; scripts?: Scripts;
  /** Name of the check to what is wrong, or null when it passes. Runs on a real checkout. */
  checks?: Checks; project?: Partial<Project>; crew?: ('planner' | 'reviewer')[]; timing?: Partial<Timing>;
  git?: (git: GitService) => GitService; pulls?: Partial<PullRequests>; engine?: ScriptedOptions; settings?: { quietMinutes?: number; maxRunning?: number };
  /** What was attached, by its id. */
  attached?: Record<string, string | Promise<string>>;
  /** For tests about faults that Crewline has to log. */
  mayFail?: boolean;
  /** Sees every event with the data as it is right after it, in every life of the server. */
  watch?: (e: LogEvent, store: Store) => void;
}
const handlers: Handlers = { ...jobs, ...projects, ...needsYou };
export const FAST: Partial<Timing> = { tickMs: 250, backoffMs: 20, snapshotMs: 0, endTurnMs: 300, progressMs: 0, watchMs: 20, pullMs: 20, limitMs: 200, stopMs: 500 };

export const git = (at: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Someone', '-c', 'user.email=someone@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
export function put(at: string, files: Record<string, string>): void { for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), text); } }
export const read = (at: string, f: string): string | null => { try { return readFileSync(join(at, f), 'utf8'); } catch { return null; } };

/** A script that writes files, commits them and hands them in. */
export const makes = (files: Record<string, string> | ((turn: string, cwd: string) => { [file: string]: string | undefined }), more: object = {}): Script => async (agent) => {
  const now = typeof files === 'function' ? files(agent.prompt, agent.cwd) : files;
  for (const [f, text] of Object.entries(now)) if (text !== undefined) await agent.write(f, text);
  await commit(agent);
  const r = await agent.call('submit', { summary: 'It does what was asked.', ...more });
  return r.isError ? `Refused: ${r.text}` : 'Handed in.';
};
export async function commit(agent: Parameters<Script>[0], message = 'Work'): Promise<void> {
  if (!existsSync(join(agent.cwd, '.git'))) return;
  await agent.quietly('git', ['add', '-A']);
  await agent.quietly('git', ['commit', '-q', '-m', message]);
}
/** Lets a script wait for something, and still stop when it is told to. */
export async function waitUntil(agent: Parameters<Script>[0], look: () => unknown): Promise<void> {
  while (!(await look())) { await new Promise((done) => setTimeout(done, 5)); await agent.pause(0); }
}
/** Something a test opens when it is ready for what comes next. */
export function gate(): { reached: boolean; open(): void; wait(): Promise<void> } {
  let open!: () => void;
  const opened = new Promise<void>((done) => { open = done; }), g = { reached: false, open: () => open(), wait: () => { g.reached = true; return opened; } };
  return g;
}
/** Git with something put in the way of one of its steps. */
export const before = <K extends keyof GitService>(step: K, wait: (...args: Parameters<GitService[K]>) => unknown) => (g: GitService): GitService =>
  new Proxy(g, { get: (t, k: keyof GitService) => { const f = (t[k] as (...a: unknown[]) => unknown).bind(t); return k !== step ? f : async (...a: unknown[]) => { await wait(...a as Parameters<GitService[K]>); return f(...a); }; } });
export const clean: Script = async (agent) => { await agent.call('submit_review', { criteria: [], findings: [] }); };

/** A real store, real git, real processes and the real door, around scripted agents and instant checks. */
export async function crew(o: KitOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'crewline crew ')), repo = join(dir, 'shop'), dataDir = join(dir, 'data');
  const files = o.files ?? { 'a.txt': 'one\n', 'README.md': 'Shop\n' };
  // The person has their folder open on another branch, so merges can move main.
  if (o.real) { mkdirSync(repo, { recursive: true }); git(repo, 'init', '-q', '-b', 'main'); put(repo, files); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'First'); git(repo, 'checkout', '-q', '--detach'); }
  const events: LogEvent[] = [], logs: string[] = [];
  const log = (level: string, message: string, extra?: object): void => { logs.push(`${level} ${message} ${JSON.stringify(extra ?? {})}`); };
  const processes = new Processes({ dataDir, isolation: 'local' }, { graceMs: 200 });
  const checks = o.checks ?? { Tests: () => null }, ran: string[] = [], small = o.real ? null : smallGit(dir, files), real: GitService = small ?? createGit({ dataDir, github: () => null, log });
  let store!: Store, door!: ReturnType<typeof createDoor>, supervisor!: Supervisor, services!: Services, crashAt: CrashAt | null = null, crashed: (() => void) | null = null, life = 0;

  const providers = new Map<EngineId, AgentProvider>();
  const scripts: Scripts = { build: makes({ 'b.txt': 'new\n' }), review: clean, ...o.scripts };
  const act: Script = async (agent) => {
    const kind = JSON.parse((await agent.call('get_brief')).text).kind as keyof Scripts, script = scripts[kind];
    if (!script) throw new Error(`The test has no script for ${kind}`);
    return script(agent);
  };
  for (const id of ['claude', 'codex'] as const) providers.set(id, createScriptedProvider(id, act, { label: id, ...o.engine,
    // Through the real door, token and all, only without a socket.
    call: async (spec, tool, input) => {
      const s = spec.mcpServers[0]!;
      if (s.type !== 'http') throw new Error('The test wants http');
      const r = await door.handleAgentMcp(new Request(s.url, { method: 'POST', headers: { ...s.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: input } }) }));
      const body = await r.json() as { error?: unknown; result?: { content: { text: string }[]; isError?: boolean } };
      return body.result ? { text: body.result.content[0]!.text, isError: Boolean(body.result.isError) } : { text: JSON.stringify(body.error), isError: true };
    } }));

  const signedOut = new Set<EngineId>(), timing = { ...FAST, ...o.timing };

  /** What is left of it in this process is told to stop, and has nothing any more to write that down in. */
  const end = (): void => { life++; store.close(); void supervisor.stop().catch(() => {}); };

  /** One life of the server. When it is cut off, nothing it was still doing reaches the outside or the database again. */
  const boot = (): void => {
    const mine = ++life, forever = new Promise<never>(() => {});
    const die = (at: string): Promise<never> | null => { if (mine !== life) return forever; if (crashAt !== at) return null; crashAt = null; end(); crashed?.(); return forever; };
    const cut = <T extends object>(target: T, name: (key: string) => string): T => new Proxy(target, { get: (t, key: string) => { const f = (t as Record<string, unknown>)[key]; return typeof f !== 'function' ? f : async (...args: unknown[]) => { await die(`before ${name(key)}`); const r = await (f as (...a: unknown[]) => unknown).apply(t, args); await die(`after ${name(key)}`); return r; }; } });
    store = new Store(join(dataDir, 'crewline.db'));
    const mineOnly = store;
    store.onEvent((e) => { events.push(e); o.watch?.(e, mineOnly); });
    services = {
      config: { edition: 'solo', version: 'test', demo: false, dataDir, host: '127.0.0.1', port: 0, origins: [], trustProxy: false, isolation: 'local', webDir: null, demoSpeed: 0 },
      store, git: cut(o.git ? o.git(real) : real, (k) => k), pulls: { available: async () => false, open: async () => { throw new Error('no'); }, state: async () => ({ state: 'open', sha: null }), ...o.pulls },
      checks: cut({
        async run(project: Project, check: { command: string }, sha: string, { signal }: { signal: AbortSignal }) {
          const at = await real.checkout(project, sha, 'check');
          try {
            const say = checks[check.command], stopped = new Promise<'BROKEN'>((done) => { if (signal.aborted) done('BROKEN'); signal.addEventListener('abort', () => done('BROKEN'), { once: true }); });
            const wrong = say ? await Promise.race([say(at.path), stopped]) : check.command.startsWith('fails') ? 'no' : null;
            ran.push(`${check.command} ${wrong ? 'fail' : 'pass'}`);
            return { status: wrong === 'BROKEN' ? 'error' : wrong ? 'fail' : 'pass', exitCode: wrong ? 1 : 0, ms: 1, tail: wrong ?? '' };
          } finally { await at.dispose(); }
        },
        log: async () => ({ text: '', truncated: false }),
      }, () => 'check'),
      engines: {
        list: () => [...providers.values()], get: (id: EngineId) => providers.get(id) ?? null, probeAll: async () => {}, reload: () => {}, env: () => ({ ...process.env, HOME: homedir() }), launcher: (x: { home: string; workspace: string }) => processes.launcher(x),
        probe: async (id: EngineId) => { const p = await providers.get(id)!.probe({}, processes.launcher({ home: homedir(), workspace: dir })), row = store.list('engine').find((e) => e.engine === id)!; store.commit({ type: 'engine.checked', text: '' }, (w) => w.set('engine', row, { probe: { ...p, auth: signedOut.has(id) ? 'signed-out' : 'subscription' }, probedAt: store.now().toISOString() })); },
      },
      vault: { put() {}, get: () => null, remove() {}, redact: (t: string) => t.replaceAll('hunter2', '[hidden]') }, sink: { step() {}, live() {} }, files: { save: async () => { throw new Error('no'); }, read: async (id: string) => { const text = await o.attached?.[id]; return text === undefined ? null : Buffer.from(text); } }, log,
    } as unknown as Services;
    door = createDoor(services, { url: () => 'http://127.0.0.1:1/agent/mcp' });
    services.door = door;
    supervisor = services.supervisor = createSupervisor(services, timing);
  };
  boot();

  {
    store.commit({ type: 'test', text: '' }, (w) => {
      w.add('member', { id: 'mem_1', name: 'Robin', email: null, role: 'owner', disabledAt: null, lastSeenAt: null });
      w.add('settings', { maxRunning: 4, maxPerProject: 4, quietMinutes: 10, dailyBudgetUsd: null, instructions: '', ...o.settings });
      const agent = (id: string, name: string, role: Agent['role'], engine: EngineId): void => { w.add('agent', { id, name, role, engine, model: null, effort: null, instructions: '', access: role === 'builder' ? 'workspace-write' : 'read-only', paused: false, archivedAt: null }); };
      agent('agt_1', 'Atlas', 'builder', 'claude');
      if (o.crew?.includes('reviewer')) agent('agt_2', 'Scout', 'reviewer', 'codex');
      if (o.crew?.includes('planner')) agent('agt_3', 'Quill', 'planner', 'claude');
      const capabilities = { ...({} as Capabilities), resume: 'yes' as const, mcp: { http: true, stdio: false } };
      for (const engine of ['claude', 'codex'] as const) w.add('engine', { engine, label: engine === 'claude' ? 'Claude' : 'Codex', tier: 'supported', enabled: true, config: {}, setup: { install: `install ${engine}`, signIn: `${engine} login`, docs: '' }, probe: { installed: true, auth: 'subscription', capabilities, models: [], problems: [] }, probedAt: store.now().toISOString(), limits: [] });
      w.add('project', { id: 'prj_1', name: 'Shop', key: 'SHOP', source: { kind: 'local', path: repo }, defaultBranch: 'main', landing: 'merge', checkWith: { preset: 'important', protectedPaths: [], dependencies: true }, setup: null,
        checks: Object.keys(checks).map((name) => ({ id: `chk_${name}`, name, command: name, required: true, timeoutSec: 60, version: 1, approvedBy: 'mem_1' })), testPaths: [], exclusivePaths: [], notes: [], instructions: '',
        builderId: null, reviewerId: null, plannerId: null, isDemo: false, frozenReason: null, jobCount: 0, archivedAt: null, ...o.project });
    });
  }

  const me: Member = store.must('member', 'mem_1'), 
  // Long, because it is there to end a test that hangs, not one on a busy computer.
  until = async <T>(what: string, look: () => T | null | undefined | false, ms = 120_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const got = look();
      if (got) return got;
      if (Date.now() > end) throw new Error(`Never happened: ${what}\n${state()}\n${events.slice(-25).map((e) => `${e.type}: ${e.text}`).join('\n')}\n${logs.slice(-8).join('\n')}`);
      await new Promise((done) => setTimeout(done, 5));
    }
  };
  const tasks = (jobId?: string): Task[] => store.list('task', jobId ? 'jobId = ? order by id' : '? = ? order by id', ...(jobId ? [jobId] : ['1', '1']));
  const state = (): string => tasks().map((t) => `${t.title}: ${t.phase}${t.hold ? ` held ${t.hold.kind}: ${t.hold.reason}` : ''} ${JSON.stringify(t.counters)} ${t.activity}`).join('\n');
  const open = (kind?: Decision['kind']): Decision[] => store.list('decision', `status = 'open' order by id`).filter((d) => !kind || d.kind === kind);
  return {
    dir, repo, dataDir, small, events, logs, ran, me, signedOut, processes, scripts, until, tasks, state, open, checks,
    get supervisor() { return supervisor; }, get store() { return store; }, get services() { return services; }, get door() { return door; },
    task: (id?: string): Task => (id ? store.must('task', id) : tasks()[0]!),
    start: () => supervisor.start(),
    ask(text = 'Add a file', more: Partial<Job> = {}): Job {
      const p = store.must('project', 'prj_1');
      const job = store.commit({ type: 'job.created', text: 'Asked', projectId: p.id, actor: { kind: 'person', id: me.id, name: me.name } }, (w) => { w.set('project', p, { jobCount: p.jobCount + 1 }); return w.add('job', { projectId: p.id, num: p.jobCount + 1, title: text, ask: text, state: 'planning', ownerId: me.id, paused: false, planMode: 'auto', builderId: null, baseBranch: 'main', summary: null, plan: null, attachments: [], usage: NO_USAGE, budgetUsd: null, budgetTokens: null, doneAt: null, ...more }); });
      supervisor.wake();
      return job;
    },
    decision: (kind: Decision['kind']) => until(`a ${kind} decision`, () => open(kind)[0]),
    async answer(kind: Decision['kind'], option: string, text: string | null = null, id?: string): Promise<Decision> {
      const d = await until(`a ${kind} decision`, () => open(kind).find((x) => !id || x.id === id));
      store.commit({ type: 'decision.answered', text: '', actor: { kind: 'person', id: me.id, name: me.name } }, (w) => w.set('decision', d, { status: 'answered', answer: { option, text, by: me.id, at: store.now().toISOString() } }));
      supervisor.wake();
      return d;
    },
    async say(jobId: string, text: string, taskId: string | null = null, attachments: Attachment[] = []): Promise<string> {
      const m = store.commit({ type: 'job.message', text: '', actor: { kind: 'person', id: me.id, name: me.name } }, (w) => w.add('message', { jobId, taskId, from: { kind: 'person', id: me.id, name: me.name }, text, attachments, delivery: 'queued' }));
      await supervisor.say(jobId, taskId, m.id);
      return m.id;
    },
    phase: (phase: Task['phase'], id?: string) => until(`phase ${phase}`, () => { const t = id ? store.must('task', id) : tasks()[0]; return t?.phase === phase && !t.hold && t; }),
    held: (kind: string, id?: string) => until(`held ${kind}`, () => { const t = id ? store.must('task', id) : tasks()[0]; return t?.hold?.kind === kind && t; }),
    main: (f: string): string | null => { if (small) return small.main(f); try { return git(repo, 'show', `main:${f}`); } catch { return null; } },
    merges: (): number => small?.merges() ?? Number(git(repo, 'rev-list', '--count', '--merges', 'main')),
    async restart(): Promise<void> { await supervisor.stop(); store.close(); boot(); await supervisor.start(); },
    /** What a person does in the browser, through the same handlers. */
    async act<N extends CommandName>(name: N, input: CommandParsed<N>): Promise<CommandOutput<N>> { return (await handlers[name]!(services, input, { member: me, via: 'browser' })) as CommandOutput<N>; },
    addBuilder(id = 'agt_9', name = 'Bolt', engine: EngineId = 'codex'): void { store.commit({ type: 'test', text: '' }, (w) => w.add('agent', { id, name, role: 'builder', engine, model: null, effort: null, instructions: '', access: 'workspace-write', paused: false, archivedAt: null })); },
    /** The next time it gets there, everything ends at once, as when the power goes. */
    crash(at: CrashAt): Promise<void> { crashAt = at; return new Promise((done, fail) => { const late = setTimeout(() => fail(new Error(`Never got to ${at}\n${state()}`)), 120_000); crashed = () => { clearTimeout(late); done(); }; }); },
    /** The same, for when it may not get there: false after a while, and then it goes on. */
    async crashSoon(at: CrashAt, ms: number): Promise<boolean> {
      const down = new Promise<boolean>((done) => { crashAt = at; crashed = () => done(true); }), late = new Promise<boolean>((done) => { setTimeout(() => done(false), ms); });
      const got = await Promise.race([down, late]);
      if (!got) { crashAt = null; crashed = null; }
      return got;
    },
    /** Cuts it off right now. */
    cutOff: () => end(),
    async comeBack(): Promise<void> { void supervisor.stop().catch(() => {}); await processes.stopAll(); boot(); await supervisor.start(); },
    async close(keep = false): Promise<void> {
      await supervisor.stop();
      await processes.stopAll();
      store.close();
      if (!keep) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}
export type Crew = Awaited<ReturnType<typeof crew>>;

/** Runs a scenario with its own crew and always clears up after it. */
export const withCrew = (o: KitOptions, fn: (c: Crew) => Promise<void>) => async (): Promise<void> => {
  const c = await crew(o);
  try { await c.start(); await fn(c); const bad = c.logs.filter((l) => l.startsWith('error')); if (bad.length && !o.mayFail) throw new Error(`Something went wrong on the way:\n${bad.join('\n')}`); } finally { await c.close(); }
};
export const plan = (tasks: { key: string; title?: string; risk?: string; dependsOn?: string[]; proof?: string; paths?: string[]; provides?: object[]; consumes?: object[]; goal?: string }[]) => ({
  title: 'The plan', goal: 'It works', acceptance: [{ id: 'J1', text: 'It works', proof: 'person' }], notDoing: [], decisions: ['Dates are plain text'],
  tasks: tasks.map((t) => ({ key: t.key, title: t.title ?? t.key, goal: t.goal ?? `Do ${t.key}`, acceptance: [{ id: 'A1', text: `${t.key} works`, proof: t.proof ?? 'check:chk_Tests' }], dependsOn: t.dependsOn ?? [], risk: t.risk ?? 'normal', expectedPaths: t.paths ?? [], provides: t.provides ?? [], consumes: t.consumes ?? [] })),
});
export const planning = (tasks: Parameters<typeof plan>[0]): Script => async (agent) => { await agent.call('submit_plan', plan(tasks)); };
