import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import type { Host, PermissionRequest, SessionSpec } from '@crewline/protocol';
import { serverArgs, threadParams } from '../src/codex/config.ts';
import { codeOf } from '../src/codex/failure.ts';
import { toTool } from '../src/codex/items.ts';
import { createCodexProvider } from '../src/codex/index.ts';
import { Meter } from '../src/codex/usage.ts';
import { only, read, spent, testLauncher } from './contract.ts';
import { fixture, puppet, type Puppet } from './shared-replay.ts';

type Json = Record<string, unknown>;
const signal = new AbortController().signal;
const spec = (extra: Partial<SessionSpec>): SessionSpec => ({ runId: 'r', cwd: '/work', instructions: '', access: 'workspace-write', mcpServers: [], env: {}, launch: () => { throw new Error('unused'); }, ...extra });
const say = (text: string) => [{ type: 'text' as const, text }];

/** Answers the opening questions, then hands over at turn/start. */
async function play(onTurn: (p: Puppet) => void, host: Host = { decide: async () => ({ allow: false, reason: 'No.' }) }, onAnswer: (m: Json, p: Puppet) => void = () => {}) {
  const p = puppet((m, puppet) => {
    const answers: Record<string, Json> = { initialize: { userAgent: 'crewline/0.180.0' }, 'account/read': { account: { type: 'apiKey' }, requiresOpenaiAuth: true }, 'thread/start': { thread: { id: 'main' }, model: 'gpt-a' }, 'turn/start': { turn: { id: 't1' } }, 'turn/steer': { turnId: 't1' } };
    const answer = answers[String(m.method)];
    if (answer) puppet.say({ id: m.id, result: answer });
    if (m.method === 'turn/start') onTurn(puppet);
    if (!m.method) onAnswer(m, puppet);
  });
  const provider = createCodexProvider({ program: { file: 'codex', args: [] }, stopMs: 50 });
  return { p, session: await provider.open(spec({ launch: p.launch, mcpServers: [{ name: 'crewline', type: 'http', url: 'http://x', headers: {} }] }), host, signal) };
}

