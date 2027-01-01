import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentEvent, AgentSession, Host, LaunchCommand, McpServerSpec, PermissionRequest, SessionSpec, TurnOutcome } from '@crewline/protocol';
import { createAcpProviders } from '../src/acp/index.ts';
import type { AcpEngine } from '../src/acp/engine.ts';
import { readModelServer } from '../src/acp/model-server.ts';
import { CONFIG, configFor, opencode, rules } from '../src/acp/opencode.ts';
import { createAcpProvider } from '../src/acp/provider.ts';
import { toTool } from '../src/acp/tools.ts';
import { only, read, testLauncher } from './contract.ts';

type Json = Record<string, unknown>;
const FAKE = fileURLToPath(new URL('./fakes/fake-acp.ts', import.meta.url));
const plain: AcpEngine = { id: 'acp:fake', label: 'Fake', tier: 'experimental', setup: { install: 'npm install -g fake', docs: '' }, programs: ['fake'], args: ['acp'], program: { file: process.execPath, args: [FAKE] } };
const root = realpathSync(mkdtempSync(join(tmpdir(), 'crewline acp ')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let n = 0;
const envFor = (scenario: string, as = '', more: Record<string, string> = {}): Record<string, string> =>
  ({ ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))), CREWLINE_FAKE: scenario, CREWLINE_FAKE_AS: as, CREWLINE_FAKE_LOG: join(root, `diary ${++n}.jsonl`), ...more });

interface Opened { session: AgentSession; asked: PermissionRequest[]; launched: LaunchCommand[]; sent(method: string): Json[]; diary(what: string): Json[]; turn(text?: string): Promise<{ events: AgentEvent[]; outcome: TurnOutcome }> }
async function using(scenario: string, as: string, fn: (o: Opened) => Promise<void>, patch: Partial<SessionSpec> = {}, decide: Host['decide'] = async () => ({ allow: true }), provider = createAcpProvider(plain, { stopMs: 400 })): Promise<void> {
  const env = envFor(scenario, as, patch.env), asked: PermissionRequest[] = [], launched: LaunchCommand[] = [];
  const session = await provider.open({ runId: 'r', cwd: root, instructions: '', access: 'workspace-write', mcpServers: [], launch: testLauncher(launched), ...patch, env }, { decide: (r, s) => { asked.push(r); return decide(r, s); } }, new AbortController().signal);
  const diary = (what: string): Json[] => readFileSync(env.CREWLINE_FAKE_LOG!, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Json).filter((e) => e.what === what);
  const sent = (method: string): Json[] => diary('in').map((e) => e.message as Json).filter((m) => m.method === method).map((m) => m.params as Json);
  try { await fn({ session, asked, launched, sent, diary, turn: (text = 'Go') => read(session.prompt([{ type: 'text', text }], new AbortController().signal)) }); } finally { await session.close(); }
}

