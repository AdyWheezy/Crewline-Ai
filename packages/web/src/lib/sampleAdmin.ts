import { newId, type Connection, type Engine, type LogEntry, type Project, type TableName, type Tables, type UsageReport } from '@crewline/protocol';
import type { CommandInput, CommandName } from '@crewline/protocol/commands';
import { app, put } from '../state/store.ts';
import { ApiError } from './api.ts';

type In<N extends CommandName> = CommandInput<N>;
interface Tools {
  rows<K extends TableName>(t: K): Tables[K][];
  get<K extends TableName>(t: K, id: string): Tables[K];
  set<K extends TableName>(t: K, row: Tables[K], patch: Partial<Tables[K]>, type?: string): Tables[K];
}
const now = (): string => new Date().toISOString();
const fresh = (id: string) => ({ id, version: 0, createdAt: now(), updatedAt: now() });
const DAY = 86_400_000;

/** The parts of the preview's server that set things up: projects, engines, keys, people, the log and usage. */
export function adminAnswers({ rows, get, set }: Tools): { [N in CommandName]?: (input: In<N>) => unknown } {
  const engine = (id: string): Engine | undefined => rows('engine').find((e) => e.engine === id);
  const refuse = (text: string): never => { throw new ApiError('refused', text); };
  return {
    'project.create': (i) => set('project', { ...fresh(newId('project')), name: i.name, key: i.name.replace(/\W/g, '').slice(0, 4).toUpperCase(), source: /^https?:|^git@/.test(i.source) ? { kind: 'remote', url: i.source } : { kind: 'local', path: i.source }, defaultBranch: i.defaultBranch ?? 'main', landing: 'merge',
      checkWith: { preset: 'important', protectedPaths: [], dependencies: true }, setup: i.setup ? { command: i.setup, approvedBy: 'mem_robin', timeoutSec: 600 } : null, checks: (i.checks ?? []).map((c, n) => ({ id: `chk_new${n}`, required: true, ...c, timeoutSec: 600, version: 1, approvedBy: 'mem_robin' })),
      testPaths: [], exclusivePaths: [], notes: [], instructions: '', builderId: null, reviewerId: null, plannerId: null, isDemo: false, frozenReason: null, jobCount: 0, archivedAt: null } as Project, {}),
    'project.update': ({ id, checkWith, setup, ...rest }) => {
      const p = get('project', id);
      return set('project', p, { ...(rest as Partial<Project>), ...(checkWith ? { checkWith: { ...p.checkWith, ...checkWith } } : {}), ...(setup === undefined ? {} : { setup: setup?.command ? { command: setup.command, timeoutSec: setup.timeoutSec ?? 600, approvedBy: 'mem_robin' } : null }) });
    },
    'project.setCheck': ({ projectId, checkId, ...i }) => {
      const p = get('project', projectId), had = p.checks.find((c) => c.id === checkId);
      const next = { id: had?.id ?? `chk_${p.checks.length}`, name: i.name, command: i.command, required: i.required ?? true, timeoutSec: i.timeoutSec ?? 600, version: (had?.version ?? 0) + 1, approvedBy: 'mem_robin' };
      return set('project', p, { checks: had ? p.checks.map((c) => (c === had ? next : c)) : [...p.checks, next] });
    },
    'project.removeCheck': ({ projectId, checkId }) => { const p = get('project', projectId); return set('project', p, { checks: p.checks.filter((c) => c.id !== checkId) }); },
    'landing.revert': ({ landingId: id }) => {
      const l = get('landing', id), t = get('task', l.taskId), p = get('project', l.projectId), jobId = newId('job');
      set('project', p, { jobCount: p.jobCount + 1 }); set('landing', l, { revertedBy: jobId });
      return set('job', { ...fresh(jobId), projectId: p.id, num: p.jobCount + 1, title: `Undo “${t.title}”`, ask: `Undo “${t.title}”`, state: 'active', ownerId: 'mem_robin', paused: false, planMode: 'auto', builderId: null, baseBranch: 'main', summary: null, plan: null, attachments: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null, costBasis: null }, budgetUsd: null, budgetTokens: null, doneAt: null }, {});
    },
    'agent.archive': ({ id, archived }) => set('agent', get('agent', id), { archivedAt: archived ? now() : null }),
    'engine.save': ({ engine: id, enabled, label, ...config }) => {
      const had = engine(id), base = engine('claude')!.probe!;
      const custom = (): NonNullable<Engine['probe']> => (/nope/.test(config.command ?? '') ? { ...base, installed: false, auth: 'unknown', models: [], problems: [{ code: 'not-installed', message: `Crewline can't find "${config.command}" on this server.` }] } : { ...base, version: '0.9.2', auth: 'unknown', models: [{ id: 'fast', label: 'Fast' }], capabilities: { ...base.capabilities, steer: false, usage: 'none', cost: 'none', readOnly: 'requested', ignoresRepoConfig: 'no' } });
      if (!had) return set('engine', { ...fresh(id), engine: id as Engine['engine'], label: label ?? id.slice(4), tier: 'experimental', enabled, config, setup: { install: '', docs: 'https://agentclientprotocol.com' }, limits: [], probedAt: now(),
        probe: custom() }, {});
      if (config.command) return set('engine', had, { enabled, label: label ?? had.label, config: { ...had.config, ...config }, probe: custom() });
      if (config.baseUrl && !had.probe?.installed) return set('engine', had, { enabled, config: { ...had.config, ...config } });
      return set('engine', had, { enabled, ...(label ? { label } : {}), config: { ...had.config, ...config }, ...(config.baseUrl ? { probe: { ...had.probe!, auth: 'local', models: [{ id: 'local/qwen3-coder:30b', label: 'Ollama: qwen3-coder:30b', contextTokens: 65_536 }], problems: [{ code: 'small-context', message: "gemma4:4b (4,096 tokens) can't hold enough for coding work. Agents forget what they were doing. Give it 64,000 tokens or more, by starting Ollama with this setting.", fix: 'OLLAMA_CONTEXT_LENGTH=64000 ollama serve' }] } } : {}) });
    },
    'engine.check': ({ engine: id }) => {
      const e = engine(id) ?? refuse("Crewline doesn't have that engine.");
      // In the preview, somebody always installs it and signs in between two looks.
      return set('engine', e, { probedAt: now(), ...(e.probe?.installed && e.probe.auth === 'signed-out' ? { probe: { ...e.probe, auth: 'subscription', problems: [] } } : id === 'opencode' && !e.probe?.installed ? { enabled: true, probe: { ...engine('claude')!.probe!, version: '2.7.0', auth: 'unknown', models: [], problems: [], capabilities: { ...engine('claude')!.probe!.capabilities, models: 'free-text', cost: 'estimated', usage: 'per-turn' } } } : {}) });
    },
    'connection.save': ({ kind, label, secret, baseUrl }) => {
      const had = rows('connection').find((c) => c.kind === kind && c.baseUrl === (baseUrl ?? null)), NAMES: Record<Connection['kind'], string> = { github: 'GitHub', anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', 'openai-compatible': 'Model server' };
      return set('connection', had ?? ({ ...fresh(newId('connection')), kind, baseUrl: baseUrl ?? null } as Connection), { label: label ?? NAMES[kind], hint: secret.length >= 16 ? `…${secret.slice(-4)}` : '', ok: null, checkedAt: null, problem: /wrong/.test(secret) ? 'wrong' : null });
    },
    'connection.test': ({ id }) => { const c = get('connection', id), bad = !!c.problem; return set('connection', c, { ok: !bad, checkedAt: now(), problem: bad ? `${c.label} didn't accept this key.` : null }); },
    'connection.remove': ({ id }) => { get('connection', id); put([{ table: 'connection', id, gone: true }]); return null; },
    'member.invite': ({ role }) => ({ url: `https://crewline.example.com/#join=${role}-${'x'.repeat(36)}`, expiresAt: new Date(Date.now() + 7 * DAY).toISOString() }),
    'member.invites': () => ({ invites: [{ id: '00000000000000a1', role: 'member', label: 'Noor', by: 'mem_robin', expiresAt: new Date(Date.now() + 6 * DAY).toISOString() }] }), 'member.cancelInvite': () => ({ ok: true }),
    'member.setRole': ({ id, role }) => set('member', get('member', id), { role }), 'member.disable': ({ id, disabled }) => set('member', get('member', id), { disabledAt: disabled ? now() : null }),
    'member.signInLink': () => ({ url: `https://crewline.example.com/#link=${'x'.repeat(40)}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }),
    'history.list': ({ projectId, before, limit = 100 }) => {
      const all = log(rows, get).filter((e) => (!projectId || e.projectId === projectId) && (!before || e.seq < before));
      return { entries: all.slice(0, limit), more: all.length > limit };
    },
    'usage.report': ({ days = 7, projectId }) => usage(days, projectId),
  };
}

function log(rows: Tools['rows'], get: Tools['get']): LogEntry[] {
  const out: Omit<LogEntry, 'seq'>[] = [], sys = { kind: 'system' as const, id: 'system', name: 'Crewline' }, me = { kind: 'person' as const, id: 'mem_robin', name: 'Robin Vale' };
  const say = (at: string, type: string, text: string, actor: LogEntry['actor'], where: Partial<LogEntry> = {}): void => { out.push({ at, type, text, actor, projectId: null, jobId: null, taskId: null, ...where }); };
  for (const j of rows('job')) say(j.createdAt, 'job.created', `Asked for “${j.title}”`, me, { projectId: j.projectId, jobId: j.id });
  for (const l of rows('landing')) { const t = get('task', l.taskId); say(l.landedAt ?? l.updatedAt, 'task.landed', `Merged “${t.title}” into ${l.target}`, sys, { projectId: l.projectId, jobId: t.jobId, taskId: t.id }); }
  for (const r of rows('run')) say(r.startedAt ?? r.createdAt, 'run.started', `${r.agentName} started ${r.kind === 'review' ? 'reviewing' : r.kind === 'plan' ? 'planning' : 'building'}`, { kind: 'agent', id: r.agentId, name: r.agentName }, { projectId: r.projectId, jobId: r.jobId });
  for (const c of rows('check_result')) say(c.createdAt, 'check.finished', `${c.name} ${c.status === 'pass' ? 'passed' : 'failed'}`, sys, { projectId: c.projectId, jobId: get('task', c.taskId).jobId });
  for (const p of rows('project')) say(p.createdAt, 'project.added', `Added ${p.name}`, me, { projectId: p.id });
  say(new Date(Date.now() - 5 * DAY).toISOString(), 'settings.changed', 'Changed the settings', me); say(new Date(Date.now() - 6 * DAY).toISOString(), 'connection.saved', 'Saved the GitHub key', me);
  return out.sort((a, b) => (a.at < b.at ? 1 : -1)).map((e, i) => ({ ...e, seq: 9000 - i }));
}

/** Weekends are quiet, one engine never says what it costs, and one day has nothing at all. */
function usage(count: number, projectId?: string): UsageReport {
  const part = projectId === 'prj_app' ? 0.2 : projectId ? 0.8 : 1, crowd = Object.keys(app.getState().data.job).length ? 1 : 0;
  const days = Array.from({ length: count }, (_, i) => {
    const ago = count - 1 - i, date = new Date(Date.now() - ago * DAY), rest = [0, 6].includes(date.getUTCDay()) ? 0.25 : 1, k = part * crowd * rest * (ago === 4 ? 0 : 1) * (0.6 + ((ago * 37) % 11) / 12);
    return { day: date.toISOString().slice(0, 10), input: Math.round(41_000 * k), output: Math.round(16_000 * k), cacheWrite: Math.round(52_000 * k), cacheRead: Math.round(610_000 * k), runs: Math.round(11 * k), costUsd: k ? 2.1 * k : null };
  });
  const sum = (f: (d: (typeof days)[number]) => number): number => days.reduce((n, d) => n + f(d), 0);
  const line = (key: string, label: string, share: number, cost: boolean) => ({ key, label, input: Math.round(sum((d) => d.input) * share), cacheRead: Math.round(sum((d) => d.cacheRead) * share), cacheWrite: Math.round(sum((d) => d.cacheWrite) * share), output: Math.round(sum((d) => d.output) * share), runs: Math.round(sum((d) => d.runs) * share), costUsd: cost ? sum((d) => d.costUsd ?? 0) * (share / 0.64) : null });
  if (!crowd) return { days, byEngine: [], byAgent: [], byProject: [], pairs: [], landed: 0, sentBack: 0, costPerLandedUsd: null, unreportedRuns: 0 };
  return { days, byEngine: [line('claude', 'Claude', 0.64, true), line('codex', 'Codex', 0.36, false)],
    byAgent: [line('agt_atlas', 'Atlas', 0.5, true), line('agt_scout', 'Scout', 0.24, false), line('agt_wren', 'Wren', 0.14, true), line('agt_quill', 'Quill', 0.12, false)],
    byProject: [line('prj_shop', 'Storefront', 0.8, true), line('prj_app', 'Courier app', 0.2, true)].filter((p) => !projectId || p.key === projectId),
    pairs: [{ builder: 'Atlas', reviewer: 'Quill', reviews: 14, findings: 9, confirmed: 4, waived: 2 }, { builder: 'Scout', reviewer: 'Quill', reviews: 6, findings: 5, confirmed: 3, waived: 0 }], landed: Math.round(count * 1.7 * part), sentBack: Math.round(count * 0.6 * part), costPerLandedUsd: 0.78, unreportedRuns: 3 };
}
