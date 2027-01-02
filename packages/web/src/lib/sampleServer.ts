import { newId, type Change, type FileDiff, type LogEvent, type State, type TableName, type Tables, type UsageReport } from '@crewline/protocol';
import type { CommandInput, CommandName } from '@crewline/protocol/commands';
import { app, hear } from '../state/store.ts';
import { ApiError, type Backend } from './api.ts';
import { SAMPLE_PATCH, sampleSteps } from './sample.ts';
import { firstLine } from './format.ts';
import { adminAnswers } from './sampleAdmin.ts';

type In<N extends CommandName> = CommandInput<N>;
const rows = <K extends TableName>(t: K): Tables[K][] => Object.values(app.getState().truth[t]) as Tables[K][];
const get = <K extends TableName>(t: K, id: string): Tables[K] => {
  const row = app.getState().truth[t][id];
  if (!row) throw new ApiError('not-found', 'That no longer exists.');
  return row as Tables[K];
};
/** Changes a row the way the server would: a new version, and an event that carries it. */
function set<K extends TableName>(table: K, row: Tables[K], patch: Partial<Tables[K]>, type = 'changed'): Tables[K] {
  const at = new Date().toISOString(), next = { ...row, ...patch, version: row.version + 1, updatedAt: at };
  hear([{ seq: (app.getState().seq ?? 0) + 1, at, type, actor: { kind: 'person', id: 'mem_robin', name: 'Robin Vale' }, projectId: null, jobId: null, taskId: null, text: '', changes: [{ table, row: next } as unknown as Change] } satisfies LogEvent]);
  return next;
}
const later = (ms: number, fn: () => void): void => { setTimeout(fn, ms); };
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function answer({ id, option, text }: In<'decision.answer'>): null {
  const d = get('decision', id);
  if (d.status !== 'open') throw new ApiError('conflict', 'Someone else has already decided this.');
  set('decision', d, { status: 'answered', answer: { option, text: text ?? null, by: 'mem_robin', at: new Date().toISOString() } });
  const now = new Date().toISOString();
  if (d.kind === 'plan' && d.jobId) set('job', get('job', d.jobId), { state: option === 'start' ? 'active' : option === 'drop' ? 'dropped' : 'planning' });
  if (d.taskId) {
    const t = get('task', d.taskId);
    if (d.kind === 'land' && option === 'merge') {
      set('task', t, { phase: 'landing', activity: 'Checking it together with the latest main', activityAt: now });
      later(1800, () => {
        const done = new Date().toISOString();
        set('task', get('task', t.id), { phase: 'done', doneAt: done });
        const job = get('job', t.jobId);
        if (rows('task').filter((x) => x.jobId === job.id).every((x) => x.phase === 'done')) set('job', job, { state: 'done', doneAt: done });
      });
    } else set('task', t, { phase: t.phase === 'approving' ? 'building' : t.phase, hold: null, activity: 'Carrying on with your answer', activityAt: now });
  }
  return null;
}

