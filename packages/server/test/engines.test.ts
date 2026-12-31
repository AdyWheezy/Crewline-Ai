import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { AgentProvider, Connection, EngineId, Probe, SupportTier } from '@crewline/protocol';
import { FileVault } from '../src/auth/vault.ts';
import { EngineList, engineRowId, type EngineOptions } from '../src/engines.ts';
import { Processes } from '../src/launch/index.ts';
import { Store } from '../src/store/store.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'crewline engines '));
const processes = new Processes({ dataDir, isolation: 'local' }, { graceMs: 200 });
after(async () => { await processes.stopAll(); rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }); });

const GOOD: Probe = { installed: true, version: '1.2.3', auth: 'subscription', models: [], problems: [], capabilities: { resume: 'yes', approvals: 'interactive', systemPrompt: 'append', mcp: { stdio: true, http: true }, models: 'listed', steer: false, usage: 'per-turn', cost: 'none', readOnly: 'enforced', ignoresRepoConfig: 'yes' } };
const provider = (id: EngineId, probe: AgentProvider['probe'] = async () => GOOD, tier: SupportTier = 'supported', label: string = id): AgentProvider =>
  ({ id, label, tier, setup: { install: `install ${id}`, docs: 'https://example.com' }, probe, open: () => Promise.reject(new Error('not here')) });

function setup(providers: AgentProvider[], more: Partial<EngineOptions> = {}) {
  const store = new Store(':memory:'), vault = new FileVault(store, dataDir);
  const engines = new EngineList({ store, vault, processes, config: { dataDir, isolation: 'local', demo: false, demoSpeed: 1 },
    create: (custom) => [...providers, ...custom.map((c) => provider(c.engine, undefined, 'experimental', c.label))], ...more });
  const row = (id: EngineId) => store.must('engine', engineRowId(id));
  const key = (kind: Connection['kind'], secret: string, baseUrl: string | null = null) => {
    const c = store.commit({ type: 'connection.saved', text: '' }, (w) => w.add('connection', { kind, label: kind, hint: '', baseUrl, ok: null, checkedAt: null, problem: null }));
    vault.put(c.id, secret);
    return c;
  };
  return { store, vault, engines, row, key };
}

test('each engine gets one row, and starting again changes nothing', () => {
  const { store, engines, row } = setup([provider('claude'), provider('codex'), provider('demo', undefined, 'demo')]);
  assert.deepEqual(engines.list().map((p) => p.id), ['claude', 'codex'], 'the demo engine is only there in the demo');
  assert.equal(row('claude').id, 'eng_claude');
  const { seq } = store;
  engines.reload();
  assert.equal(store.seq, seq);
  store.commit({ type: 'x', text: '' }, (w) => w.set('engine', row('codex'), { enabled: false }));
  assert.equal(engines.get('codex'), null);
  assert.equal(engines.get('claude')?.id, 'claude');
  assert.equal(engines.get('acp:nobody'), null);
  store.close();
});

test('an engine somebody added appears after a reload', () => {
  const { store, engines } = setup([]);
  store.commit({ type: 'x', text: '' }, (w) => w.add('engine', { id: engineRowId('acp:mine'), engine: 'acp:mine', label: 'Mine', tier: 'experimental', enabled: true, config: { command: 'mine', args: ['acp'] }, setup: { install: '', docs: '' }, probe: null, probedAt: null, limits: [] }));
  assert.equal(engines.get('acp:mine'), null);
  engines.reload();
  assert.equal(engines.get('acp:mine')?.label, 'Mine');
  assert.equal(store.list('engine').length, 1);
  store.close();
});

