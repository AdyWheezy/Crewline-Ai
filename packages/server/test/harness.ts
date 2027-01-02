import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentProvider, ClientFrame, Engine, Member, Project, Role, ServerFrame, Task } from '@crewline/protocol';
import { NO_USAGE, ZERO } from '@crewline/protocol';
import type { CommandName, CommandOutput } from '@crewline/protocol/commands';
import { WebSocket } from 'ws';
import { Front, type FrontOptions } from '../src/http/listen.ts';
import { KEY_PREFIX, PAGE_KEY, SPEAKS } from '../src/http/pass.ts';
import type { Config, Services } from '../src/ports.ts';
import { Store } from '../src/store/store.ts';

export interface Reply { status: number; headers: Record<string, string>; body: any; text: string }
export type Fakes = { [K in keyof Services]?: Partial<Services[K]> };

/** The real front of the server, over real HTTP, with stand-ins for what is behind it. */
export async function open(config: Partial<Config> = {}, fakes: Fakes = {}, options: FrontOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'crewline-front-'));
  const cfg: Config = { edition: 'solo', version: '2.0.0-test', demo: false, dataDir: dir, host: '127.0.0.1', port: 0, origins: [], trustProxy: false, isolation: 'local', webDir: null, demoSpeed: 1, ...config };
  const store = new Store(':memory:'), front = new Front(store, cfg, options), calls: string[] = [], secrets = new Map<string, string>();
  const missing = (name: string) => new Proxy({} as Record<PropertyKey, unknown>, { get: (has, k) => has[k] ?? (() => { throw new Error(`The test has no ${name}.${String(k)}`); }) });
  const services = {
    config: cfg, store, git: missing('git'), pulls: missing('pulls'), checks: missing('checks'), door: missing('door'), sink: front.hub,
    engines: { list: () => [] as AgentProvider[], get: () => null, probe: async () => {}, probeAll: async () => {}, env: () => ({}), reload: () => { calls.push('reload'); } },
    vault: { put: (id: string, s: string) => { secrets.set(id, s); }, get: (id: string) => secrets.get(id) ?? null, remove: (id: string) => { secrets.delete(id); }, redact: (t: string) => t },
    supervisor: { start: async () => {}, stop: async () => {}, wake: () => { calls.push('wake'); }, stopRun: async (id: string) => { calls.push(`stop ${id}`); }, say: async (j: string, t: string | null, m: string) => { calls.push(`say ${j} ${t} ${m}`); }, agentCall: async () => ({ text: '' }) },
    files: { save: async () => { throw new Error('no files'); }, read: async () => null }, updates: missing('updates'), log: (_: string, m: string, e?: object) => { calls.push(`log ${m} ${JSON.stringify(e ?? {})}`); },
  } as unknown as Services;
  for (const [k, v] of Object.entries(fakes)) Object.assign((services as unknown as Record<string, object>)[k]!, v);
  await front.listen(services, async () => Response.json({ agent: true }));

  const url = front.local, name = front.pass.cookie, sockets: WebSocket[] = [];
  /** Our own page adds its key to everything it sends. For tests of what happens without it, send an empty one. */
  const keyOf = (cookie: string | null | undefined): string => (cookie?.startsWith(`${name}=`) ? front.pass.keyFor(cookie.slice(name.length + 1)) : '');
  const send = (method: string, path: string, { headers = {}, body }: { headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Reply> => new Promise((done, fail) => {
    const req = request(`${url}/`, { method, path, headers: { ...(headers.cookie ? { [PAGE_KEY]: keyOf(headers.cookie) } : {}), ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d)).on('end', () => {
        const text = Buffer.concat(parts).toString();
        let parsed: unknown = text;
        try { parsed = JSON.parse(text); } catch { /* a page */ }
        done({ status: res.statusCode!, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])), body: parsed, text });
      });
    });
    req.on('error', fail);
    req.end(body);
  });
  const post = (path: string, input: unknown = {}, cookie?: string, headers: Record<string, string> = {}): Promise<Reply> =>
    send('POST', path, { headers: { origin: url, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: JSON.stringify(input) });
  const cookieFor = (memberId: string): string => `${name}=${front.accounts.sessions.create(memberId)}`;
  const person = (role: Role, email: string | null = null): { member: Member; cookie: string } => {
    const member = front.accounts.addMember({ name: role[0]!.toUpperCase() + role.slice(1), email, role });
    return { member, cookie: cookieFor(member.id) };
  };
  return {
    dir, cfg, store, front, services, calls, secrets, url, send, post, cookieFor, person,
    call: async <N extends CommandName>(name: N, input: unknown, cookie: string): Promise<CommandOutput<N>> => {
      const r = await post(`/api/${name}`, input, cookie);
      if (r.status !== 200) throw Object.assign(new Error(`${r.status} ${r.body?.error ?? r.text}`), { reply: r });
      return r.body;
    },
    live: (cookie: string | null, headers: Record<string, string> = { origin: url }, key = keyOf(cookie)) => {
      const ws = new WebSocket(`${url.replace('http', 'ws')}/live`, [SPEAKS, ...(key ? [KEY_PREFIX + key] : [])], { headers: { ...headers, ...(cookie ? { cookie } : {}) } });
      const frames: ServerFrame[] = [];
      sockets.push(ws);
      ws.on('message', (d) => frames.push(JSON.parse(String(d))));
      ws.on('error', () => {});
      const closed = new Promise<number>((done) => ws.on('close', done));
      const status = new Promise<number>((done) => { ws.on('open', () => done(101)); ws.on('unexpected-response', (_, res) => { done(res.statusCode!); ws.terminate(); }); });
      const until = async <T extends ServerFrame['t']>(t: T, ok: (f: Extract<ServerFrame, { t: T }>) => boolean = () => true): Promise<Extract<ServerFrame, { t: T }>> => {
        for (let i = 0; i < 400; i++) {
          const f = frames.find((x): x is Extract<ServerFrame, { t: T }> => x.t === t && ok(x as Extract<ServerFrame, { t: T }>));
          if (f) return f;
          await new Promise((done) => setTimeout(done, 5));
        }
        throw new Error(`No ${t} frame came. Got ${frames.map((f) => f.t).join(', ') || 'nothing'}`);
      };
      return { ws, frames, closed, status, until, say: (f: ClientFrame) => ws.send(JSON.stringify(f)) };
    },
    close: async () => { for (const s of sockets) s.terminate(); await front.close(); store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}
export type Opened = Awaited<ReturnType<typeof open>>;

// ---- rows to start from

export const addProject = (store: Store, more: Partial<Project> = {}): Project => store.commit({ type: 'project.added', text: 'Added Shop' }, (w) => w.add('project', {
  name: 'Shop', key: 'SHOP', source: { kind: 'local', path: '/shop' }, defaultBranch: 'main', landing: 'merge', checkWith: { preset: 'important', protectedPaths: [], dependencies: true }, setup: null, checks: [], testPaths: [], exclusivePaths: [],
  notes: [], instructions: '', builderId: null, reviewerId: null, plannerId: null, isDemo: false, frozenReason: null, jobCount: 1, archivedAt: null, ...more }));
export const addAgent = (store: Store, name: string, role: 'builder' | 'reviewer' | 'planner' = 'builder', engine = 'claude') => store.commit({ type: 'agent.added', text: `${name} joined` }, (w) => w.add('agent', {
  name, role, engine: engine as Engine['engine'], model: null, effort: null, instructions: '', access: 'workspace-write', paused: false, archivedAt: null }));
export const addEngine = (store: Store, id = 'claude', more: Partial<Engine> = {}): Engine => store.commit({ type: 'engine.added', text: '' }, (w) => w.add('engine', {
  id, engine: id as Engine['engine'], label: id, tier: 'supported', enabled: true, config: {}, setup: { install: 'install it', docs: '' }, probe: null, probedAt: null, limits: [], ...more }));
export const addJob = (store: Store, projectId: string, ownerId: string, more: object = {}) => store.commit({ type: 'job.created', text: 'Asked for due dates', projectId }, (w) => w.add('job', {
  projectId, num: 1, title: 'Due dates', ask: 'Add due dates to tasks', state: 'active', ownerId, paused: false, planMode: 'auto', builderId: null, baseBranch: 'main', summary: null, plan: null, attachments: [],
  usage: NO_USAGE, budgetUsd: null, budgetTokens: null, doneAt: null, ...more }));
export const addTask = (store: Store, job: { id: string; projectId: string }, builderId: string, more: Partial<Task> = {}): Task => store.commit({ type: 'task.added', text: 'Added a task', projectId: job.projectId, jobId: job.id }, (w) => w.add('task', {
  projectId: job.projectId, jobId: job.id, num: 1, title: 'Store the date', contract: { goal: 'Tasks have a due date', acceptance: [{ id: 'A1', text: 'It is saved', proof: 'test' }], outOfScope: [], expectedPaths: [], provides: [], consumes: [], risk: 'normal' },
  contractVersion: 1, phase: 'building', hold: null, counters: ZERO, dependsOn: [], builderId, reviewerId: null, attemptId: null, candidateId: null, branch: null, checklist: [], activity: null, activityAt: null, feedback: [], doneAt: null, landedSha: null, ...more }));
