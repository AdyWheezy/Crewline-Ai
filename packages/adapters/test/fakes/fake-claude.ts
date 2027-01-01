/** Plays Claude Code in stream-json mode. Message shapes follow the published SDK message reference. */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { COST, GONE, HELLO, LONG, RESETS, listen, longCommand, note, raw, scenario, send, start } from '../shared-fake.ts';

type Json = Record<string, unknown>;
const MODEL = 'claude-fake-1';
const KNOWN = ['-p', '--input-format', '--output-format', '--verbose', '--include-partial-messages', '--setting-sources', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--settings', '--mcp-config',
  '--permission-mode', '--permission-prompt-tool', '--tools', '--allowedTools', '--resume', '--session-id', '--model', '--effort', '--append-system-prompt', '--append-system-prompt-file', '--system-prompt-snapshot', '--no-session-persistence'];
start();
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2.1.332 (Claude Code)'); process.exit(0); }
if (argv[0] === 'auth') {
  const out = scenario === 'signed-out';
  console.log(JSON.stringify({ loggedIn: !out, authMethod: out ? 'none' : 'claude.ai', email: 'someone@example.com' }));
  process.exit(out ? 1 : 0);
}
const args = new Map(argv.map((a) => { const at = a.indexOf('='); return at < 0 ? [a, ''] : [a.slice(0, at), a.slice(at + 1)]; }));
for (const flag of args.keys()) if (!KNOWN.includes(flag)) { console.error(`error: unknown option '${flag}'`); process.exit(1); }
const file = args.get('--append-system-prompt-file');
note('instructions', { text: file ? readFileSync(file, 'utf8') : args.get('--append-system-prompt') });
const session_id = args.get('--resume') ?? args.get('--session-id')!;
if (session_id === GONE) { console.error(`No conversation found with session ID: ${session_id}`); process.exit(1); }

/** The real one fills in names from its environment, in these places only. */
const fill = (v: string): string => v.replace(/\$\{(\w+)\}/g, (all, name: string) => process.env[name] ?? all);
const servers = (JSON.parse(args.get('--mcp-config') ?? '{"mcpServers":{}}', (k, v: unknown) => (k === 'headers' || k === 'env' ? Object.fromEntries(Object.entries(v as Record<string, string>).map(([n, x]) => [n, fill(x)])) : v)) as { mcpServers: Record<string, { url: string; headers: Record<string, string> }> }).mcpServers;
let turns = 0, first = true, command: ChildProcess | null = null, current: string[] = [], pending: ((text: string) => void) | null = null, asking: AbortController | null = null;
const out = (m: Json): void => send({ ...m, uuid: randomUUID(), session_id });
const usage = { input_tokens: COST.input, cache_read_input_tokens: COST.cacheRead, cache_creation_input_tokens: COST.cacheWrite, output_tokens: 1 };

