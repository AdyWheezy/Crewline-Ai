import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, AgentProvider, Launcher, McpServerSpec, SessionSpec, TurnOutcome } from '@crewline/protocol';
import { AGENT_TOOLS } from '@crewline/protocol/agent-tools';
import type { AgentToolName, SubmitPlan, SubmitReview, SubmitWork } from '@crewline/protocol/agent-tools';
import { createDemoProject } from '../src/demo/index.ts';

/** The test runner tells its children that they are part of it. A test run started by an agent is not. */
export const cleanEnv = (): Record<string, string> =>
  Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !/^(NODE_TEST|NODE_OPTIONS|GIT_)/i.test(e[0])));

/** The same tests in one process instead of one for each file, so that this suite stays quick. */
const quickEnv = (): Record<string, string> => ({ ...cleanEnv(), NODE_OPTIONS: '--test-isolation=none' });

export const launch: Launcher = (cmd) => {
  const child = spawn(cmd.file, cmd.args, { cwd: cmd.cwd, env: cmd.env, stdio: 'pipe', windowsHide: true });
  const exited = new Promise<{ code: number | null; signal: string | null }>((done, fail) => { child.on('exit', (code, signal) => done({ code, signal })); child.on('error', fail); });
  exited.catch(() => {});
  return { pid: child.pid, stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, exited, async kill() { child.kill('SIGKILL'); await exited.catch(() => {}); } };
};

export function tempFolder(): { path: string; remove(): void } {
  const path = mkdtempSync(join(tmpdir(), 'crewline demo '));
  return { path, remove: () => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}
/** Never waits in a way that holds up the other tests, which run at the same time. */
export const git = (cwd: string, ...args: string[]): Promise<string> => new Promise((done, fail) => {
  execFile('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, env: cleanEnv(), encoding: 'utf8', windowsHide: true }, (err, out) => (err ? fail(err) : done(out.trim())));
});
export function testsPass(cwd: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((done) => { execFile(process.execPath, ['--test', '--test-isolation=none'], { cwd, env: cleanEnv(), encoding: 'utf8', windowsHide: true }, (err, output) => done({ ok: !err, output })); });
}

let template: ReturnType<typeof tempFolder> | null = null;
/** Making the history takes a second, so it is made once and copied. */
function sampleProject(to: string): void {
  if (!template) { template = tempFolder(); const made = template; process.on('exit', () => made.remove()); createDemoProject(join(made.path, 'todo')); }
  if (!existsSync(to)) cpSync(join(template.path, 'todo'), to, { recursive: true });
}

export interface Endpoint { spec: McpServerSpec; calls: { tool: string; input: unknown }[]; answer: (tool: AgentToolName, input: unknown) => { text: string; isError?: boolean }; close(): Promise<void> }
/** Crewline's tool endpoint, small: it checks the token and every input, as the real one does. */
export async function toolEndpoint(style: 'json' | 'stream' = 'json'): Promise<Endpoint> {
  const TOKEN = 'test-token';
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); });
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end(); return; }
      if (req.method === 'DELETE') { res.writeHead(200).end(); return; }
      const message = JSON.parse(body) as { id?: number; method: string; params: { name: string; arguments: unknown } };
      if (message.id === undefined) { res.writeHead(202).end(); return; }
      if (message.method !== 'initialize' && req.headers['mcp-session-id'] !== 's1') { res.writeHead(400).end('no session'); return; }
      const reply = message.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } } : call(message.params.name, message.params.arguments);
      const text = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: reply });
      res.writeHead(200, { 'mcp-session-id': 's1', 'content-type': style === 'json' ? 'application/json' : 'text/event-stream' });
      res.end(style === 'json' ? text : `event: message\ndata: ${text}\n\n`);
    });
  });
  const call = (name: string, input: unknown): unknown => {
    const tool = AGENT_TOOLS[name as AgentToolName];
    const parsed = tool?.input.safeParse(input);
    if (!parsed?.success) return { content: [{ type: 'text', text: `Not valid: ${parsed?.error.message ?? name}` }], isError: true };
    endpoint.calls.push({ tool: name, input: parsed.data });
    const { text, isError } = endpoint.answer(name as AgentToolName, parsed.data);
    return { content: [{ type: 'text', text }], isError };
  };
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const endpoint: Endpoint = {
    spec: { name: 'crewline', type: 'http', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, headers: { authorization: `Bearer ${TOKEN}` } },
    calls: [], answer: () => ({ text: 'ok' }),
    close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
  return endpoint;
}

export interface Ran { events: AgentEvent[]; outcome: TurnOutcome; calls: Endpoint['calls'] }
export async function runOnce(provider: AgentProvider, cwd: string, brief: unknown, patch: Partial<SessionSpec> = {}, onEvent: (e: AgentEvent) => void = () => {}, stop = new AbortController().signal): Promise<Ran> {
  const endpoint = await toolEndpoint(cwd.length % 2 ? 'json' : 'stream');
  endpoint.answer = (tool) => ({ text: tool === 'get_brief' ? JSON.stringify(brief) : 'Received.' });
  const session = await provider.open({ runId: 'run_1', cwd, instructions: '', access: 'workspace-write', mcpServers: [endpoint.spec], env: quickEnv(), launch, ...patch },
    { decide: async () => ({ allow: true }) }, new AbortController().signal);
  const events: AgentEvent[] = [];
  for await (const event of session.prompt([{ type: 'text', text: 'Start with get_brief.' }], stop)) { events.push(event); onEvent(event); }
  await session.close();
  await endpoint.close();
  const last = events.at(-1);
  if (last?.type !== 'turn.completed') throw new Error('The turn did not end.');
  return { events, outcome: last.outcome, calls: endpoint.calls };
}

