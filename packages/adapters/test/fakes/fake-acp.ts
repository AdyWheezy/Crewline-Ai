/** Plays an agent that speaks the Agent Client Protocol. Shapes follow its schema, and OpenCode's open source code for the rest. */
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { COST, GONE, HELLO, LONG, RESETS, listen, longCommand, note, raw, scenario, send, start } from '../shared-fake.ts';

type Json = Record<string, unknown>;
/** Small differences between engines, for tests of their own: a list of words. */
const as = new Set((process.env.CREWLINE_FAKE_AS ?? '').split(' '));
start();
if (process.argv.includes('--version')) { console.log('fake 2.7.0'); process.exit(0); }
if (!process.argv.includes('acp')) { console.error('error: unknown command'); process.exit(2); }

let sessionId = '', promptId: unknown = null, spent = 0, n = 0, command: ChildProcess | null = null, heard: ((text: string) => void) | null = null, busy = '';
const asking = new Map<unknown, (r: Json) => void>(), chosen: Record<string, string> = { model: 'cloud/big', effort: 'medium', mode: as.has('yolo') ? 'yolo' : 'default' };
const rpc = (m: Json): void => send({ jsonrpc: '2.0', ...m });
const update = (u: Json, id = sessionId): void => rpc({ method: 'session/update', params: { sessionId: id, update: u } });
const words = (text: string, messageId?: string): void => update({ sessionUpdate: 'agent_message_chunk', ...(messageId ? { messageId } : {}), content: { type: 'text', text } });
const text = (t: string): Json[] => [{ type: 'content', content: { type: 'text', text: t } }];
/** Announced empty first and filled in later, as the real one does. */
function tool(id: string, input: Json = { command: 'npm test' }, more: Json = {}): void {
  busy = id;
  update({ sessionUpdate: 'tool_call', toolCallId: id, name: 'shell', title: 'shell', kind: 'execute', status: 'pending', locations: [], rawInput: {}, ...more });
  update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress', title: 'npm test', rawInput: input, ...more });
}
const done = (id: string, status: string, said = '', more: Json = {}): void => { busy = ''; update({ sessionUpdate: 'tool_call_update', toolCallId: id, status, content: text(said), ...more }); };
async function ask(toolCall: Json, options = ['allow_always', 'allow_once', 'reject_once']): Promise<string> {
  const id = `ask-${++n}`;
  rpc({ id, method: 'session/request_permission', params: { sessionId, toolCall, options: options.map((kind) => ({ optionId: `o-${kind}`, kind, name: kind })) } });
  const r = await new Promise<Json>((ok) => { asking.set(id, ok); });
  const said = (r.outcome as Json);
  note('answer', said);
  return String(said.optionId ?? said.outcome);
}
function end(stopReason: string): void {
  if (promptId === null) return;
  const id = promptId;
  promptId = null;
  spent += 0.25;
  if (as.has('cost')) update({ sessionUpdate: 'usage_update', used: 1070, size: 200000, cost: { amount: spent, currency: 'USD' } });
  // OpenCode's figures: cached tokens are counted apart, and are in the total.
  const usage = { inputTokens: COST.input, outputTokens: COST.output, cachedReadTokens: COST.cacheRead, cachedWriteTokens: COST.cacheWrite, totalTokens: COST.input + COST.output + COST.cacheRead + COST.cacheWrite };
  rpc({ id, result: { stopReason, ...(as.has('no-usage') ? {} : { usage }) } });
}
const fail = (code: number, message: string, data: Json = {}): void => { rpc({ id: promptId, error: { code, message, data } }); promptId = null; };
function hello(): void {
  update({ sessionUpdate: 'agent_thought_chunk', messageId: 'm1:r', content: { type: 'text', text: 'Say ' } });
  update({ sessionUpdate: 'agent_thought_chunk', messageId: 'm1:r', content: { type: 'text', text: 'hello.' } });
  for (const piece of HELLO) words(piece, 'm1');
  end('end_turn');
}