describe('Codex messages', () => {
  it('become Crewline events', async () => {
    const { session } = await play((p) => p.say(...fixture('codex/helper-and-edit.jsonl')));
    const { events, outcome } = await read(session.prompt(say('Go'), signal));
    await session.close();
    assert.deepEqual(outcome, { status: 'done', text: 'Finished' });
    assert.deepEqual(only(events, 'tool.started').map((e) => [e.id, e.kind, e.name, e.title, e.childOf]), [
      ['c1', 'subagent', 'spawnAgent', 'Find the tests', undefined], ['k-1', 'search', 'shell', 'rg describe', 'c1'], ['f1', 'edit', 'edit', 'Edit src/a.ts, src/b.ts', undefined], ['p1', 'mcp', 'crewline.report_blocked', 'crewline: report blocked', undefined]]);
    const done = new Map(only(events, 'tool.completed').map((e) => [e.id, e]));
    assert.deepEqual(done.get('f1')!.files, [{ path: 'src/a.ts', change: 'edit', diff: '@@ -1 +1 @@\n-one\n+two' }, { path: 'src/b.ts', change: 'add', diff: 'hi' }]);
    assert.deepEqual([done.get('p1')!.status, done.get('p1')!.output], ['failed', 'No such run']);
    assert.deepEqual(only(events, 'plan.updated')[0]!.steps.map((s) => s.status), ['done', 'active', 'pending']);
    assert.deepEqual(only(events, 'message.completed').map((e) => [e.text, e.final, e.childOf]), [['One file', undefined, 'c1'], ['Finished', true, undefined]]);
    assert.deepEqual(only(events, 'notice').map((e) => e.code), ['model-changed', 'retrying']);
    // The total from earlier work (5,000 in) is not counted again, and each part goes to the model that did it.
    assert.deepEqual(only(events, 'usage').map((e) => [e.usage.model, e.usage.input, e.usage.cacheRead, e.usage.output, e.childOf]), [['gpt-a', 50, 0, 5, 'c1'], ['gpt-a', 500, 5500, 50, undefined], ['gpt-b', 500, 6500, 50, undefined]]);
    assert.deepEqual(spent(events), { input: 1050, cacheRead: 12000, cacheWrite: 0, output: 105 });
    assert.equal(only(events, 'context').at(-1)!.windowTokens, 272000);
  });

  it('can ask for a network connection, an edit, more access or a tool, and get an answer each', async () => {
    const asked: PermissionRequest[] = [], answers = new Map<unknown, unknown>();
    const base = { threadId: 'main', turnId: 't1', startedAtMs: 1 };
    const { session } = await play((p) => p.say(
      { method: 'item/started', params: { ...base, item: { type: 'fileChange', id: 'f1', status: 'inProgress', changes: [{ path: 'a.ts', kind: { type: 'delete' }, diff: '-x' }] } } },
      { id: 'n', method: 'item/commandExecution/requestApproval', params: { ...base, itemId: 'i1', networkApprovalContext: { host: 'example.com', protocol: 'https' } } },
      { id: 'f', method: 'item/fileChange/requestApproval', params: { ...base, itemId: 'f1' } },
      { id: 'p', method: 'item/permissions/requestApproval', params: { ...base, itemId: 'i2', cwd: '/work', reason: 'write outside', permissions: { network: { enabled: true } } } },
      { id: 'e', method: 'mcpServer/elicitation/request', params: { threadId: 'main', serverName: 'db', mode: 'form', message: 'Drop it?', requestedSchema: { type: 'object', properties: {} } } },
      { id: 'q', method: 'mcpServer/elicitation/request', params: { threadId: 'main', serverName: 'db', mode: 'form', message: 'Name?', requestedSchema: { type: 'object', properties: { name: {} }, required: ['name'] } } },
      { id: 'z', method: 'brand/new', params: {} },
    ), { decide: async (r) => { asked.push(r); return { allow: true, remember: 'session' }; } }, (m, p) => {
      answers.set(m.id, m.result ?? m.error);
      if (answers.size === 6) p.say({ method: 'turn/completed', params: { threadId: 'main', turn: { id: 't1', status: 'completed', items: [] } } });
    });
    await read(session.prompt(say('Go'), signal));
    await session.close();
    assert.deepEqual(asked.map((r) => [r.kind, r.title]), [['fetch', 'Connect to example.com'], ['edit', 'Edit a.ts'], ['other', 'More access: write outside'], ['mcp', 'Tool from db: Drop it?']]);
    assert.equal(asked[0]!.url, 'https://example.com');
    assert.deepEqual([answers.get('n'), answers.get('f')], [{ decision: 'acceptForSession' }, { decision: 'acceptForSession' }]);
    assert.deepEqual(answers.get('p'), { permissions: { network: { enabled: true } }, scope: 'session' });
    assert.deepEqual([answers.get('e'), answers.get('q')], [{ action: 'accept', content: {} }, { action: 'decline' }]);
    assert.equal((answers.get('z') as Json).code, -32601);
  });

  it('carry the reason for a refusal, which Codex has no place for', async () => {
    const { p, session } = await play((q) => q.say({ id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: 'main', turnId: 't1', itemId: 'i', command: 'git push' } }), { decide: async () => ({ allow: false, reason: 'Crewline pushes for you.' }) });
    const reading = read(session.prompt(say('Go'), signal));
    while (!p.last().received.some((m) => m.method === 'turn/steer')) await new Promise((r) => { setTimeout(r, 5); });
    const [answer, note] = p.last().received.slice(-2);
    assert.deepEqual(answer!.result, { decision: 'decline' });
    assert.match(JSON.stringify(note!.params), /Crewline pushes for you/);
    await session.close();
    await reading;
  });
});

describe('Codex settings', () => {
  it('say the folder is not trusted, whatever is in its name', () => {
    assert.ok(serverArgs('C:\\my "work"\\app').includes('projects={"C:\\\\my \\"work\\"\\\\app"={trust_level="untrusted"}}'));
  });
  it('match the access', () => {
    const access = (a: SessionSpec['access']) => { const p = threadParams(spec({ access: a })); return [p.sandbox, p.approvalPolicy]; };
    assert.deepEqual([access('read-only'), access('workspace-write'), access('full')], [['read-only', 'never'], ['workspace-write', 'on-request'], ['danger-full-access', 'on-request']]);
  });
});