const DIFFS: FileDiff[] = [
  { path: 'src/orders/tax.ts', oldPath: null, change: 'modified', added: 5, removed: 3, binary: false, generated: false, patch: SAMPLE_PATCH },
  { path: 'src/orders/tax.test.ts', oldPath: null, change: 'added', added: 4, removed: 0, binary: false, generated: false, patch: "diff --git a/src/orders/tax.test.ts b/src/orders/tax.test.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/orders/tax.test.ts\n@@ -0,0 +1,4 @@\n+import { test } from 'node:test';\n+import { orderTax } from './tax.ts';\n+\n+test('rounds once', () => orderTax([{ price: 1499 }], 0.0725));\n" },
  { path: 'package-lock.json', oldPath: null, change: 'modified', added: 210, removed: 180, binary: false, generated: true, patch: null },
];
function usage(): UsageReport {
  const days = Array.from({ length: 7 }, (_, i) => ({ day: new Date(Date.now() - (6 - i) * 86_400_000).toISOString().slice(0, 10), input: 40_000 + i * 9000, output: 9000 + ((i * 7) % 5) * 2100, cacheRead: 300_000 + i * 20_000, cacheWrite: 20_000, runs: 6 + ((i * 3) % 5), costUsd: 1.2 + ((i * 5) % 7) / 4 }));
  const line = (key: string, label: string, costUsd: number | null, runs: number) => ({ key, label, input: 120_000, cacheRead: 900_000, cacheWrite: 60_000, output: 41_000, costUsd, runs });
  return { days, byEngine: [line('claude', 'Claude', 9.4, 31), line('codex', 'Codex', null, 18)], byAgent: [line('agt_atlas', 'Atlas', 7.1, 20), line('agt_scout', 'Scout', null, 11), line('agt_quill', 'Quill', null, 7)], byProject: [line('prj_shop', 'Storefront', 8.2, 38), line('prj_app', 'Courier app', 1.2, 11)],
    pairs: [{ builder: 'Atlas', reviewer: 'Quill', reviews: 14, findings: 9, confirmed: 4, waived: 2 }], landed: 12, sentBack: 5, costPerLandedUsd: 0.78, unreportedRuns: 18 };
}

const updates = { kind: 'source' as const, version: '2.0.0', commit: 'a'.repeat(40), branch: 'main', from: 'https://github.com/example/crewline.git', state: 'idle' as const, step: null, checkedAt: new Date().toISOString(), behind: 1, newest: { commit: 'b'.repeat(40), title: 'Open big changes faster', at: new Date().toISOString() },
  changes: [{ commit: 'b'.repeat(40), title: 'Open big changes faster', at: new Date().toISOString() }], problem: null, detail: null, can: true, command: 'crewline update', last: null };
