import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { toolsFor } from '../server/agentTools.ts';
import { loadConfig } from '../server/config.ts';
import { describeCall } from '../server/runners.ts';
import type { RunInput, RunOutput } from '../server/runners.ts';

// What a run did (its steps), what it used (tokens), card checklists and card flow.
// The agent itself is a stand-in that reports what a real one would.

let server: App;
let base = '';
let work = '';
type C = { cookie: string };
const owner: C = { cookie: '' };
let ownerId = '';
/** What the stand-in agent reports for its next run. */
let next: { steps: [string, string, string?, boolean?][]; out: Partial<RunOutput> } = { steps: [], out: {} };
const resumes: (string | null)[] = [];

async function call(client: C, method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(client.cookie ? { cookie: client.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) client.cookie = setCookie.split(';')[0];
  return { status: res.status, data: (await res.json()) as any };
}
const state = async (c: C = owner) => (await call(c, 'GET', '/api/state')).data;
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 15000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for ' + what);
}
const settled = () => waitFor('the agents to finish', async () => !(await state()).runs.some((r: any) => r.status === 'queued' || r.status === 'running'));
/** Runs the stand-in agent once on a card and returns the finished run. */
async function runOn(cardId: string, agentId = 'atlas') {
  await settled();
  const run = await server.runtime.enqueue({ agentId, cardId, target: { scope: 'card:' + cardId, parent: null }, kind: 'work', task: 'Do the work.', requestedBy: ownerId, origin: ownerId });
  assert.ok(run, 'the run was queued');
  return waitFor('the run to end', async () => (await state()).runs.find((r: any) => r.id === run!.id && r.status !== 'queued' && r.status !== 'running'));
}
const usage = (model: string, input: number, output: number, cacheRead: number, cacheWrite: number, requests: number, cost: number) => ({ model, input, output, cacheRead, cacheWrite, requests, cost });

before(async () => {
  work = mkdtempSync(path.join(tmpdir(), 'crewline-activity-'));
  server = await buildApp(loadConfig({
    port: 0, host: '127.0.0.1', databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false,
    agentMode: 'simulated', claudeToken: '', githubToken: '', workspaceDir: path.join(work, 'ws'),
    agentUser: '', agentHome: '', agentLauncher: '', allowLocalRepos: true, secretKeyFile: ':memory:', verifyGithubTokens: false,
  }));
  server.runtime.runner = {
    name: 'stand-in',
    run: async (input: RunInput): Promise<RunOutput> => {
      resumes.push(input.resume ?? null);
      for (const [kind, text, tool, ok] of next.steps) input.onStep?.({ kind: kind as 'text', text, tool, ok });
      return { sessionId: 'sess-1', result: '', turns: next.steps.length, error: null, ...next.out } as RunOutput;
    },
  } as never;
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const address = server.app.server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const first = await call(owner, 'POST', '/api/auth/register', { name: 'Owner', email: 'owner@example.com', password: 'a-long-test-password-1' });
  ownerId = first.data.user.id;
  await call(owner, 'POST', '/api/projects', { name: 'Shop', key: 'SHOP' });
  await call(owner, 'POST', '/api/cards', { project: 'shop', title: 'Speed up search' });
  await server.runtime.store.updateCard('SHOP-1', { who: 'atlas' });
});

after(async () => {
  await server.close();
  rmSync(work, { recursive: true, force: true });
});

test("a run's steps are kept in order and can be read back", async () => {
  next = { steps: [['text', 'Looking at the query.'], ['tool', 'npm test', 'Bash'], ['result', '3 passed', undefined, true], ['tool', 'src/a.ts', 'Edit'], ['result', 'No such file', undefined, false]], out: {} };
  const run = await runOn('SHOP-1');
  assert.equal(run.steps, 5);
  assert.ok(run.lastStep > 0, 'the run says when it last did something');
  const got = await call(owner, 'GET', `/api/runs/${run.id}/steps`);
  assert.equal(got.status, 200);
  assert.deepEqual(got.data.steps.map((s: any) => [s.seq, s.kind, s.tool, s.text, s.ok]), [
    [1, 'text', null, 'Looking at the query.', null], [2, 'tool', 'Bash', 'npm test', null], [3, 'result', null, '3 passed', true],
    [4, 'tool', 'Edit', 'src/a.ts', null], [5, 'result', null, 'No such file', false],
  ]);
  const later = await call(owner, 'GET', `/api/runs/${run.id}/steps?after=${got.data.steps[2].id}`);
  assert.deepEqual(later.data.steps.map((s: any) => s.seq), [4, 5], 'only the steps after the one named');
  assert.equal((await call({ cookie: '' }, 'GET', `/api/runs/${run.id}/steps`)).status, 401);
  assert.equal((await call(owner, 'GET', '/api/runs/999999/steps')).status, 404);
});

test('tool calls are described the way a person would read them', () => {
  const cwd = path.join(work, 'repo');
  assert.deepEqual(describeCall('Bash', { command: 'npm test' }, cwd), { tool: 'Bash', text: 'npm test' });
  const read = describeCall('Read', { file_path: path.join(cwd, 'src', 'a.ts') }, cwd);
  assert.deepEqual([read.tool, read.text.replace(/\\/g, '/')], ['Read', 'src/a.ts'], 'paths are shown from the project folder');
  const own = describeCall('mcp__crewline__post_message', { text: 'Done.' }, cwd);
  assert.deepEqual([own.tool, own.text], ['post_message', 'text: Done.'], "Crewline's own tools lose their prefix");
});

