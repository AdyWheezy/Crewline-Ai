import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import type { AgentEvent, Host, SessionSpec } from '@crewline/protocol';
import { buildArgs, toolsFor } from '../src/claude/args.ts';
import { outcomeOf } from '../src/claude/failure.ts';
import { createClaudeProvider } from '../src/claude/index.ts';
import { toRequest } from '../src/claude/tools.ts';
import { only, read, spent, testLauncher } from './contract.ts';
import { fixture, puppet, type Puppet } from './shared-replay.ts';

type Json = Record<string, unknown>;
const signal = new AbortController().signal;
const host: Host = { decide: async () => ({ allow: false, reason: 'No.' }) };
const spec = (extra: Partial<SessionSpec>): SessionSpec => ({ runId: 'r', cwd: '/work', instructions: '', access: 'workspace-write', mcpServers: [], env: {}, launch: () => { throw new Error('unused'); }, ...extra });
const provider = createClaudeProvider({ program: { file: 'claude', args: [] }, stopMs: 50 });
const say = (text: string) => [{ type: 'text' as const, text }];
async function play(on: (m: Json, p: Puppet) => void, extra: Partial<SessionSpec> = {}) {
  const p = puppet(on);
  return { p, session: await provider.open(spec({ launch: p.launch, ...extra }), host, signal) };
}

describe('Claude messages', () => {
  it('become Crewline events', async () => {
    const { session } = await play((_m, p) => p.say(...fixture('claude/helper-and-edit.jsonl')), { mcpServers: [{ name: 'crewline', type: 'http', url: 'http://x', headers: {} }] });
    const { events, outcome } = await read(session.prompt(say('Go'), signal));
    await session.close();
    assert.deepEqual(outcome, { status: 'done', text: 'Finished' });
    assert.deepEqual(only(events, 'tool.started').map((e) => [e.id, e.kind, e.name, e.title, e.childOf]), [
      ['t1', 'subagent', 'Agent', 'Find the tests', undefined], ['t2', 'search', 'Grep', 'Search for describe\\(', 't1'], ['t3', 'edit', 'Edit', 'Edit src/a.ts', undefined],
      ['t4', 'execute', 'Bash', 'npm test', undefined], ['t5', 'mcp', 'crewline.report_blocked', 'crewline: report blocked', undefined]]);
    const done = new Map(only(events, 'tool.completed').map((e) => [e.id, e]));
    assert.equal(done.get('t1')!.output, 'One file\n[image]');
    assert.equal(done.get('t2')!.childOf, 't1');
    assert.deepEqual(done.get('t3')!.files, [{ path: 'src/a.ts', change: 'edit', diff: '@@ -1,1 +1,1 @@\n-one\n+two' }]);
    assert.deepEqual([done.get('t4')!.status, done.get('t4')!.exitCode], ['failed', 2]);
    assert.deepEqual(only(events, 'reasoning').map((e) => e.text), ['Two things to do.']);
    assert.deepEqual(only(events, 'notice').map((e) => e.code), ['mcp-unavailable', 'retrying', 'compacted']);
    assert.deepEqual(only(events, 'context').map((e) => e.usedTokens), [1031, 1034, 1044, 1054]);
    assert.deepEqual(only(events, 'usage').map((e) => [e.usage.model, e.usage.scope, e.usage.cost?.basis]), [['claude-opus-x', 'cumulative', 'client-estimate'], ['claude-haiku-x', 'cumulative', 'client-estimate']]);
    assert.deepEqual(spent(events), { input: 24, cacheRead: 4120, cacheWrite: 20, output: 330 });
  });

  it('are counted from the replies when it dies before giving a total', async () => {
    const { session } = await play((_m, p) => { p.say(...fixture('claude/helper-and-edit.jsonl').slice(0, 5)); p.exit(1); });
    const { events, outcome } = await read(session.prompt(say('Go'), signal));
    assert.equal(outcome.status, 'failed');
    // The first reply arrives twice with the same id.
    assert.deepEqual(only(events, 'usage').map((e) => e.usage), [{ model: 'claude-opus-x', scope: 'turn', input: 10, cacheRead: 1000, cacheWrite: 20, output: 1 }]);
    await session.close();
  });

  it('keep the turn open when a note arrives just too late for it', async () => {
    const result = (text: string, ids: unknown[]): Json => ({ type: 'result', subtype: 'success', is_error: false, result: text, modelUsage: {}, user_message_uuids: ids });
    const { p, session } = await play((m, puppet) => { if (m.priority === 'next') puppet.say(result('First', [puppet.received[0]!.uuid]), result('Second', [m.uuid])); else puppet.say({ type: 'system', subtype: 'init' }); });
    const { outcome } = await read(session.prompt(say('/clear @file'), signal), (e: AgentEvent) => { if (e.type === 'session.started') void session.steer!(say('also this')); });
    assert.deepEqual(outcome, { status: 'done', text: 'Second' });
    assert.equal(p.last().received[0]!.client_composed, true, 'text that looks like a command is only text');
    await session.close();
  });

  it('refuse a second prompt while the first is running', async () => {
    const { session } = await play(() => {});
    const first = read(session.prompt(say('One'), signal));
    assert.equal((await read(session.prompt(say('Two'), signal))).outcome.status, 'failed');
    await session.close();
    assert.equal((await first).outcome.status, 'stopped');
  });
});

