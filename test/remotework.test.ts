import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { hashAgentToken, newAgentToken } from '../server/mcp.ts';

// A remote agent's long work: what it reports keeps it going, silence stops it, and the Project Manager looks in on it.
// A minute lasts 40 ms here, so the 30-minute setting is 1.2 seconds.

let server: App;
let dataDir = '';
let client: Client;
let lead: any;
let answer: (input: any) => Promise<void> = async () => {};
const prompts: string[] = [];
const stalled: string[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 15000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(20);
  }
  throw new Error('Timed out waiting for ' + what);
}
async function use(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const r: any = await client.callTool({ name, arguments: args });
  return r.content.map((c: any) => c.text).join('\n');
}
/** Gives Remy a card, and has Remy take it. */
async function takeCard(title: string): Promise<{ cardId: string; runId: number; task: string }> {
  const store = server.runtime.store;
  const card = await store.createCard({ projectId: 'app', title, desc: 'Do it.', col: 'doing', who: 'remy', createdBy: null } as any);
  const run = await server.runtime.enqueue({ agentId: 'remy', cardId: card.id, target: { scope: 'card:' + card.id, parent: null }, kind: 'work', task: title, requestedBy: lead.id, origin: null });
  const task = await use('wait_for_task', { wait_seconds: 5 });
  assert.match(task, new RegExp(`^Task ${run!.id}\\b`));
  return { cardId: card.id, runId: run!.id, task };
}
const run = async (id: number) => (await server.runtime.store.getRun(id))!;
const thread = async (cardId: string) => (await server.runtime.store.threadMessages('card:' + cardId, null, 50)).map((m) => m.text);
const ended = (id: number) => waitFor('the task to end', async () => { const r = await run(id); return !['queued', 'running'].includes(r.status) && r; });

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'crewline-away-'));
  server = await buildApp(loadConfig({ port: 0, host: '127.0.0.1', databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false, agentMode: 'simulated', secretKeyFile: ':memory:', verifyGithubTokens: false, workspaceDir: path.join(dataDir, 'w'), agentUser: '', agentHome: '', agentLauncher: '' } as any));
  const { runtime } = server, { store } = runtime;
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(server.app.server.address() as any).port}`;
  const signup = await server.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Olive', email: 'olive@example.com', password: 'a-long-test-password-1' } });
  const cookie = String([signup.headers['set-cookie']].flat()[0]).split(';')[0];
  assert.equal((await server.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: { name: 'App', key: 'APP' } })).statusCode, 200);
  assert.equal((await server.app.inject({ method: 'PATCH', url: '/api/settings', headers: { cookie }, payload: { runTimeoutMinutes: 30 } })).statusCode, 200);
  lead = await store.lead();
  await runtime.createAgent({ name: 'Remy', role: 'Remote builder', model: 'remote', instructions: '', canCode: false, isRemote: true, projectId: 'app', briefing: 'Build things.' }, lead.id);
  const token = newAgentToken();
  await store.updateAgent('remy', { tokenHash: hashAgentToken(token) });
  runtime.minuteMs = 40;
  (runtime as any).runner = {
    name: 'away',
    run: async (input: any) => {
      if (input.kind === 'lookin') { prompts.push(input.prompt); await answer(input); }
      if (input.kind === 'stalled') stalled.push(input.task);
      return { sessionId: null, result: '', turns: 1, error: null };
    },
  };
  client = new Client({ name: 'test-remote', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
});

after(async () => {
  await client.close();
  await server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('a remote agent that reports its steps keeps going past the limit, and people can see the steps', async () => {
  answer = (input) => input.call('judge_run', { going_in_circles: false, why: 'Each page it builds is a new one.' });
  const { cardId, runId, task } = await takeCard('Many pages');
  assert.match(task, /call report_progress after each real step, and at least every 10 minutes/);
  for (let i = 1; i <= 14; i++) { // 2.8 seconds: more than twice the limit.
    assert.equal(await use('report_progress', { did: `Built page ${i}`, result: 'It renders.' }), 'Noted. Carry on.');
    await sleep(200);
  }
  assert.equal((await run(runId)).status, 'running');
  assert.ok((await thread(cardId)).some((t) => /checked on Remy after 3\d minutes: it's getting somewhere/.test(t)));
  assert.match(prompts[0], /Remy works on another machine\. You only see what it reported/);
  assert.match(prompts[0], /Did: Built page 1\b/);
  assert.match(await use('complete_task', { summary: 'All pages are built.' }), /is complete/);
  const done = await run(runId), steps = await server.runtime.store.runSteps(runId);
  assert.equal(done.status, 'done');
  assert.equal(done.steps, steps.length, 'the count on the task is the number of steps');
  assert.equal(steps.filter((s) => s.kind === 'tool' && s.tool === 'Did').length, 14);
  assert.ok(steps.some((s) => s.tool === 'complete_task'), 'the Crewline tools it uses are steps too');
  await sleep(1500);
  assert.equal((await run(runId)).status, 'done', 'a finished task has no clock left running');
});

test('a remote agent going in circles is stopped, is told so, and its card goes back to the Project Manager', async () => {
  answer = (input) => input.call('judge_run', { going_in_circles: true, why: 'The same test fails the same way every time.' });
  const { cardId, runId } = await takeCard('Round and round');
  let reply = '';
  for (let i = 0; i < 40 && !/was ended/.test(reply); i++) { reply = await use('report_progress', { did: 'Ran npm test', result: '1 failed', failed: true }); await sleep(100); }
  assert.match(reply, new RegExp(`Task ${runId} was ended while you were working on it, so stop work on it now\\..*going in circles\\. The same test fails.*card_id ${cardId}.*wait_for_task`));
  assert.match(prompts.at(-1)!, /- \d+ times: Did: Ran npm test/);
  assert.match(await use('complete_task', { summary: 'I think it is done.' }), /was ended while you were working on it/);
  assert.equal((await run(runId)).status, 'stopped', 'it cannot finish a task that was stopped');
  await waitFor('the Project Manager to decide about the card', async () => stalled.some((t) => /Round and round/.test(t) && /don't start it again with the same instructions/.test(t)));
  assert.equal((await thread(cardId)).filter((t) => /^Remy stopped: /.test(t)).length, 1);
  assert.equal((await server.runtime.store.getAgent('remy'))!.status, 'idle');
});

test('silence stops a remote task, unless the agent said its next step is a long one', async () => {
  answer = (input) => input.call('judge_run', { going_in_circles: false, why: 'It announced a long build.' });
  const silent = await takeCard('Goes quiet');
  assert.equal((await ended(silent.runId)).error, 'Stopped after 30 minutes without hearing from it.');
  assert.match(await use('post_message', { text: 'Still here!' }), /was ended while you were working on it/);

  const long = await takeCard('A long build');
  await use('report_progress', { did: 'Started the full build', quiet_minutes: 60 });
  await sleep(2200); // 55 minutes without a word.
  assert.equal((await run(long.runId)).status, 'running');
  await use('complete_task', { summary: 'The build passed.' });
  assert.equal((await run(long.runId)).status, 'done');
});

test('a remote task from before a restart gets a new clock, and stopping it by hand ends that too', async () => {
  answer = (input) => input.call('judge_run', { going_in_circles: false, why: 'Fine.' });
  const { runId } = await takeCard('Spans a restart');
  const away = (server.runtime as any).away as Map<number, any>;
  // What a restart leaves: the task still running in the database, and no clock.
  for (const { active } of away.values()) (server.runtime as any).clearTimers(active);
  away.clear();
  await server.runtime.sweepRemote();
  assert.ok(away.has(runId));
  assert.equal((await server.runtime.stop(runId)).status, 'stopped');
  assert.equal(away.size, 0);
  assert.equal((await server.runtime.store.getAgent('remy'))!.status, 'idle');
  assert.match(await use('report_progress', { did: 'Carried on regardless' }), /Stopped by the owner/);
});