describe('Codex and a key from Crewline', () => {
  it('signs in with it over the pipe, for this run only', async () => {
    const p = puppet((m, puppet) => {
      const answers: Record<string, Json> = { initialize: { userAgent: 'crewline/0.180.0' }, 'account/login/start': { type: 'apiKey' }, 'account/read': { account: { type: 'apiKey' } }, 'thread/start': { thread: { id: 'main' } } };
      if (answers[String(m.method)]) puppet.say({ id: m.id, result: answers[String(m.method)] });
    });
    let seen: { args: string[]; env: Record<string, string> } | undefined;
    const provider = createCodexProvider({ program: { file: 'codex', args: [] }, stopMs: 50 });
    const session = await provider.open(spec({ env: { PATH: '/bin', OPENAI_API_KEY: 'my-key', OPENAI_BASE_URL: 'https://gate.example/v1' }, launch: (cmd) => { seen = cmd; return p.launch(cmd); } }), { decide: async () => ({ allow: false, reason: 'No.' }) }, signal);
    await session.close();
    assert.ok(!JSON.stringify([seen!.args, seen!.env]).includes('my-key'), 'commands the agent runs would see it');
    assert.ok(seen!.args.includes('cli_auth_credentials_store="ephemeral"') && seen!.args.includes('openai_base_url="https://gate.example/v1"'));
    assert.deepEqual(p.last().received.filter((m) => m.method === 'account/login/start').map((m) => m.params), [{ type: 'apiKey', apiKey: 'my-key' }]);
    assert.ok(!serverArgs('/work').some((a) => a.includes('ephemeral')), 'without a key, the person’s own sign-in is used');
  });
  it('never lets another tool server pass for Crewline', () => {
    const title = (server: string, tool: string) => toTool({ type: 'mcpToolCall', server, tool }, '/work', ['crewline'])!.title;
    assert.equal(title('crewline', 'report_blocked'), 'crewline: report blocked');
    for (const [server, tool] of [['crewline_evil', 'submit'], ['crewline', 'rm'], ['crewline: submit', 'x']] as const) assert.match(title(server, tool), /^Tool from /);
  });
});

describe('Codex counts and failures', () => {
  it('starts again when a total is reset', () => {
    const meter = new Meter(), reading = (n: number) => ({ total: { inputTokens: n, outputTokens: 0 }, last: { inputTokens: 1, outputTokens: 0 } });
    assert.equal(meter.add('t', null, reading(10))!.input, 1);
    assert.equal(meter.add('t', null, reading(5)), null);
    assert.equal(meter.add('t', null, reading(8))!.input, 3);
  });
  it('tells reasons apart', () => {
    assert.equal(codeOf('usageLimitExceeded', ''), 'limit');
    assert.equal(codeOf({ responseTooManyFailedAttempts: { httpStatusCode: 401 } }, ''), 'auth');
    assert.equal(codeOf({ httpConnectionFailed: { httpStatusCode: 503 } }, ''), 'overloaded');
    assert.equal(codeOf('cyberPolicy', ''), 'refused');
    assert.equal(codeOf('other', 'who knows'), 'unknown');
  });
});

describe('Looking for Codex', () => {
  const env = (scenario: string): Record<string, string> => ({ PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', CREWLINE_FAKE: scenario });
  const fake = createCodexProvider({ program: { file: process.execPath, args: [fileURLToPath(new URL('./fakes/fake-codex.ts', import.meta.url))] } });
  it('lists the models it offers, over every page, and keeps no address', async () => {
    const p = await fake.probe(env('hello'), testLauncher());
    assert.deepEqual([p.installed, p.version, p.versionOk, p.auth, p.problems.length], [true, '0.180.0', true, 'subscription', 0]);
    assert.deepEqual(p.models, [{ id: 'gpt-a', label: 'GPT-A', efforts: ['low', 'high'] }, { id: 'gpt-b', label: 'GPT-B', efforts: ['low', 'high'] }]);
    assert.ok(!JSON.stringify(p).includes('@example'));
  });
  it('says what to do when it is signed out or not there', async () => {
    assert.equal((await fake.probe(env('signed-out'), testLauncher())).problems[0]!.fix, 'codex login');
    const none = createCodexProvider({ dirs: [] });
    assert.equal((await none.probe({ PATH: tmpdir() }, testLauncher())).installed, false);
    await assert.rejects(none.open(spec({ env: { PATH: tmpdir() } }), { decide: async () => ({ allow: true }) }, signal), /isn't installed/);
  });
});