test('token use is saved per model, and a resumed session only counts what the run added', async () => {
  // First run: Claude reports 1,000 output tokens for the session so far.
  next = { steps: [['text', 'One.']], out: { usage: { counted: [usage('claude-opus-5-5', 90, 1000, 5000, 400, 4, 0)], reported: [usage('claude-opus-5-5', 100, 1000, 5000, 400, 0, 0.5)] } } };
  const first = await runOn('SHOP-1');
  // Second run resumes it. The report now covers both runs (1,300), but this run's own replies came to 300.
  next = { steps: [['text', 'Two.']], out: { usage: { counted: [usage('claude-opus-5-5', 20, 300, 800, 50, 2, 0)], reported: [usage('claude-opus-5-5', 130, 1300, 5900, 460, 0, 0.7)] } } };
  const second = await runOn('SHOP-1');
  assert.equal(resumes.at(-1), 'sess-1', 'the second run picked the session back up');
  const rows = await server.db.query<{ run_id: number; input: string; output: string; cache_read: string; requests: number; cost_usd: number }>(
    'select run_id, input, output, cache_read, requests, cost_usd from run_usage order by id');
  const of = (id: number) => rows.filter((r) => Number(r.run_id) === id).map((r) => [Number(r.input), Number(r.output), Number(r.cache_read), Number(r.requests), Math.round(Number(r.cost_usd) * 100) / 100]);
  assert.deepEqual(of(first.id), [[100, 1000, 5000, 4, 0.5]]);
  assert.deepEqual(of(second.id), [[30, 300, 900, 2, 0.2]], 'the earlier run is not counted twice');

  // A third run whose report already covers only itself is kept as reported.
  next = { steps: [], out: { usage: { counted: [usage('claude-opus-5-5', 10, 200, 100, 0, 1, 0)], reported: [usage('claude-opus-5-5', 12, 200, 100, 0, 0, 0.1)] } } };
  const third = await runOn('SHOP-1');
  const row = (await server.db.query<{ output: string }>('select output from run_usage where run_id = $1', [third.id]))[0];
  assert.equal(Number(row.output), 200);
});

test('analytics adds it up by model, agent and project', async () => {
  assert.equal((await call({ cookie: '' }, 'GET', '/api/usage?days=7')).status, 401);
  const got = await call(owner, 'GET', '/api/usage?days=7&tz=0');
  assert.equal(got.status, 200);
  const d = got.data;
  assert.deepEqual([d.totals.output, d.totals.input, d.totals.requests], [1500, 142, 7]);
  assert.equal(d.totals.total, d.totals.input + d.totals.output + d.totals.cacheRead + d.totals.cacheWrite);
  assert.ok(d.totals.runs >= 4 && d.totals.done >= 4, 'the runs that ended are counted');
  assert.deepEqual(d.byModel.map((m: any) => [m.model, m.output]), [['claude-opus-5-5', 1500]]);
  assert.equal(d.byAgent.find((a: any) => a.agentId === 'atlas').output, 1500);
  assert.equal(d.byProject.find((p: any) => p.projectId === 'shop').output, 1500);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(d.daily.find((x: any) => x.day === today).output, 1500, 'days are keyed by the viewer\'s date');
  assert.equal((await call(owner, 'GET', '/api/usage?days=5')).data.days, 7, 'an unknown period falls back to a week');
});

test('an agent keeps a checklist on its own card', async () => {
  const s = await state();
  const atlas = s.agents.find((a: any) => a.id === 'atlas'), pixel = s.agents.find((a: any) => a.id === 'pixel');
  const ctx = (agent: any) => ({ runtime: server.runtime, agent, posted: { value: false }, run: { id: 0, agentId: agent.id, cardId: 'SHOP-1', scope: 'card:SHOP-1', parent: null, kind: 'work', origin: ownerId, hops: 0 } as any });
  const tool = (agent: any) => toolsFor(agent).find((t) => t.name === 'set_progress')!;
  await tool(atlas).handler(ctx(atlas), { card_id: 'SHOP-1', steps: [{ title: 'Profile the query', done: true }, { title: 'Add the index', done: false }] });
  const card = (await state()).cards.find((c: any) => c.id === 'SHOP-1');
  assert.deepEqual(card.subtasks, [{ t: 'Profile the query', done: true }, { t: 'Add the index', done: false }]);
  await assert.rejects(tool(pixel).handler(ctx(pixel), { card_id: 'SHOP-1', steps: [{ title: 'Mine now', done: true }] }), 'another agent cannot rewrite it');
});

test('card moves are recorded, and show up as flow', async () => {
  await settled();
  await call(owner, 'POST', '/api/cards', { project: 'shop', title: 'Flow card' });
  const id = (await state()).cards.find((c: any) => c.title === 'Flow card').id;
  for (const col of ['doing', 'review', 'doing', 'review', 'done']) await server.runtime.store.updateCard(id, { col });
  await server.runtime.store.updateCard(id, { title: 'Flow card, renamed' });
  const moves = await server.db.query<{ from_col: string | null; to_col: string }>('select from_col, to_col from card_moves where card_id = $1 order by id', [id]);
  assert.deepEqual(moves.map((m) => [m.from_col, m.to_col]), [[null, 'backlog'], ['backlog', 'doing'], ['doing', 'review'], ['review', 'doing'], ['doing', 'review'], ['review', 'done']], 'a rename is not a move');
  const d = (await call(owner, 'GET', '/api/usage?days=7')).data;
  assert.ok(d.totals.cardsDone >= 1);
  assert.deepEqual([d.flow.reviewed, d.flow.rework], [2, 1], 'one of two submissions was sent back');
  assert.ok(d.flow.columns.some((c: any) => c.col === 'review' && c.n === 2));
});