describe('Claude command line', () => {
  const args = (s: Partial<SessionSpec>) => buildArgs(spec(s), { id: 'abc', resume: false }, { url: 'http://127.0.0.1:1/mcp', token: 't' }, { text: s.instructions ?? '' }).args;
  it('never loads settings or MCP servers from the repository', () => {
    const line = args({});
    for (const flag of ['--setting-sources=', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(line.includes(flag), flag);
    assert.ok(!line.some((a) => /dangerously|bypass/i.test(a)));
  });
  it('keeps values that look like flags as values', () => {
    const line = args({ model: '--dangerously-skip-permissions', effort: 'high', instructions: '--resume=x' });
    assert.ok(line.includes('--model=--dangerously-skip-permissions') && line.includes('--append-system-prompt=--resume=x'));
    assert.ok(line.every((a) => a.startsWith('-')));
  });
  it('leaves out every tool that changes things when only reading', () => {
    assert.deepEqual(toolsFor('read-only'), ['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch']);
    assert.ok(toolsFor('workspace-write', 'win32').includes('PowerShell') && !toolsFor('full', 'linux').includes('PowerShell'));
  });
});

describe('What others on the computer can see', () => {
  it('has no tokens in it: those are in the environment, which only the same person can read', () => {
    const mcpServers: SessionSpec['mcpServers'] = [{ name: 'crewline', type: 'http', url: 'http://x', headers: { Authorization: 'Bearer run-token' } }, { name: 'more', type: 'stdio', command: 'node', args: ['b.mjs'], env: { TOKEN: 'other-token' } }];
    const { args, env } = buildArgs(spec({ mcpServers }), { id: 'abc', resume: false }, { url: 'http://127.0.0.1:1/mcp', token: 'ask-token' }, { text: '' });
    assert.ok(!/run-token|other-token|ask-token/.test(args.join(' ')));
    assert.deepEqual(Object.values(env), ['Bearer ask-token', 'Bearer run-token', 'other-token']);
    const { mcpServers: given } = JSON.parse(args.find((a) => a.startsWith('--mcp-config='))!.slice(13)) as { mcpServers: Record<string, Json> };
    assert.deepEqual([given.crewline!.headers, given.more!.env], [{ Authorization: '${CREWLINE_MCP_2}' }, { TOKEN: '${CREWLINE_MCP_3}' }]);
  });
});

describe('Claude permission requests', () => {
  it('say what is wanted in plain terms', () => {
    const edit = toRequest('1', 'Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b\nc' }, '/work', 't');
    assert.deepEqual([edit.kind, edit.title, edit.paths, edit.diff, edit.toolId], ['edit', 'Edit src/a.ts', ['src/a.ts'], '-a\n+b\n+c', 't']);
    assert.equal(toRequest('1', 'WebFetch', { url: 'https://example.com' }, '/work').url, 'https://example.com');
    assert.equal(toRequest('1', 'mcp__db__drop', {}, '/work').kind, 'mcp');
  });
  it('never let another tool server pass for Crewline', () => {
    const title = (tool: string) => toRequest('1', tool, {}, '/work', undefined, ['crewline']).title;
    assert.equal(title('mcp__crewline__get_brief'), 'crewline: get brief');
    for (const tool of ['mcp__crewline_evil__submit', 'mcp__crewline__evil__submit', 'mcp__crewline__rm', 'mcp__Crewline__submit', 'mcp__crewline', 'mcp__crewline:__submit']) assert.match(title(tool), /^Tool from /, tool);
    assert.match(toRequest('1', 'mcp__crewline__submit', {}, '/work').title, /^Tool from /, 'not given, so not ours');
  });
});

describe('Claude failures', () => {
  const failed = (m: Json, error?: string) => { const o = outcomeOf({ subtype: 'success', is_error: true, ...m }, error, 'Claude'); return o.status === 'failed' ? o.code : o.status; };
  it('are told apart', () => {
    assert.equal(failed({}, 'authentication_failed'), 'auth');
    assert.equal(failed({ api_error_status: 529 }), 'overloaded');
    assert.equal(failed({}, 'model_not_found'), 'model');
    assert.equal(failed({ terminal_reason: 'prompt_too_long' }), 'context-full');
    assert.equal(failed({ subtype: 'error_max_turns' }), 'turn-limit');
    assert.equal(failed({ result: 'who knows' }), 'unknown');
    assert.equal(failed({ is_error: false, stop_reason: 'refusal' }), 'refused');
  });
});

describe('Looking for Claude', () => {
  const env = (scenario: string): Record<string, string> => ({ PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', CREWLINE_FAKE: scenario });
  const fake = createClaudeProvider({ program: { file: process.execPath, args: [fileURLToPath(new URL('./fakes/fake-claude.ts', import.meta.url))] } });
  it('finds the version and the kind of sign-in, and keeps no address', async () => {
    const p = await fake.probe(env('hello'), testLauncher());
    assert.deepEqual([p.installed, p.version, p.versionOk, p.auth, p.problems.length], [true, '2.1.332', true, 'subscription', 0]);
    assert.ok(!JSON.stringify(p).includes('@'));
    assert.equal((await fake.probe({ ...env('hello'), ANTHROPIC_API_KEY: 'k' }, testLauncher())).auth, 'api-key');
  });
  it('lists the models the program has, or the names that always work', async () => {
    assert.deepEqual((await fake.probe(env('hello'), testLauncher())).models, [{ id: 'opus', label: 'Opus 9.1', efforts: ['low', 'high'] }, { id: 'claude-old-1', label: 'Old one' }]);
    assert.deepEqual((await fake.probe(env('quiet'), testLauncher())).models.map((m) => m.id), ['fable', 'opus', 'sonnet', 'haiku']);
  });
  it('says how to sign in', async () => {
    const p = await fake.probe(env('signed-out'), testLauncher());
    assert.equal(p.auth, 'signed-out');
    assert.equal(p.problems[0]!.fix, 'claude auth login');
  });
  it('finds it right after winget installed it, with the PATH from before', { skip: process.platform !== 'win32' }, async (t) => {
    const local = mkdtempSync(join(tmpdir(), 'crewline-winget-')), put = (...at: string[]) => { mkdirSync(join(local, 'Microsoft', 'WinGet', ...at), { recursive: true }); writeFileSync(join(local, 'Microsoft', 'WinGet', ...at, 'claude.exe'), ''); };
    t.after(() => rmSync(local, { recursive: true, force: true }));
    const look = async (): Promise<string> => (await createClaudeProvider({ dirs: [] }).probe({ PATH: tmpdir(), LOCALAPPDATA: local }, testLauncher())).problems[0]!.code;
    assert.equal(await look(), 'not-installed');
    put('Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe');
    assert.equal(await look(), 'not-working', 'this one is an empty file, but it was found');
    rmSync(join(local, 'Microsoft'), { recursive: true });
    put('Links');
    assert.equal(await look(), 'not-working');
  });
  it('says how to install it when it is not there', async () => {
    const none = createClaudeProvider({ dirs: [] });
    const p = await none.probe({ PATH: tmpdir() }, testLauncher());
    assert.deepEqual([p.installed, p.problems[0]!.code], [false, 'not-installed']);
    await assert.rejects(none.open(spec({ env: { PATH: tmpdir() } }), host, signal), /isn't installed/);
  });
});