function assistant(block: Json, id: string, extra: Json = {}): void {
  out({ type: 'assistant', parent_tool_use_id: null, message: { id, type: 'message', role: 'assistant', model: MODEL, content: [block], stop_reason: null, usage }, ...extra });
}
function result(text: string, extra: Json = {}): void {
  turns++;
  const total = { inputTokens: COST.input * turns, cacheReadInputTokens: COST.cacheRead * turns, cacheCreationInputTokens: COST.cacheWrite * turns, outputTokens: COST.output * turns, webSearchRequests: 0, costUSD: 0.01 * turns, contextWindow: 200000, maxOutputTokens: 64000 };
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_ms: 1, duration_api_ms: 1, result: text, stop_reason: 'end_turn', total_cost_usd: 0.01 * turns, usage, modelUsage: { [MODEL]: total }, permission_denials: [], user_message_uuids: current, terminal_reason: 'completed', ...extra });
}
function hello(): void {
  const id = `msg_${randomUUID()}`, event = (e: Json): void => out({ type: 'stream_event', parent_tool_use_id: null, event: e });
  event({ type: 'message_start', message: { id, model: MODEL, role: 'assistant', content: [], usage } });
  event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
  event({ type: 'content_block_stop', index: 0 });
  assistant({ type: 'thinking', thinking: 'Say hello.', signature: 'x' }, id);
  event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
  for (const text of HELLO) event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } });
  assistant({ type: 'text', text: HELLO.join('') }, id);
  event({ type: 'content_block_stop', index: 1 });
  event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: COST.output } });
  event({ type: 'message_stop' });
  result(HELLO.join(''));
}
function tool(input: Json): string {
  const id = `toolu_${randomUUID()}`;
  assistant({ type: 'tool_use', id, name: 'Bash', input }, `msg_${randomUUID()}`);
  return id;
}
function toolResult(id: string, content: unknown, is_error = false): void {
  out({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
}

/** Asks as the real program does: by calling the MCP tool it was given on the command line. */
async function permission(tool_use_id: string, input: Json): Promise<{ behavior: string; message?: string }> {
  const [, server, name] = args.get('--permission-prompt-tool')!.match(/^mcp__(.+?)__(.+)$/)!;
  const { url, headers } = servers[server!]!;
  asking = new AbortController();
  const post = async (body: Json): Promise<Json> => {
    const res = await fetch(url, { method: 'POST', signal: asking!.signal, headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
    const text = await res.text();
    if (!text) return {};
    return JSON.parse(res.headers.get('content-type')!.startsWith('text/event-stream') ? text.split('\n').find((l) => l.startsWith('data: '))!.slice(6) : text) as Json;
  };
  await post({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake', version: '1' } } });
  await post({ method: 'notifications/initialized' });
  const tools = (await post({ id: 2, method: 'tools/list' })).result as { tools: { name: string }[] };
  if (!tools.tools.some((t) => t.name === name)) throw new Error('no such tool');
  const answer = (await post({ id: 3, method: 'tools/call', params: { name, arguments: { tool_name: 'Bash', input, tool_use_id } } })).result as { content: { type: string; text: string }[] };
  return JSON.parse(answer.content[0]!.text) as { behavior: string; message?: string };
}

async function turn(): Promise<void> {
  if (first) {
    first = false;
    out({ type: 'system', subtype: 'init', apiKeySource: 'none', claude_code_version: '2.1.332', cwd: process.cwd(), tools: args.get('--tools')!.split(','), model: MODEL, permissionMode: 'default', slash_commands: [], output_style: 'default', skills: [], plugins: [],
      mcp_servers: Object.keys(servers).map((name) => ({ name, status: 'connected' })) });
  }
  switch (scenario) {
    case 'ask': {
      const input = { command: 'npm test' }, id = tool(input), answer = await permission(id, input).catch(() => null);
      if (!answer) return;
      if (answer.behavior !== 'allow') { toolResult(id, answer.message, true); return result(`Refused: ${answer.message}`); }
      note('ran');
      toolResult(id, [{ type: 'text', text: 'tests passed' }]);
      return result('Tested');
    }
    case 'slow': case 'stuck': tool({ command: 'npm run dev' }); command = longCommand(); return;
    case 'steer': {
      const id = tool({ command: 'sleep 1' });
      const text = await new Promise<string>((done) => { pending = done; });
      toolResult(id, 'ok');
      return result(`Heard: ${text}`);
    }
    case 'crash': tool({ command: 'npm test' }); process.stderr.write('boom\n'); setTimeout(() => process.exit(3), 20); return;
    case 'malformed': raw('Warning: this is {not json\n\n[1]\n'); return hello();
    case 'unknown': out({ type: 'brand_new', data: 1 }); out({ type: 'system', subtype: 'brand_new' }); return hello();
    case 'long': toolResult(tool({ command: 'cat big' }), 'x'.repeat(LONG)); return hello();
    case 'signed-out': {
      const text = 'Not logged in · Please run /login';
      out({ type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { id: 'm', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], usage: {} } });
      return result(text, { is_error: true });
    }
    case 'limit': {
      const text = "You've hit your session limit", resetsAt = Date.parse(RESETS) / 1000;
      out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour', utilization: 1 } });
      out({ type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { id: 'm', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], usage: {} } });
      return result(text, { is_error: true, api_error_status: 429 });
    }
    default: return hello();
  }
}

listen((m) => {
  if (m.type === 'control_request') {
    if ((m.request as Json).subtype === 'initialize') {
      const model = (value: string, displayName: string, description: string): Json => ({ value, displayName, description, supportsEffort: true, supportedEffortLevels: ['low', 'high'] });
      const models = scenario === 'quiet' ? [] : [model('default', 'Default (recommended)', 'Use the default model'), model('opus', 'Opus', 'Opus 9.1 · Best for everyday work'), { value: 'claude-old-1', displayName: 'Old one', description: '' }];
      return send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], models, account: { email: 'someone@example.com' } } } });
    }
    if ((m.request as Json).subtype !== 'interrupt' || scenario === 'stuck') return;
    command?.kill();
    asking?.abort();
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { still_queued: [], cancelled: [] } } });
    return result('', { subtype: 'error_during_execution', is_error: true, errors: ['Request was aborted.'], terminal_reason: 'aborted_tools' });
  }
  const text = ((m.message as Json).content as { text: string }[]).map((b) => b.text).join('');
  if (pending) { current.push(String(m.uuid)); pending(text); pending = null; return; }
  current = [String(m.uuid)];
  void turn();
}, () => { if (scenario !== 'stuck') { command?.kill(); process.exit(0); } });