/** What came back, in the shape the real brief has. */
export const back = (from: string, text: string, answers: { question: string; answer: string }[] = []): Record<string, unknown> => ({ feedback: { items: [{ from, text, at: '2026-01-01T00:00:00.000Z' }], answers } });
const CHECKS = [{ id: 'chk_1', name: 'Tests', command: 'npm test', required: true }];
type Planned = SubmitPlan['tasks'][number];
export interface TaskStory { key: string; submissions: SubmitWork[]; reviews: SubmitReview[]; failedChecks: number; questions: string[]; checklist: number }

/**
 * A very small supervisor: plans, builds each task on its own branch, runs the real tests in a clean checkout, has it
 * reviewed, sends it back when it must, and merges. Enough to show that the scripts end where they should.
 */
export class Crew {
  readonly folder = tempFolder();
  readonly main = join(this.folder.path, 'main');
  readonly provider: AgentProvider;
  onEvent: (who: string, e: AgentEvent) => void = () => {};
  #n = 0;
  #last: Promise<unknown> = Promise.resolve();
  constructor(provider: AgentProvider) { this.provider = provider; sampleProject(this.main); }

  async plan(ask: string): Promise<SubmitPlan> {
    const cwd = await this.#checkout('main');
    const ran = await runOnce(this.provider, cwd, { kind: 'plan', job: { title: ask, request: ask, goal: null }, task: null, checks: CHECKS, ...back('system', '') }, { access: 'read-only' }, (e) => this.onEvent('plan', e));
    const plan = ran.calls.find((c) => c.tool === 'submit_plan')?.input as SubmitPlan | undefined;
    if (!plan) throw new Error(`No plan: ${JSON.stringify(ran.outcome)}`);
    return plan;
  }

  async task(task: Pick<Planned, 'key' | 'title' | 'goal' | 'acceptance'>, answer?: string, { review: wanted = true } = {}): Promise<TaskStory> {
    const story: TaskStory = { key: task.key, submissions: [], reviews: [], failedChecks: 0, questions: [], checklist: 0 };
    const branch = `task-${++this.#n}`, cwd = await this.#checkout('main', branch);
    let extra: Record<string, unknown> = {};
    for (let round = 0; round < 8; round++) {
      const built = await runOnce(this.provider, cwd, { kind: 'build', task: { title: task.title, goal: task.goal, acceptance: task.acceptance }, checks: CHECKS, ...extra }, {}, (e) => this.onEvent(task.key, e));
      story.checklist += built.calls.filter((c) => c.tool === 'set_checklist').length;
      const asked = built.calls.find((c) => c.tool === 'ask')?.input as { question: string; options: string[] } | undefined;
      if (asked) { story.questions.push(asked.question); extra = back('person', `You asked: ${asked.question}\nThe answer: ${answer ?? asked.options[0]}`, [{ question: asked.question, answer: answer ?? asked.options[0]! }]); continue; }
      const work = built.calls.find((c) => c.tool === 'submit')?.input as SubmitWork | undefined;
      if (!work) throw new Error(`Nothing was handed in: ${JSON.stringify([built.outcome, built.calls])}`);
      story.submissions.push(work);
      if (await git(cwd, 'status', '--porcelain')) throw new Error('Something was left uncommitted.');
      const clean = await this.#checkout(branch), checked = await testsPass(clean);
      if (!checked.ok) { story.failedChecks++; extra = back('check', `Tests failed.\n${checked.output.slice(-3000)}`); continue; }
      if (!wanted) return this.#merge(task.title, branch, story);
      const reviewed = await runOnce(this.provider, clean, { kind: 'review', task: { title: task.title, goal: task.goal, acceptance: task.acceptance }, checks: CHECKS }, { access: 'read-only' }, (e) => this.onEvent(`${task.key} review`, e));
      const review = reviewed.calls.find((c) => c.tool === 'submit_review')?.input as SubmitReview | undefined;
      if (!review) throw new Error(`No review: ${JSON.stringify(reviewed.outcome)}`);
      story.reviews.push(review);
      const blocking = review.findings.filter((f) => f.severity === 'blocking');
      if (blocking.length) { extra = back('review', `Cleo found something that must change:\n${blocking.map((f, i) => `- R${story.reviews.length}-${i + 1} ${f.file}:${f.line}: ${f.claim}\n  ${f.evidence.detail}`).join('\n')}`); continue; }
      return this.#merge(task.title, branch, story);
    }
    throw new Error(`${task.title} went round in circles.`);
  }

  async #merge(title: string, branch: string, story: TaskStory): Promise<TaskStory> { await this.#inMain('merge', '--no-ff', '-q', '-m', `Merge ${title}`, branch); return story; }
  /** One at a time, because git locks the folder. */
  #inMain(...args: string[]): Promise<string> { const next = this.#last.then(() => git(this.main, ...args)); this.#last = next.catch(() => {}); return next; }
  async #checkout(from: string, branch?: string): Promise<string> {
    const path = join(this.folder.path, `work ${++this.#n}`);
    await this.#inMain('worktree', 'add', '-q', ...(branch ? ['-b', branch] : ['--detach']), path, from);
    return path;
  }
  async close(): Promise<void> { this.folder.remove(); }
}
