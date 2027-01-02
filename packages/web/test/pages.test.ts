import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_REQUESTS } from '@crewline/adapters/demo';
import { emptyState, type Agent, type Capabilities, type Engine, type Landing, type ProjectSuggestion, type State, type Task, type UsageReport } from '@crewline/protocol';
import { cannot, engineIdFor, engineWords, howTo, isReady, joinCommand, limitWords, sortEngines, splitCommand, stoppedBy } from '../src/features/crew/engines.ts';
import { roleBeside } from '../src/features/crew/roles.ts';
import { weekWords } from '../src/features/crew/week.ts';
import { isKind } from '../src/features/history/kinds.ts';
import { byDay, mergedList } from '../src/features/history/merged.ts';
import { bars, named, ticks, totals } from '../src/features/history/usage.ts';
import { examples } from '../src/features/project/examples.ts';
import { DEMO } from '../src/features/now/ideas.ts';
import { wrongKey } from '../src/features/settings/keys.ts';
import { given } from '../src/features/settings/people/roles.ts';
import { notReady } from '../src/features/crew/look.ts';
import { approved, draftOf, isAddress, stepFor, withSetup } from '../src/features/start/steps.ts';

const NOW = Date.parse('2026-03-10T12:00:00Z'), day = 86_400_000, at = (ago: number): string => new Date(NOW - ago).toISOString();
const able: Capabilities = { resume: 'yes', approvals: 'live', steer: true, mcp: { http: true, stdio: true }, readOnly: 'enforced', ignoresRepoConfig: 'yes', models: 'listed', usage: 'per-turn', cost: 'reported' } as unknown as Capabilities;
const engine = (id: string, more: Partial<Engine> = {}, probe: Partial<NonNullable<Engine['probe']>> = {}): Engine => ({
  id, version: 1, createdAt: at(0), updatedAt: at(0), engine: id, label: id, tier: 'supported', enabled: true, config: {}, limits: [], probedAt: at(0), setup: { install: '', docs: '' },
  probe: { installed: true, version: '1', auth: 'subscription', models: [], problems: [], capabilities: able, ...probe }, ...more,
} as unknown as Engine);