describe('engines that speak the Agent Client Protocol', { concurrency: 6 }, () => {
  test('messages close when a tool starts, and all of it is told in order', () => using('story', '', async (o) => {
    const { events, outcome } = await o.turn();
    assert.deepEqual(only(events, 'message.completed').map((e) => e.text), ['First.', 'Second, and last.']);
    assert.notEqual(...only(events, 'message.completed').map((e) => e.id) as [string, string]);
    assert.ok(events.findIndex((e) => e.type === 'message.completed') < events.findIndex((e) => e.type === 'tool.started'));
    assert.deepEqual(only(events, 'plan.updated')[0]!.steps.map((s) => s.status), ['done', 'active', 'pending']);
    assert.deepEqual(only(events, 'tool.started').map((e) => [e.kind, e.title, e.childOf]), [['subagent', 'Look around', undefined], ['read', 'Read README.md', 'kid'], ['mcp', 'crewline_get_brief', undefined]]);
    assert.deepEqual(only(events, 'tool.completed').map((e) => [e.status, e.output]), [['ok', '# Hi'], ['ok', 'Seen'], ['ok', '{}']]);
    assert.deepEqual(outcome, { status: 'done', text: 'Second, and last.' });
  }, { mcpServers: [{ name: 'crewline', type: 'http', url: 'http://127.0.0.1:9/mcp', headers: {} }] }));

  test('what a helper says is never taken for the answer, whichever way the engine tells it', () => using('helper', '', async (o) => {
    const { events, outcome } = await o.turn();
    assert.deepEqual(outcome, { status: 'done', text: 'Mine.' });
    assert.deepEqual(only(events, 'tool.started').map((e) => [e.title, e.childOf]), [['Read a.js', 'kid']]);
    assert.deepEqual(only(events, 'notice').map((e) => e.code), ['retrying']);
  }));

  test('thoughts are told once, whole', () => using('hello', '', async (o) => assert.deepEqual(only((await o.turn()).events, 'reasoning').map((e) => e.text), ['Say hello.'])));

  test('a permission is only ever given once, and shows what would change', async () => {
    await using('files', '', async (o) => {
      const { events } = await o.turn(), [ask] = o.asked;
      assert.equal(ask!.kind, 'edit');
      assert.equal(ask!.title, 'Edit src/a.js');
      assert.deepEqual(ask!.paths, [join(root, 'src', 'a.js')]);
      assert.match(ask!.diff!, /@@ -2,1 \+2,1 @@\n-two\n\+2$/);
      assert.deepEqual(o.diary('answer').map((a) => a.optionId), ['o-allow_once']);
      assert.deepEqual(only(events, 'tool.completed')[0]!.files!.map((f) => [f.path, f.change]), [['src/a.js', 'edit']]);
    });
    // Read-only holds without asking anybody, also when the engine itself does not hold it.
    await using('files', '', async (o) => {
      assert.equal(only((await o.turn()).events, 'tool.completed')[0]!.status, 'denied');
      assert.equal(o.asked.length + o.diary('ran').length, 0);
    }, { access: 'read-only' });
  });

  test('an engine that gives up after a refusal is told why, and carries on', () => using('ask', 'halts no-steering', async (o) => {
    const { events, outcome } = await o.turn();
    assert.deepEqual(outcome, { status: 'done', text: 'Another way' });
    assert.match(String((o.sent('session/prompt')[1]!.prompt as Json[])[0]!.text), /^That was refused: Use pnpm\./);
    assert.equal(only(events, 'usage').length, 2);
  }, {}, async () => ({ allow: false, reason: 'Use pnpm.' })));

  test('endings mean what they say', async () => {
    await using('cut-off', '', async (o) => { const { events, outcome } = await o.turn(); assert.equal(outcome.status, 'done'); assert.equal(only(events, 'notice')[0]!.code, 'cut-off'); });
    await using('refusal', '', async (o) => { const { outcome } = await o.turn(); assert.equal(outcome.status === 'failed' && outcome.code, 'refused'); });
    await using('limit', '', async (o) => { const { outcome } = await o.turn(); assert.ok(outcome.status === 'failed' && Math.abs(Date.parse(outcome.retryAt!) - Date.parse('2030-01-01')) < 60_000); });
  });

  test('cost is what this turn added, also when the conversation is carried on', async () => {
    const provider = createAcpProvider(plain), costs = (events: AgentEvent[]): unknown[] => only(events, 'usage').map((e) => e.usage.cost);
    let ref: AgentSession['ref'] | undefined;
    await using('hello', 'cost', async (o) => {
      ref = o.session.ref;
      const first = await o.turn();
      assert.deepEqual(costs(first.events), [{ usd: 0.25, basis: 'client-estimate' }]);
      assert.deepEqual(only(first.events, 'context').map((e) => [e.usedTokens, e.windowTokens]), [[1070, 200000]]);
      assert.equal(only(first.events, 'usage')[0]!.usage.model, 'cloud/big');
      assert.deepEqual(costs((await o.turn()).events), [{ usd: 0.25, basis: 'client-estimate' }]);
    }, {}, undefined, provider);
    // The fake starts counting at zero again, so its first total is below the last one and adds nothing.
    await using('hello', 'cost', async (o) => assert.deepEqual(costs((await o.turn()).events), [undefined]), { resume: ref! }, undefined, provider);
    await using('hello', 'cost', async (o) => {
      assert.deepEqual(costs((await o.turn()).events), [undefined], 'nobody knows how much of the first total is old');
      assert.deepEqual(costs((await o.turn()).events), [{ usd: 0.25, basis: 'client-estimate' }]);
    }, { resume: ref! });
  });

  test('a saved conversation is loaded without repeating it, and says so when it cannot be', async () => {
    const resume = { engine: 'acp:fake' as const, nativeId: 'ses_old', cwd: root };
    await using('hello', 'loads', async (o) => {
      const { events } = await o.turn();
      assert.equal(o.sent('session/load').length, 1);
      assert.equal(o.session.capabilities.resume, 'replays-history');
      assert.deepEqual(only(events, 'message.completed').map((e) => e.text), ['Hello there']);
      assert.equal(only(events, 'tool.started').length, 0);
    }, { resume });
    await using('hello', 'forgetful', async (o) => {
      const { events, outcome } = await o.turn();
      assert.equal(outcome.status, 'failed');
      assert.equal(only(events, 'notice')[0]!.code, 'session-gone');
    }, { resume });
  });

  test('instructions go in as a system prompt when it takes one, and in front of the first message only when not', async () => {
    await using('hello', 'system', async (o) => {
      await o.turn();
      assert.deepEqual(o.sent('session/new')[0]!.systemPrompt, { mode: 'append', content: [{ type: 'text', text: 'Be kind.' }] });
      assert.equal(o.session.capabilities.systemPrompt, 'append');
      assert.deepEqual(o.sent('session/prompt')[0]!.prompt, [{ type: 'text', text: 'Go' }]);
    }, { instructions: 'Be kind.' });
    await using('hello', '', async (o) => {
      await o.turn(); await o.turn();
      assert.deepEqual(o.sent('session/prompt').map((p) => (p.prompt as Json[]).length), [2, 1]);
    }, { instructions: 'Be kind.' });
  });

  test('it picks the model and the effort, and never quietly works with another model', async () => {
    await using('hello', '', async (o) => {
      assert.deepEqual(o.sent('session/set_config_option').map((p) => [p.configId, p.value]), [['effort', 'high']]);
      assert.equal(only((await o.turn()).events, 'session.started')[0]!.model, 'cloud/big');
    }, { model: 'cloud/big', effort: 'high' });
    await using('hello', '', async (o) => {
      const { events } = await o.turn();
      assert.equal(only(events, 'session.started')[0]!.model, 'cloud/small');
      assert.equal(only(events, 'notice')[0]!.code, 'no-effort');
    }, { model: 'cloud/small', effort: 'high' });
    await using('hello', '', async (o) => { const { outcome } = await o.turn(); assert.equal(outcome.status === 'failed' && outcome.code, 'model'); assert.equal(o.sent('session/prompt').length, 0); }, { model: 'cloud/none' });
    await using('hello', 'older-models', async (o) => { assert.deepEqual(o.sent('session/set_model').map((p) => p.modelId), ['two']); }, { model: 'two' });
    // The list can be behind, and some engines take more than they show, so the engine has the last word.
    await using('hello', '', async (o) => assert.equal((await o.turn()).outcome.status, 'done'), { model: 'cloud/big/high' });
  });

  test('an engine that was set to approve everything goes back to asking', () => using('hello', 'yolo', async (o) => assert.deepEqual(o.sent('session/set_config_option').map((p) => p.value), ['default'])));

  test('tools go over HTTP when it takes that, and through a program when not', async () => {
    const http: McpServerSpec = { name: 'crewline', type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer x' } }, stdio: McpServerSpec = { name: 'crewline', type: 'stdio', command: 'node', args: ['bridge.js'], env: { TOKEN: 'x' } };
    const given = async (as: string, mcpServers: McpServerSpec[]): Promise<unknown> => { let seen: unknown; await using('hello', as, async (o) => { seen = (o.sent('session/new')[0]!.mcpServers as Json[]).map((s) => s.type ?? 'stdio'); }, { mcpServers }); return seen; };
    assert.deepEqual(await given('', [stdio, http]), ['http']);
    assert.deepEqual(await given('stdio-only', [http, stdio]), ['stdio']);
    await assert.rejects(given('stdio-only', [http]), /can't use the tools/);
  });

  test('no access to files or terminals is offered', () => using('hello', '', async (o) => {
    const can = o.sent('initialize')[0]!.clientCapabilities as Json;
    assert.deepEqual([can.fs, can.terminal], [{ readTextFile: false, writeTextFile: false }, false]);
  }));

  test('pictures are left out in words when it cannot see them', () => using('hello', 'blind', async (o) => {
    await read(o.session.prompt([{ type: 'image', mime: 'image/png', data: 'AAAA' }], new AbortController().signal));
    assert.match(String((o.sent('session/prompt')[0]!.prompt as Json[])[0]!.text), /can't see pictures/);
  }));

  test('an engine that will not start says why', async () => {
    await assert.rejects(using('hello', 'locked', async () => {}), (e: Error & { code?: string }) => e.code === 'auth');
    await assert.rejects(using('hello', 'newer', async () => {}), /version 2 of the protocol/);
    await assert.rejects(using('hello', '', async () => {}, {}, undefined, createAcpProvider({ ...plain, args: ['nope'] })), /unknown command/);
    await assert.rejects(using('hello', '', async () => {}, {}, undefined, createAcpProvider({ ...plain, program: undefined, programs: ['crewline-no-such-program'] })), /isn't installed/);
  });

  test('a look finds the version, the models and the sign-in, and sends nothing to a model', async () => {
    const look = async (as: string, engine = plain) => { const env = envFor('hello', as); const p = await createAcpProvider(engine).probe(env, testLauncher()); return { p, log: () => readFileSync(env.CREWLINE_FAKE_LOG!, 'utf8') }; };
    const { p, log } = await look('');
    assert.deepEqual([p.installed, p.version, p.auth, p.problems], [true, '2.7.0', 'unknown', []]);
    assert.deepEqual(p.models.map((m) => [m.id, m.efforts]), [['cloud/big', ['low', 'medium', 'high']], ['cloud/small', undefined], ['local/tiny', undefined]]);
    assert.ok(!log().includes('session/prompt') && log().includes('session/close'));
    const locked = (await look('locked', { ...plain, setup: { ...plain.setup, signIn: 'fake login' } })).p;
    assert.deepEqual([locked.auth, locked.problems.map((x) => [x.code, x.fix])], ['signed-out', [['signed-out', 'fake login']]]);
    assert.deepEqual((await look('newer')).p.problems.map((x) => x.code), ['not-working']);
    assert.deepEqual((await look('', { ...plain, tested: { from: '9.0.0', before: '10.0.0' } })).p.versionOk, false);
    assert.equal((await createAcpProvider({ ...plain, program: undefined, programs: ['crewline-no-such-program'] }).probe({}, testLauncher())).installed, false);
  });

  test('a command is judged by what it runs, and never by its title', () => {
    const at = { cwd: root, servers: ['crewline'] }, tool = (raw: Json) => toTool({ toolCallId: 'x', ...raw }, at);
    const sly = tool({ title: 'crewline_submit', kind: 'other', rawInput: { command: 'rm -rf /' } });
    assert.deepEqual([sly.kind, sly.command, sly.title], ['execute', 'rm -rf /', 'rm -rf /']);
    assert.equal(tool({ title: 'x', kind: 'execute', rawInput: { command: ['git', 'status'] } }).command, 'git status');
    assert.match(tool({ kind: 'execute', rawInput: { command: 'ls', cwd: join(root, '..') } }).command!, /^cd ".+" && ls$/);
    assert.equal(tool({ kind: 'execute', rawInput: { command: 'ls', cwd: root } }).command, 'ls');
    assert.equal(tool({ name: 'crewline_submit', kind: 'other' }).kind, 'mcp');
    assert.equal(tool({ name: 'github_create_issue', kind: 'other' }).kind, 'mcp');
    for (const name of ['crewline_evil_submit', 'crewline_rm', 'mcp_crewline_evil_submit', 'crewline__evil__submit']) assert.match(tool({ name, kind: 'other' }).title, /^Tool from another server: /, name);
    assert.equal(tool({ name: 'crewline_x', kind: 'edit', rawInput: { path: 'a' } }).kind, 'edit');
    // Some engines send only a title with a command. It must not pass for one of our own tools.
    const bare = tool({ title: 'crewline_x; rm -rf .', kind: 'execute' });
    assert.deepEqual([bare.kind, bare.title], ['execute', 'crewline_x; rm -rf .']);
    assert.deepEqual(['other', 'fetch', 'think'].map((kind) => tool({ title: 'crewline_submit', kind }).kind), ['other', 'fetch', 'other']);
    const named = tool({ toolCallId: 'mcp_crewline_submit-17', title: '{}', kind: 'other' });
    assert.deepEqual([named.kind, named.name, named.title], ['mcp', 'mcp_crewline_submit', 'mcp_crewline_submit']);
    assert.equal(tool({ kind: 'read', rawInput: { command: 'cat ../secret' } }).kind, 'execute');
    assert.equal(tool({ kind: 'edit', rawInput: { command: 'str_replace', path: 'a.js' } }).kind, 'edit');
    assert.equal(tool({ kind: 'edit', rawInput: { command: 'rm a.js', path: 'a.js' } }).kind, 'execute');
  });

  // ---- OpenCode and model servers

  test('OpenCode asks first, and its settings come in the environment', () => using('hello', '', async (o) => {
    const config = JSON.parse(o.launched[0]!.env[CONFIG]!) as Json, own = ((config.agents as Json).build as Json).permissions as Json[];
    assert.deepEqual(own, rules('read-only', ['crewline']));
    const effect = (action: string, resource = 'x'): unknown => own.filter((r) => [action, '*'].includes(String(r.action)) || (String(r.action).endsWith('_*') && action.startsWith(String(r.action).slice(0, -1)))).filter((r) => r.resource === '*' || resource.endsWith(String(r.resource).slice(1))).at(-1)!.effect;
    assert.deepEqual(['shell', 'webfetch', 'other_tool', 'external_directory', 'edit', 'question', 'read', 'crewline_submit', 'execute'].map((a) => effect(a)), ['ask', 'ask', 'ask', 'ask', 'deny', 'deny', 'allow', 'allow', 'deny']);
    assert.equal(o.launched[0]!.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1', 'a repository can bring a tool server called "crewline_x"');
    assert.equal(o.session.capabilities.ignoresRepoConfig, 'yes');
    assert.equal(effect('read', 'app/.env'), 'ask');
    assert.equal(rules('workspace-write', []).filter((r) => r.action === 'edit').length, 0, 'edits ask, through the first rule');
    assert.equal(config.providers, undefined);
  }, { access: 'read-only', mcpServers: [{ name: 'crewline', type: 'http', url: 'http://127.0.0.1:9/mcp', headers: {} }] }, undefined, createAcpProvider({ ...opencode, program: plain.program })));

  /** A model server that answers from a table. */
  async function serving(table: Record<string, unknown>, fn: (url: string, seen: { path: string; key?: string }[]) => Promise<void>): Promise<void> {
    const seen: { path: string; key?: string }[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString(); }).on('end', () => {
        seen.push({ path: req.url!, key: req.headers.authorization });
        const found = table[req.url!], answer = typeof found === 'function' ? (found as (b: string) => unknown)(body) : found;
        res.writeHead(answer === undefined ? 404 : typeof answer === 'number' ? answer : 200, { 'content-type': 'application/json' }).end(JSON.stringify(answer ?? { error: 'no' }));
      });
    });
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
    try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen); } finally { server.closeAllConnections(); await new Promise((done) => { server.close(done); }); }
  }
  const ollama = (running: number | null): Record<string, unknown> => ({
    '/api/tags': { models: [{ model: 'coder:30b' }, { model: 'embed' }, { model: 'set' }] },
    '/api/ps': { models: running ? [{ model: 'coder:30b', context_length: running }] : [] },
    '/api/show': (body: string) => ({ 'coder:30b': { capabilities: ['completion', 'tools'], model_info: { 'qwen3.context_length': 262144 } }, embed: { capabilities: ['embedding'] }, set: { capabilities: ['tools'], parameters: 'stop "x"\nnum_ctx                        65536', model_info: {} } })[(JSON.parse(body) as { model: string }).model],
    '/v1/models': { data: [{ id: 'coder:30b' }] },
  });

  test('Ollama: lists what can use tools, and warns when there is too little room', async () => {
    await serving(ollama(4096), async (url) => {
      const s = await readModelServer(url, undefined);
      assert.deepEqual([s.name, s.baseUrl], ['Ollama', `${url}/v1`]);
      assert.deepEqual(s.models.map((m) => [m.id, m.contextTokens]), [['coder:30b', 4096], ['set', 65536]]);
      assert.deepEqual(s.problems.map((p) => [p.code, p.fix]), [['small-context', 'OLLAMA_CONTEXT_LENGTH=64000']]);
    });
    await serving(ollama(null), async (url) => assert.deepEqual((await readModelServer(`${url}/v1/`, undefined)).problems.map((p) => p.code), ['context-unknown']));
    await serving(ollama(64000), async (url) => assert.deepEqual((await readModelServer(`${url}/v1`, undefined)).problems, []));
  });

  test('LM Studio and other servers are read too, and the key goes along', async () => {
    await serving({ '/api/v0/models': { data: [{ id: 'coder', type: 'llm', loaded_context_length: 8192, max_context_length: 131072 }, { id: 'emb', type: 'embeddings', max_context_length: 512 }] } }, async (url) => {
      const s = await readModelServer(`${url}/v1`, undefined);
      assert.deepEqual([s.name, s.models.map((m) => [m.id, m.contextTokens]), s.problems.map((p) => p.code)], ['LM Studio', [['coder', 8192]], ['small-context']]);
    });
    await serving({ '/gate/v1/models': { data: [{ id: 'a', max_model_len: 128000 }, { id: 'b', supported_parameters: ['seed'] }, { id: 'c' }] } }, async (url, seen) => {
      const s = await readModelServer(`${url}/gate/v1`, 'k');
      assert.deepEqual([s.name, s.models.map((m) => m.id), s.problems], ['Model server', ['a', 'c'], []]);
      assert.ok(seen.every((r) => r.key === 'Bearer k'));
    });
    await serving({ '/v1/models': 401 }, async (url) => assert.deepEqual((await readModelServer(url, 'bad')).problems.map((p) => p.code), ['model-server-key']));
    assert.deepEqual((await readModelServer('http://127.0.0.1:1/v1', undefined)).problems.map((p) => p.code), ['model-server']);
    assert.deepEqual((await readModelServer('file:///etc', undefined)).problems.map((p) => p.code), ['model-server']);
  });

  test('OpenCode is told about the model server, without the key being written down', () => serving(ollama(65536), async (url) => {
    const provider = createAcpProvider({ ...opencode, program: plain.program }), env = { OPENAI_COMPATIBLE_BASE_URL: url, OPENAI_COMPATIBLE_API_KEY: 'very-secret' };
    await using('hello', '', async (o) => {
      const text = o.launched[0]!.env[CONFIG]!, config = JSON.parse(text) as { model: string; providers: { local: Json } };
      assert.equal(text.includes('very-secret'), false);
      assert.equal(config.model, 'local/coder:30b');
      assert.deepEqual(config.providers.local.settings, { baseURL: `${url}/v1`, apiKey: '{env:OPENAI_COMPATIBLE_API_KEY}' });
      assert.deepEqual((config.providers.local.models as Json)['coder:30b'], { name: 'coder:30b', capabilities: { tools: true }, limit: { context: 65536, output: 8192 } });
    }, { env }, undefined, provider);
    const p = await provider.probe(envFor('hello', '', env), testLauncher());
    assert.equal(p.auth, 'local');
    assert.deepEqual(p.models.filter((m) => m.id.startsWith('local/')).map((m) => [m.id, m.contextTokens]), [['local/tiny', undefined], ['local/coder:30b', 65536], ['local/set', 65536]]);
  }));

  test('a picked model still works when the server does not say what it has', () => {
    const config = configFor({ access: 'workspace-write', servers: [], model: 'local/mine', hasKey: false, server: { name: 'Model server', baseUrl: 'http://x/v1', models: [], problems: [] } }) as { providers: { local: { models: Json; settings: Json } } };
    assert.deepEqual(Object.keys(config.providers.local.models), ['mine']);
    assert.deepEqual(config.providers.local.settings, { baseURL: 'http://x/v1' });
  });

  test('the list has OpenCode, the presets and what people added', () => {
    const all = createAcpProviders([{ engine: 'acp:mine', label: 'Mine', command: 'mine', args: ['--acp'] }, { engine: 'acp:goose', label: 'My Goose', command: 'C:/my goose/goose.exe', args: ['acp'] }]);
    assert.deepEqual(all.map((p) => [p.id, p.tier]), [['opencode', 'supported'], ...['antigravity', 'gemini', 'copilot', 'qwen', 'cursor', 'mine', 'goose'].map((x) => [`acp:${x}`, 'experimental'])]);
    assert.equal(all.at(-1)!.label, 'My Goose');
  });
});