async function turn(said: string): Promise<void> {
  const id = `call_${randomUUID()}`;
  switch (scenario) {
    case 'ask': {
      if (said.startsWith('That was refused')) { words('Another way'); return end('end_turn'); }
      tool(id);
      const answer = await ask({ toolCallId: id, title: 'npm test', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' }, locations: [{ path: process.cwd() }] });
      if (answer === 'cancelled') return;
      if (answer === 'o-allow_once') { note('ran'); update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress', content: text('tests ') }); done(id, 'completed', 'tests passed', { rawOutput: { metadata: { exit: 0 } } }); } else done(id, 'failed', 'The user rejected this.');
      if (answer !== 'o-allow_once' && as.has('halts')) return end('cancelled');
      words(answer === 'o-allow_once' ? 'Tested' : 'Refused');
      return end('end_turn');
    }
    case 'slow': case 'stuck': tool(id); command = longCommand(); return;
    case 'steer': {
      tool(id);
      const told = await new Promise<string>((ok) => { heard = ok; });
      done(id, 'completed');
      words(`Heard: ${told}`);
      return end('end_turn');
    }
    case 'crash': tool(id); process.stderr.write('boom\n'); setTimeout(() => process.exit(3), 20); return;
    case 'malformed': raw('Starting {not json\n\n[1]\n{"level":"info"}\n'); return hello();
    case 'unknown': update({ sessionUpdate: 'brand_new', a: 1 }); rpc({ method: 'brand/new', params: {} }); rpc({ id: 'x', method: 'brand/request', params: {} }); rpc({ method: 'session/update', params: null }); return hello();
    case 'long': tool(id); done(id, 'completed', 'x'.repeat(LONG)); return hello();
    case 'limit': return fail(-32003, "You've used all of your plan.", { service: 'session', errorName: 'provider.quota', retryAfterMs: Date.parse(RESETS) - Date.now() });
    case 'signed-out': return fail(-32000, 'provider authentication required');
    case 'files': {
      const path = `${process.cwd()}/src/a.js`;
      update({ sessionUpdate: 'tool_call', toolCallId: id, name: 'edit', title: 'edit', kind: 'edit', status: 'pending', rawInput: { path }, locations: [{ path }] });
      const diff = { type: 'diff', path, oldText: 'one\ntwo\nthree', newText: 'one\n2\nthree' };
      const answer = await ask({ toolCallId: id, kind: 'edit', title: 'src/a.js', content: [diff], locations: [{ path }] });
      if (answer === 'o-allow_once') { note('ran'); done(id, 'completed', 'Edited', { content: [...text('Edited'), diff] }); } else done(id, 'failed', 'No.');
      return end('end_turn');
    }
    case 'story': {
      words('First.', 'm1');
      update({ sessionUpdate: 'plan', entries: [{ content: 'Look', status: 'completed', priority: 'high' }, { content: 'Fix', status: 'in_progress', priority: 'high' }, { content: 'Test', status: 'pending', priority: 'low' }] });
      update({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'subagent', title: 'Look around', kind: 'think', status: 'in_progress', rawInput: { prompt: 'Look' } });
      const child = { rootSessionId: sessionId, childSessionId: 'kid', parentSessionId: sessionId, depth: 1, type: 'update' };
      rpc({ method: 'opencode/session/child_update', params: { ...child, update: { sessionUpdate: 'tool_call', toolCallId: 'k1', name: 'read', title: 'read', kind: 'read', status: 'in_progress', rawInput: { path: 'README.md' } } } });
      rpc({ method: 'opencode/session/child_update', params: { ...child, update: { sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'completed', content: text('# Hi') } } });
      done('c1', 'completed', 'Seen');
      update({ sessionUpdate: 'tool_call', toolCallId: 'c2', name: 'crewline_get_brief', title: 'crewline_get_brief', kind: 'other', status: 'completed', rawInput: {}, content: text('{}') });
      words('Second, ', 'm1');
      words('and last.', 'm1');
      return end('end_turn');
    }
    case 'helper': {
      const _meta = { 'opencode/child-session': { id: 'kid', parentID: sessionId, depth: 1 } };
      update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': { attempt: 1, error: { type: 'provider.rate-limit', message: 'Slow down' } } } });
      update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': null } });
      words('Mine.', 'm1');
      update({ sessionUpdate: 'tool_call', toolCallId: 'kid:k1', name: 'read', title: 'read', kind: 'read', status: 'in_progress', rawInput: { path: 'a.js' }, _meta });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'kid:k1', status: 'completed', content: text('x'), _meta });
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'k', content: { type: 'text', text: 'The helper is done.' }, _meta });
      return end('end_turn');
    }
    case 'cut-off': words('Half'); return end('max_tokens');
    case 'refusal': return end('refusal');
    default: return hello();
  }
}