test('only engines that could have become ready are looked at again', () => {
  const list = [engine('claude', {}, { auth: 'signed-out' }), engine('codex', {}, { installed: false }), engine('opencode'), engine('goose', { enabled: false }, { auth: 'signed-out' }), engine('demo', {}, { auth: 'signed-out' })];
  assert.deepEqual(notReady(list).map((e) => e.id), ['claude', 'codex']);
});
test('an engine is only called ready when an agent could start on it', () => {
  assert.equal(engineWords(engine('a')).word, 'Ready');
  assert.equal(isReady(engine('a', {}, { auth: 'signed-out' })), false);
  assert.equal(engineWords(engine('a', {}, { auth: 'signed-out' })).word, 'Signed out');
  assert.equal(engineWords(engine('a', { enabled: false })).word, 'Turned off');
  assert.equal(engineWords(engine('a', {}, { installed: false })).word, 'Not found');
  assert.equal(engineWords(engine('a', {}, { problems: [{ code: 'model-server', message: '' }] as never })).mark, 'fail');
  assert.deepEqual(cannot(able), []);
  assert.equal(cannot({ ...able, steer: false, cost: 'none' }).length, 2);
});
test('engines that are here come first, and a demo never mixes with real ones', () => {
  const all = [engine('acp:b', {}, { installed: false }), engine('codex'), engine('claude'), engine('demo'), engine('acp:mine', { config: { command: 'x' } }, { installed: false })];
  assert.deepEqual(sortEngines(all, false).found.map((e) => e.engine), ['claude', 'codex', 'acp:mine']);
  assert.deepEqual(sortEngines(all, false).missing.map((e) => e.engine), ['acp:b']);
  assert.deepEqual(sortEngines(all, true).found.map((e) => e.engine), ['demo']);
});
test('a limit stops counting once its time has passed', () => {
  const l = { name: 'Week', status: 'reached', resetsAt: at(-3_600_000) } as Engine['limits'][number];
  assert.match(limitWords(l, NOW), /^Used up, starts again at /);
  assert.ok(stoppedBy(engine('a', { limits: [l] }), NOW));
  assert.equal(stoppedBy(engine('a', { limits: [{ ...l, resetsAt: at(1) }] }), NOW), undefined);
  assert.equal(limitWords({ name: 'x', status: 'ok', usedFraction: 0.314 } as never, NOW), '31% used');
});
test('a typed command becomes a program and its arguments, also with Windows paths', () => {
  assert.deepEqual(splitCommand('"C:\\Program Files\\Agent\\agent.exe"  acp --name "two words" \'\''), ['C:\\Program Files\\Agent\\agent.exe', 'acp', '--name', 'two words', '']);
  assert.deepEqual(splitCommand('  '), []);
  for (const parts of [['a b', 'c'], ['x', ''], ['say "hi"']]) assert.deepEqual(splitCommand(joinCommand(parts)), parts);
  assert.equal(engineIdFor('Mijn Agent 2!', new Set()), 'acp:mijn-agent-2');
  assert.equal(engineIdFor('é', new Set(['acp:e'])), 'acp:e-2');
  assert.match(engineIdFor('漢字'.repeat(40), new Set()), /^acp:[a-z0-9-]{1,40}$/);
  assert.deepEqual(howTo('See https://example.com/x'), { page: 'https://example.com/x' });
  assert.deepEqual(howTo('npm install -g x'), { command: 'npm install -g x' });
});
test('the sign-in of a personal plan is never taken as a key', () => {
  assert.match(wrongKey('anthropic', 'sk-ant-oat01-abc')!, /personal plan/);
  assert.match(wrongKey('openai', '{"tokens": 1}')!, /sign-in/);
  assert.match(wrongKey('openai', 'sk-ant-api03-abc')!, /Anthropic/);
  assert.match(wrongKey('anthropic', 'ghp_abc')!, /GitHub/);
  assert.equal(wrongKey('anthropic', ' sk-ant-api03-abc '), null);
  assert.equal(wrongKey('openai-compatible', 'anything'), null);
});
test('the examples follow the real rule for merging', () => {
  const asks = (preset: 'everything' | 'important' | 'problems', hasCheck = true, dependencies = true): boolean[] => examples({ preset, protectedPaths: [], dependencies }, hasCheck).map((e) => e.asks);
  assert.deepEqual(asks('everything'), [true, true, true, true, true]);
  assert.deepEqual(asks('important'), [false, true, true, true, true]);
  assert.deepEqual(asks('problems'), [false, false, true, true, true]);
  assert.deepEqual(asks('problems', true, false), [false, false, true, false, true]);
  assert.ok(asks('problems', false).every(Boolean));
});
test('nobody can hand out a role as high as their own', () => {
  assert.deepEqual(given('owner'), ['admin', 'member', 'viewer']);
  assert.deepEqual(given('admin'), ['member', 'viewer']);
});

