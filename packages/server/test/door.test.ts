import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import type { McpServerSpec, Run } from '@crewline/protocol';
import { createDoor } from '../src/engine/index.ts';
import type { Services } from '../src/ports.ts';

/** A real server on a port of its own, as engines meet it. */
const calls: unknown[][] = [], mcp = { http: true, stdio: true };
const services = { config: { version: '1' }, store: { list: () => [{ engine: 'claude', probe: { capabilities: { mcp } } }] }, supervisor: { agentCall: async (...a: unknown[]) => { calls.push(a); return { text: 'Handed in.', isError: a[2] === 'ask', ...(a[2] === 'set_checklist' ? { images: [{ mime: 'image/png', data: 'AAAA' }] } : {}) }; } } } as unknown as Services;
let url = '';
const door = createDoor(services, { url: () => url });
const server = createServer((req, res) => {
  const parts: Buffer[] = [];
  req.on('data', (d: Buffer) => parts.push(d)).on('end', () => { void (async () => {
    const r = await door.handleAgentMcp(new Request(url, { method: req.method!, headers: req.headers as Record<string, string>, ...(req.method === 'POST' ? { body: Buffer.concat(parts) } : {}) }));
    res.writeHead(r.status, Object.fromEntries(r.headers)).end(await r.text());
  })(); });
});
before(async () => { await new Promise<void>((done) => server.listen(0, '127.0.0.1', done)); url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/agent/mcp`; });
after(() => { server.close(); server.closeAllConnections(); });

const run = (kind: Run['kind'], id = 'run_1'): Run => ({ id, epoch: 3, kind, engine: 'claude' }) as Run;
const post = (spec: McpServerSpec, body: unknown, headers = {}): Promise<Response> => fetch(url, { method: 'POST', headers: { ...(spec.type === 'http' ? spec.headers : {}), 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const rpc = (method: string, params = {}, id: number | undefined = 1) => ({ jsonrpc: '2.0', id, method, params });
type Reply = { id: number; result: { tools: { name: string; inputSchema: { type: string } }[]; protocolVersion: string; content: { text: string }[]; isError?: boolean }; error?: { message: string } };
const result = async (r: Response): Promise<Reply> => await r.json() as Reply;

test('an agent can shake hands, see its own tools and use them', async () => {
  const { mcp: [spec], revoke } = door.issue(run('build'));
  assert.equal((await result(await post(spec!, rpc('initialize', { protocolVersion: '2025-06-18' })))).result.protocolVersion, '2025-06-18');
  assert.equal((await post(spec!, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const { tools } = (await result(await post(spec!, rpc('tools/list')))).result;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['ask', 'get_brief', 'report_blocked', 'set_checklist', 'submit']);
  assert.ok(tools.every((t) => t.inputSchema.type === 'object'));
  const done = await result(await post(spec!, rpc('tools/call', { name: 'submit', arguments: { summary: 'x' }, runId: 'run_other', epoch: 99 })));
  assert.equal(done.result.content[0]!.text, 'Handed in.');
  assert.deepEqual(calls.at(-1), ['run_1', 3, 'submit', { summary: 'x' }], 'who it is comes from the token, not from what it says');
  assert.equal((await result(await post(spec!, rpc('tools/call', { name: 'ask' })))).result.isError, true);
  // What a person attached to their words comes along as a picture.
  assert.deepEqual((await result(await post(spec!, rpc('tools/call', { name: 'set_checklist', arguments: { items: [] } })))).result.content, [{ type: 'text', text: 'Handed in.' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }]);
  revoke();
  assert.equal((await post(spec!, rpc('tools/list'))).status, 401, 'after the run the token is worth nothing');
});

test('nobody gets in without a token, or further than it reaches', async () => {
  const { mcp: [spec] } = door.issue(run('review')), before = calls.length;
  for (const Authorization of ['', 'Bearer', 'Bearer nope', 'Basic abc']) assert.equal((await fetch(url, { method: 'POST', headers: { Authorization }, body: '{}' })).status, 401);
  assert.match((await result(await post(spec!, rpc('tools/call', { name: 'submit', arguments: {} })))).error!.message, /no tool called submit/);
  assert.ok((await result(await post(spec!, rpc('approve')))).error);
  assert.equal((await post(spec!, 'not json')).status, 400);
  assert.equal((await post(spec!, `"${'x'.repeat(3e6)}"`)).status, 413);
  assert.equal((await fetch(url, { headers: spec!.type === 'http' ? spec!.headers : {} })).status, 405);
  assert.equal(calls.length, before);
});

test('an engine that only starts programs gets there over the bridge', async () => {
  mcp.http = false;
  const { mcp: [spec], revoke } = door.issue(run('build', 'run_2'));
  mcp.http = true;
  assert.ok(spec!.type === 'stdio');
  assert.ok(!spec!.args.join(' ').includes(spec!.env!.CREWLINE_TOKEN!), 'the token is not on the command line, where others could read it');
  const child = spawn(spec!.command, spec!.args, { env: { ...process.env, ...spec!.env }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator](), next = async (): Promise<Reply> => JSON.parse((await lines.next()).value as string) as Reply;
  const say = (m: unknown): void => { child.stdin.write(`${JSON.stringify(m)}\n`); };
  say(rpc('initialize')); assert.equal((await next()).id, 1);
  say({ jsonrpc: '2.0', method: 'notifications/initialized' });
  say(rpc('tools/call', { name: 'submit', arguments: { summary: 'é “x”' } }, 2));
  const r = await next();
  assert.equal(r.id, 2); assert.equal(r.result.content[0]!.text, 'Handed in.');
  assert.deepEqual(calls.at(-1), ['run_2', 3, 'submit', { summary: 'é “x”' }]);
  revoke();
  say(rpc('tools/list', {}, 3));
  assert.match((await next()).error!.message, /This run is over/);
  const gone = new Promise((done) => child.once('exit', done));
  child.stdin.end();
  assert.equal(await gone, 0);
});