const ON: { [N in CommandName]?: (input: In<N>) => unknown } = {
  'decision.answer': answer,
  'decision.snooze': ({ id, until }) => { set('decision', get('decision', id), { snoozedUntil: until ?? '9999-12-31T00:00:00.000Z' }); return null; },
  'job.create': (i) => {
    const at = new Date().toISOString(), id = newId('job'), project = get('project', i.projectId), ask = i.ask.trim();
    const row = { id, version: 0, createdAt: at, updatedAt: at, projectId: i.projectId, num: project.jobCount + 1, title: firstLine(ask), ask, state: 'planning', ownerId: 'mem_robin', paused: false, planMode: i.planMode ?? 'auto', builderId: i.builderId ?? null, baseBranch: 'main', summary: null, plan: null, attachments: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null, costBasis: null }, budgetUsd: null, budgetTokens: null, doneAt: null } as Tables['job'];
    set('project', project, { jobCount: project.jobCount + 1 });
    return set('job', row, {}, 'job.created');
  },
  'job.rename': ({ id, title }) => set('job', get('job', id), { title }), 'job.pause': ({ id, paused }) => set('job', get('job', id), { paused }), 'job.drop': ({ id }) => set('job', get('job', id), { state: 'dropped' }),
  'job.say': (i) => { const at = new Date().toISOString(); set('message', { id: newId('message'), version: 0, createdAt: at, updatedAt: at, jobId: i.jobId, taskId: i.taskId ?? null, from: { kind: 'person', id: 'mem_robin', name: 'Robin Vale' }, text: i.text, attachments: [], delivery: 'delivered' }, {}); return null; },
  'job.load': () => ({ changes: [] }), 'project.feed': () => ({ changes: [], more: false }), 'jobs.list': () => ({ jobs: [], tasks: [], more: false }),
  'agent.pause': ({ id, paused }) => set('agent', get('agent', id), { paused }),
  'agent.save': (i) => { const at = new Date().toISOString(); return set('agent', i.id ? get('agent', i.id) : { id: newId('agent'), version: 0, createdAt: at, updatedAt: at, access: 'workspace-write', paused: false, archivedAt: null } as unknown as Tables['agent'], i as Partial<Tables['agent']>); },
  'settings.save': (i) => set('settings', rows('settings')[0]!, i), 'me.update': ({ name }) => set('member', get('member', 'mem_robin'), { name }),
  'engine.check': ({ engine }) => set('engine', rows('engine').find((e) => e.engine === engine)!, { probedAt: new Date().toISOString() }),
  'project.unfreeze': ({ id }) => set('project', get('project', id), { frozenReason: null }), 'project.archive': ({ id, archived }) => set('project', get('project', id), { archivedAt: archived ? new Date().toISOString() : null }),
  'run.steps': ({ runId }) => ({ steps: sampleSteps(runId), more: false }), 'candidate.diff': () => ({ files: DIFFS, truncated: false }),
  'check.log': () => ({ text: '> npm test\n\n54 tests, 54 pass\nDone in 41.2s', truncated: false }), 'usage.report': usage,
  'task.checkout': () => ({ commands: ['git fetch origin', 'git switch crewline/shop-101'], path: null }),
  'history.list': () => ({ more: false, entries: rows('landing').map((l, i) => ({ seq: 4000 - i, at: l.landedAt ?? l.updatedAt, type: 'task.landed', actor: { kind: 'system' as const, id: 'system', name: 'Crewline' }, projectId: l.projectId, jobId: get('task', l.taskId).jobId, taskId: l.taskId, text: `Merged “${get('task', l.taskId).title}” into ${l.target}` })).sort((a, b) => (a.at < b.at ? 1 : -1)) }),
  search: ({ q }) => ({ hits: rows('message').filter((m) => m.text.toLowerCase().includes(q.toLowerCase())).map((m) => ({ kind: 'message' as const, id: m.id, jobId: m.jobId, projectId: get('job', m.jobId).projectId, title: get('job', m.jobId).title, snippet: m.text, at: m.createdAt })) }),
  'folders.list': ({ path }) => ({ path: path ?? '/home/robin', parent: path ? '/home' : null, folders: [{ name: 'storefront', path: '/home/robin/storefront', isRepo: true }, { name: 'notes', path: '/home/robin/notes', isRepo: false }] }),
  'project.inspect': () => ({ ok: true, problem: null, name: 'storefront', kind: 'local' as const, defaultBranch: 'main', setup: 'npm ci', checks: [{ name: 'Tests', command: 'npm test', why: 'Found in package.json' }, { name: 'Types', command: 'npm run typecheck', why: 'Found in package.json' }], agentConfig: ['AGENTS.md'], dirty: false }),
  'system.updates': () => updates, 'system.checkUpdates': () => updates,
  'system.doctor': () => ({ ok: true, items: [{ id: 'isolation', label: 'What agents can reach', state: 'warning' as const, detail: 'Agents run as you, and can reach everything your account can.', fix: 'Fine for your own code while you watch. For unattended work, run Crewline in a container.' }, { id: 'git', label: 'Git', state: 'ok' as const, detail: 'Version 2.51', fix: null }, { id: 'disk', label: 'Disk space', state: 'warning' as const, detail: '4 GB left', fix: 'Free some space, or move the data folder.' }] }),
  ...adminAnswers({ rows, get, set }),
};

/** Answers like the server would, from what is on screen. Development only. */
export const sampleBackend: Backend = async (path, { body }) => {
  await wait(120);
  if (path === '/api/me') { const s = app.getState(); return { member: s.me, edition: s.edition, version: s.version, demo: s.demo, tryDemo: s.tryDemo }; }
  const fn = ON[path.replace('/api/', '') as CommandName] as ((i: unknown) => unknown) | undefined;
  if (!fn) throw new ApiError('refused', "The preview can't do that. It works with a server.");
  return structuredClone(fn(body));
};
export type { State };