const u = (d: string, n: number, costUsd: number | null = null) => ({ day: d, input: n, output: n, cacheWrite: n, cacheRead: n * 10, runs: n ? 1 : 0, costUsd });
test('an unknown cost is never drawn or added up as zero', () => {
  const days = [u('2026-03-08', 0), u('2026-03-09', 5), u('2026-03-10', 5, 0.5)];
  assert.deepEqual(bars(days, 'cost').map((b) => b.known), [true, false, true]);
  assert.deepEqual(bars(days, 'tokens')[1]!.parts, [15, 50]);
  assert.equal(totals(days).costUsd, 0.5);
  assert.equal(totals(days.slice(0, 2)).costUsd, null);
});
test('the axis has a few round numbers that reach the top', () => {
  for (const max of [0.03, 1, 7, 16, 980_000]) { const t = ticks(max, max >= 1); assert.ok(t[0] === 0 && t.at(-1)! >= max && t.length <= 5, `${max}: ${t.join()}`); if (max >= 1) assert.ok(t.every(Number.isInteger), t.join()); }
  assert.deepEqual(ticks(0, true), [0, 1]);
  assert.ok(named(90, 300).has(89) && named(90, 300).size <= 5);
});
test('merges are listed by day, newest first, for one project or all', () => {
  const s = emptyState(), add = (id: string, ago: number, projectId = 'p', status: Landing['status'] = 'landed'): void => { s.landing[id] = { id, projectId, status, landedAt: at(ago), updatedAt: at(ago) } as Landing; };
  add('old', 3 * day); add('new', 60_000); add('other', day, 'q'); add('waits', 0, 'p', 'queued');
  assert.deepEqual(mergedList(s, null).map((l) => l.id), ['new', 'other', 'old']);
  assert.deepEqual(byDay(mergedList(s, 'p'), NOW, () => 'Then').map(([d, r]) => [d, r.length]), [['Today', 1], ['Then', 1]]);
  assert.ok(isKind('important', 'landing.pr_open') && !isKind('important', 'run.started') && isKind('work', 'run.started'));
});
test('the last seven days leave out what is older', () => {
  const s = emptyState(), agent = { id: 'a', name: 'Atlas', role: 'builder' } as Agent, none = { byAgent: [], pairs: [] } as unknown as UsageReport;
  const add = (id: string, ago: number, reviews = 0): void => { s.task[id] = { id, builderId: 'a', phase: 'done', doneAt: at(ago), updatedAt: at(ago), counters: { reviews, repairs: 0 } } as Task; };
  assert.equal(weekWords(s, agent, undefined, NOW), '');
  assert.equal(weekWords(s, agent, none, NOW), 'Nothing yet');
  add('1', day, 1); add('2', 2 * day); add('3', 9 * day, 1);
  assert.equal(weekWords(s, agent, none, NOW), '2 merged, 1 sent back');
});

const found = { ok: true, problem: null, name: 'shop', kind: 'local', defaultBranch: 'main', setup: 'npm ci', checks: [{ name: 'Tests', command: 'npm test', why: '' }], agentConfig: [], dirty: false } satisfies ProjectSuggestion;
test('only what is ticked and filled in is approved, and no two checks share a name', () => {
  const d = draftOf('/x', found);
  assert.deepEqual(approved(d), { setup: 'npm ci', checks: [{ name: 'Tests', command: 'npm test' }] });
  assert.deepEqual(approved({ ...d, setupOn: false, checks: [{ ...d.checks[0]!, on: false }, { name: 'Check', command: ' ', why: '', on: true }, { name: 'Check', command: 'a', why: '', on: true }, { name: 'check', command: 'b', why: '', on: true }] }), { checks: [{ name: 'Check', command: 'a' }, { name: 'check 2', command: 'b' }] });
});
test('the first run starts at what is missing, and never at a step without its facts', () => {
  const s: State = emptyState(), d = draftOf('/x', found);
  assert.equal(stepFor(undefined, s, null, false), 'engines');
  s.engine.claude = engine('claude');
  assert.equal(stepFor(undefined, s, null, false), 'project');
  assert.equal(stepFor('checks', s, null, false), 'project');
  assert.equal(stepFor('checks', s, d, false), 'checks');
  assert.equal(stepFor('ask', s, null, false), 'project');
  s.project = { p: { id: 'p', name: 'Shop', archivedAt: null } as never };
  assert.equal(stepFor(undefined, s, null, false), 'ask');
  assert.equal(stepFor('nonsense', s, null, false), 'ask');
  assert.ok(isAddress('git@example.com:a/b.git') && isAddress('https://x.y/z') && !isAddress('C:\\code\\shop') && !isAddress('/home/x'));
});

test('a setup command can be given when none was found, and giving one approves it', () => {
  const d = draftOf('/x', { ...found, setup: null });
  assert.deepEqual([d.setup, d.setupOn, approved(d).setup], ['', false, undefined]);
  assert.equal(approved(withSetup(d, 'make deps')).setup, 'make deps');
  assert.equal(approved(withSetup(withSetup(d, 'make deps'), '')).setup, undefined);
});

test('an agent that is named after its role says it once', () => {
  assert.equal(roleBeside({ name: 'Builder', role: 'builder' }), null);
  assert.equal(roleBeside({ name: 'reviewer ', role: 'reviewer' }), null);
  assert.equal(roleBeside({ name: 'Atlas', role: 'builder' }), 'Builder');
});

test('the demo only suggests what its scripted agents can do', () => assert.deepEqual(DEMO, DEMO_REQUESTS.map((r) => r.ask)));