test('an engine sees its own key and nothing else from the server', () => {
  const { store, engines, row, key } = setup([provider('claude'), provider('codex'), provider('opencode')], { env: { PATH: '/bin', HTTPS_PROXY: 'http://proxy', AWS_SECRET_ACCESS_KEY: 'x', ANTHROPIC_API_KEY: 'from the server', CREWLINE_PORT: '1', DATABASE_URL: 'x', CLAUDE_CONFIG_DIR: '/moved' } });
  key('anthropic', 'key-for-claude'); key('openai', 'key-for-codex', 'https://proxy.example/v1'); key('github', 'key-for-git');
  key('openai-compatible', 'key-for-one', 'http://one/v1/'); key('openai-compatible', 'key-for-two', 'http://two/v1');
  const secrets = (id: EngineId) => Object.entries(engines.env(id, homedir())).filter(([k, v]) => /KEY|SECRET|TOKEN|DATABASE|CREWLINE|BASE_URL/.test(k) || /key-for/.test(v));
  assert.deepEqual(secrets('claude'), [['ANTHROPIC_API_KEY', 'key-for-claude']]);
  assert.deepEqual(secrets('codex'), [['OPENAI_API_KEY', 'key-for-codex'], ['OPENAI_BASE_URL', 'https://proxy.example/v1']]);
  assert.deepEqual(secrets('opencode'), []);
  store.commit({ type: 'x', text: '' }, (w) => w.set('engine', row('opencode'), { config: { baseUrl: 'http://one/v1' } }));
  assert.deepEqual(secrets('opencode'), [['OPENAI_COMPATIBLE_BASE_URL', 'http://one/v1'], ['OPENAI_COMPATIBLE_API_KEY', 'key-for-one']]);
  store.commit({ type: 'x', text: '' }, (w) => w.set('engine', row('opencode'), { config: { baseUrl: 'http://three/v1' } }));
  assert.deepEqual(secrets('opencode').map(([k]) => k), ['OPENAI_COMPATIBLE_BASE_URL'], 'a key is never sent to another server');

  const own = engines.env('claude', homedir()), other = engines.env('claude', join(dataDir, 'home'));
  assert.deepEqual([own.HTTPS_PROXY, own.CLAUDE_CONFIG_DIR, own.HOME], ['http://proxy', '/moved', homedir()]);
  assert.deepEqual([other.CLAUDE_CONFIG_DIR, other.HOME], [undefined, join(dataDir, 'home')], 'another home has its own sign-in');
  store.close();
});

test('a look writes down what was found, once for everybody who asked', async () => {
  let looks = 0;
  const { store, engines, row } = setup([provider('claude', async (env, launch) => {
    looks++;
    const p = launch({ file: process.execPath, args: ['--version'], cwd: homedir(), env });
    let version = ''; for await (const c of p.stdout) version += String(c);
    return { ...GOOD, version: version.trim() };
  })]);
  await Promise.all([engines.probe('claude'), engines.probe('claude'), engines.probeAll()]);
  assert.equal(looks, 1);
  assert.equal(row('claude').probe?.version, process.version);
  assert.ok(row('claude').probedAt);
  assert.equal(store.eventsSince(0)!.at(-1)!.text, 'claude is ready');
  await engines.probe('acp:nobody');
  store.close();
});

test('a look that fails or hangs is written down in plain words, and leaves nothing running', async () => {
  const { store, engines, row, key } = setup([
    provider('claude', async () => { throw new Error('bad key-for-claude'); }),
    provider('codex', (env, launch) => { launch({ file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: homedir(), env }); return new Promise(() => {}); }, 'supported', 'Codex'),
  ], { probeMs: 400 });
  key('anthropic', 'key-for-claude');
  await engines.probeAll();
  assert.equal(row('claude').probe?.installed, false);
  assert.equal(row('claude').probe?.problems[0]?.message, 'bad [hidden]');
  assert.match(row('codex').probe!.problems[0]!.message, /Codex took too long to answer/);
  for (let i = 0; processes.count && i < 1000; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(processes.count, 0);
  store.close();
});

test('the real engines can be listed without starting anything', () => {
  const { store, engines } = setup([], { create: undefined, config: { dataDir, isolation: 'local', demo: true, demoSpeed: 100 } });
  assert.ok(engines.get('claude') && engines.get('codex') && engines.get('demo'));
  assert.equal(processes.count, 0);
  assert.equal(store.list('engine').length, engines.list().length);
  store.close();
});
