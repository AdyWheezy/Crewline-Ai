/** Plays `codex app-server`. Message shapes follow the JSON schema in its open source repository. */
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { COST, GONE, HELLO, LONG, RESETS, listen, longCommand, note, raw, scenario, send, start } from '../shared-fake.ts';

type Json = Record<string, unknown>;
const MODEL = 'gpt-fake';
start();
if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0); }
if (!process.argv.includes('app-server')) { console.error('error: unrecognized subcommand'); process.exit(2); }

let ready = false, threadId = '', turnId = '', prompts = 0, command: ChildProcess | null = null, heard: ((text: string) => void) | null = null, decided: ((d: string) => void) | null = null;
const say = (method: string, params: Json): void => send({ method, params });
const item = (phase: 'started' | 'completed', it: Json): void => say(`item/${phase}`, { threadId, turnId, item: it, [`${phase}AtMs`]: Date.now() });
const shell = (id: string, status: string, extra: Json = {}): Json => ({ type: 'commandExecution', id, command: 'npm test', commandActions: [{ type: 'unknown', command: 'npm test' }], cwd: process.cwd(), status, ...extra });

function usage(): void {
  const one = { inputTokens: COST.input + COST.cacheRead + COST.cacheWrite, cachedInputTokens: COST.cacheRead, cacheWriteInputTokens: COST.cacheWrite, outputTokens: COST.output, reasoningOutputTokens: 5, totalTokens: COST.input + COST.cacheRead + COST.cacheWrite + COST.output };
  prompts++;
  const total = Object.fromEntries(Object.entries(one).map(([k, v]) => [k, v * prompts]));
  // The real one can repeat a reading, for example when only a limit changed.
  for (let i = 0; i < 2; i++) say('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total, last: one, modelContextWindow: 272000 } });
}
function end(status: string, error: Json | null = null): void {
  const id = turnId;
  say('turn/completed', { threadId, turn: { id, status, items: [], error } });
}
function hello(): void {
  item('started', { type: 'reasoning', id: 'r1', summary: [], content: [] });
  item('completed', { type: 'reasoning', id: 'r1', summary: ['Say hello.'], content: [] });
  message(HELLO.join(''), HELLO);
  usage();
  end('completed');
}
function message(text: string, pieces: string[] = [text]): void {
  const id = `msg_${randomUUID()}`;
  item('started', { type: 'agentMessage', id, text: '', phase: 'final_answer' });
  for (const delta of pieces) say('item/agentMessage/delta', { threadId, turnId, itemId: id, delta });
  item('completed', { type: 'agentMessage', id, text, phase: 'final_answer' });
}

async function turn(): Promise<void> {
  say('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [], error: null } });
  const id = `call_${randomUUID()}`;
  switch (scenario) {
    case 'ask': {
      item('started', shell(id, 'inProgress'));
      send({ method: 'item/commandExecution/requestApproval', id: 7, params: { threadId, turnId, itemId: id, startedAtMs: Date.now(), kind: 'command', command: 'npm test', cwd: process.cwd(), reason: null } });
      const decision = await new Promise<string>((done) => { decided = done; });
      say('serverRequest/resolved', { threadId, requestId: 7 });
      if (decision === 'accept') {
        note('ran');
        say('item/commandExecution/outputDelta', { threadId, turnId, itemId: id, delta: 'tests passed\n' });
        item('completed', shell(id, 'completed', { aggregatedOutput: 'tests passed\n', exitCode: 0, durationMs: 5 }));
      } else item('completed', shell(id, 'declined'));
      if (decision === 'cancel') return end('interrupted');
      message(decision === 'accept' ? 'Tested' : 'Refused');
      return end('completed');
    }
    case 'slow': case 'stuck': item('started', shell(id, 'inProgress')); command = longCommand(); return;
    case 'steer': {
      item('started', shell(id, 'inProgress'));
      const text = await new Promise<string>((done) => { heard = done; });
      item('completed', shell(id, 'completed', { exitCode: 0 }));
      message(`Heard: ${text}`);
      return end('completed');
    }
    case 'crash': item('started', shell(id, 'inProgress')); process.stderr.write('boom\n'); setTimeout(() => process.exit(3), 20); return;
    case 'malformed': raw('Warning: this is {not json\n\n[1]\n'); return hello();
    case 'unknown': say('brand/new', { threadId, a: 1 }); item('completed', { type: 'brandNew', id: 'z' }); send({ method: 'brand/request', id: 99, params: {} }); return hello();
    case 'long': item('started', shell(id, 'inProgress')); item('completed', shell(id, 'completed', { aggregatedOutput: 'x'.repeat(LONG), exitCode: 0 })); return hello();
    case 'limit':
      say('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Date.parse(RESETS) / 1000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null } } });
      return end('failed', { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded', additionalDetails: null });
    case 'signed-out': return end('failed', { message: 'Unauthorized', codexErrorInfo: 'unauthorized', additionalDetails: null });
    default: return hello();
  }
}

listen((m) => {
  const p = (m.params ?? {}) as Json, reply = (result: Json): void => send({ id: m.id, result }), refuse = (message: string): void => send({ id: m.id, error: { code: -32600, message } });
  if (m.method === undefined) { if (m.id === 7) decided?.((m.result as Json).decision as string); return; }
  if (m.method !== 'initialize' && !ready) return refuse('Not initialized');
  switch (m.method) {
    case 'initialize': ready = true; return reply({ userAgent: 'crewline/0.180.0 (Test 1.0; x86_64) unknown', codexHome: process.cwd(), platformFamily: 'unix', platformOs: 'linux' });
    case 'initialized': return;
    case 'account/login/start': return reply({ type: 'apiKey' });
    case 'account/read': return reply({ account: scenario === 'signed-out' ? null : { type: 'chatgpt', email: 'someone@example.com', planType: 'pro' }, requiresOpenaiAuth: true });
    case 'model/list': {
      const model = (id: string, hidden = false): Json => ({ id, model: id, displayName: id.toUpperCase(), description: '', hidden, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'high', description: '' }] });
      return reply(p.cursor ? { data: [model('gpt-b')], nextCursor: null } : { data: [model('gpt-a'), model('gpt-secret', true)], nextCursor: '2' });
    }
    case 'thread/start': case 'thread/resume': {
      if (p.threadId === GONE) return refuse(`no rollout found for thread id ${GONE}`);
      threadId = (p.threadId as string | undefined) ?? randomUUID();
      const thread = { id: threadId, sessionId: threadId, projectId: null, preview: '', modelProvider: 'openai', createdAt: 1, updatedAt: 1, status: { type: 'idle' }, cwd: process.cwd(), cliVersion: '0.180.0', source: 'appServer', ephemeral: false, turns: [] };
      reply({ thread, model: MODEL, modelProvider: 'openai', cwd: process.cwd(), approvalPolicy: p.approvalPolicy, approvalsReviewer: 'user', sandbox: { type: 'readOnly' } });
      return say('thread/started', { thread });
    }
    case 'turn/start': turnId = randomUUID(); reply({ turn: { id: turnId, status: 'inProgress', items: [], error: null } }); return void turn();
    case 'turn/steer':
      if (p.expectedTurnId !== turnId) return refuse('no active turn');
      reply({ turnId });
      heard?.((p.input as { text: string }[])[0]!.text);
      return;
    case 'turn/interrupt':
      if (scenario === 'stuck') return;
      command?.kill();
      reply({});
      return end('interrupted');
    default: return refuse(`Unknown method ${String(m.method)}`);
  }
}, () => { if (scenario !== 'stuck') { command?.kill(); process.exit(0); } });