const option = (id: string, category: string, values: string[]): Json => ({ id, name: id, category, type: 'select', currentValue: chosen[id], options: id === 'model' ? [{ group: 'g', name: 'All', options: values.map((value) => ({ value, name: value.toUpperCase() })) }] : values.map((value) => ({ value, name: value })) });
/** Only the big model thinks harder when asked. */
const options = (): Json => ({ configOptions: [option('model', 'model', ['cloud/big', 'cloud/small', 'local/tiny']), ...(chosen.model === 'cloud/big' ? [option('effort', 'thought_level', ['low', 'medium', 'high'])] : []), option('mode', 'mode', ['default', 'yolo'])] });

listen((m) => {
  const p = (m.params ?? {}) as Json, reply = (result: Json): void => rpc({ id: m.id, result }), refuse = (code: number, message: string): void => rpc({ id: m.id, error: { code, message } });
  if (m.method === undefined) { asking.get(m.id)?.((m.result ?? { outcome: { outcome: 'error' } }) as Json); asking.delete(m.id); return; }
  switch (m.method) {
    case 'initialize': return reply({
      protocolVersion: as.has('newer') ? 2 : 1, agentInfo: { name: 'Fake', version: '2.7.0' }, _meta: { steering: { supported: !as.has('no-steering') } },
      agentCapabilities: { loadSession: !as.has('forgetful'), mcpCapabilities: { http: !as.has('stdio-only') }, promptCapabilities: { image: !as.has('blind') }, sessionCapabilities: { close: {}, ...(as.has('loads') || as.has('forgetful') ? {} : { resume: {} }), ...(as.has('system') ? { systemPrompt: {} } : {}) } },
    });
    case 'session/new': case 'session/resume': case 'session/load':
      if (as.has('locked')) return refuse(-32000, 'Authentication required');
      if (p.sessionId === GONE) return refuse(-32602, `session not found: ${GONE}`);
      sessionId = String(p.sessionId ?? `ses_${randomUUID()}`);
      if (m.method === 'session/load') { update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Old question' } }); words('Old answer', 'old'); update({ sessionUpdate: 'tool_call', toolCallId: 'old', title: 'Old', status: 'completed', kind: 'read' }); }
      return reply({ ...(m.method === 'session/new' ? { sessionId } : {}), ...(as.has('older-models') ? { models: { currentModelId: 'one', availableModels: [{ modelId: 'one', name: 'One' }, { modelId: 'two', name: 'Two' }] } } : as.has('no-options') ? {} : options()) });
    case 'session/set_config_option': if (p.configId === 'model' && !/^(cloud\/(big|small)|local\/tiny)(\/high)?$/.test(String(p.value))) return refuse(-32602, `model not found: ${String(p.value)}`); chosen[String(p.configId)] = String(p.value); return reply(options());
    case 'session/set_model': case 'session/close': return reply({});
    case 'session/prompt': promptId = m.id; return void turn((p.prompt as Json[]).map((b) => String(b.text ?? '')).join('\n'));
    case '_session/steering':
      if (promptId === null) return reply({ outcome: 'promptRequired', reason: 'noRunningTurn' });
      reply({ outcome: 'injected' });
      return heard?.(String((p.prompt as Json[])[0]!.text));
    case 'session/cancel':
      if (scenario === 'stuck') return;
      command?.kill();
      if (busy) done(busy, 'failed', 'Cancelled');
      return end('cancelled');
    default: if (m.id !== undefined) refuse(-32601, `Method not found: ${String(m.method)}`);
  }
}, () => { if (scenario !== 'stuck') { command?.kill(); process.exit(0); } });
