import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { toolsFor } from '../server/agentTools.ts';
import { loadConfig } from '../server/config.ts';

// A remote agent, invited by the PM, connects over MCP, takes a card, pushes a branch and gets merged.

let server: App;
let base = '';
let work = '';
let origin = '';
let seedDir = '';
type Client2 = { cookie: string };
const owner: Client2 = { cookie: '' };
const stranger: Client2 = { cookie: '' }; // not signed in

async function call(client: Client2, method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(client.cookie ? { cookie: client.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) client.cookie = setCookie.split(';')[0];
  return { status: res.status, data: (await res.json()) as any };
}
const state = async () => (await call(owner, 'GET', '/api/state')).data;
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 15000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for ' + what);
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'safe.directory=*', '-c', 'user.name=Remote', '-c', 'user.email=remote@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();

async function connect(token: string) {
  const client = new Client({ name: 'test-remote', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  return client;
}
const text = (r: any): string => r.content.map((c: any) => c.text).join('\n');

before(async () => {
  work = mkdtempSync(path.join(tmpdir(), 'crewline-remote-'));
  server = await buildApp(loadConfig({
    port: 0, host: '127.0.0.1', databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false,
    agentMode: 'simulated', claudeToken: '', githubToken: '', workspaceDir: path.join(work, 'workspaces'),
    agentUser: '', agentHome: '', agentLauncher: '', allowLocalRepos: true, secretKeyFile: ':memory:', verifyGithubTokens: false,
  }));
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const address = server.app.server.address();
  assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;

  origin = path.join(work, 'origin.git');
  git(work, 'init', '--bare', '--quiet', origin);
  seedDir = path.join(work, 'remote-clone');
  git(work, 'clone', '--quiet', origin, seedDir);
  writeFileSync(path.join(seedDir, 'README.md'), '# App\n');
  git(seedDir, 'add', '-A');
  git(seedDir, 'commit', '--quiet', '-m', 'Initial commit');
  git(seedDir, 'push', '--quiet', 'origin', 'HEAD:main');

  await call(owner, 'POST', '/api/auth/register', { name: 'Ada Owner', email: 'ada@example.com', password: 'correct horse' });
  await call(owner, 'POST', '/api/projects', { name: 'Site', key: 'site' });
  await call(owner, 'PATCH', '/api/projects/site', { repoUrl: origin, defaultBranch: 'main' });
  await call(owner, 'POST', '/api/projects', { name: 'Other', key: 'oth' });
  await call(owner, 'POST', '/api/cards', { project: 'oth', title: 'Something private' });
});

after(async () => {
  await server.close();
  rmSync(work, { recursive: true, force: true });
});

let token = '';

test('the PM invites a remote agent and the owner gets its invite prompt', async () => {
  const pm = (await state()).agents.find((a: any) => a.id === 'pm');
  const invite = toolsFor(pm).find((t) => t.name === 'invite_remote_agent')!;
  const reply = await invite.handler(
    { runtime: server.runtime, run: { id: 0, agentId: 'pm', cardId: null, scope: 'p:site', parent: null, kind: 'chat' } as any, agent: pm, posted: { value: false } },
    { name: 'Remy', role: 'Web agent', project_key: 'SITE', briefing: 'You build pages for the marketing site. Keep changes small and match the existing style.' },
  );
  assert.match(reply, /Created the remote agent Remy \(id remy\)/);
  const remy = (await state()).agents.find((a: any) => a.id === 'remy');
  assert.deepEqual([remy.isRemote, remy.projectId, remy.reportsTo, remy.hasToken], [true, 'site', 'pm', false]);
  assert.ok(!JSON.stringify(remy).includes('token_hash'));

  assert.equal((await call(stranger, 'POST', '/api/agents/remy/invite')).status, 401);
  const res = await call(owner, 'POST', '/api/agents/remy/invite');
  assert.equal(res.status, 200);
  const m = res.data.prompt.match(/claude mcp add --transport http crewline (\S+)\/mcp --header "Authorization: Bearer (crw_[A-Za-z0-9_-]+)"/);
  assert.ok(m, 'the prompt has a working connect command');
  assert.equal(m[1], base);
  token = m[2];
  assert.match(res.data.prompt, /You build pages for the marketing site/);
  assert.match(res.data.prompt, /crewline\/CARD-ID/);
  assert.ok(!JSON.stringify(await state()).includes(token), 'the token is never in the workspace state');
});

test('only a valid token connects, and the remote agent gets worker tools', async () => {
  await assert.rejects(connect('crw_' + 'x'.repeat(43)));
  const client = await connect(token);
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const n of ['wait_for_task', 'complete_task', 'post_message', 'submit_for_review', 'read_board']) assert.ok(names.includes(n), n);
  for (const n of ['approve_card', 'assign_and_start', 'create_agent', 'invite_remote_agent']) assert.ok(!names.includes(n), n);
  const empty = await client.callTool({ name: 'wait_for_task', arguments: { wait_seconds: 1 } });
  assert.match(text(empty), /No task yet/);
  assert.ok((await state()).agents.find((a: any) => a.id === 'remy').lastSeen, 'connecting marks it as seen');
  await client.close();
});

test('the PM assigns a card; the remote agent works it and pushes a branch; a person approves the merge', async () => {
  const card = (await call(owner, 'POST', '/api/cards', { project: 'site', title: 'Add an about page' })).data.card;
  const pm = (await state()).agents.find((a: any) => a.id === 'pm');
  const assign = toolsFor(pm).find((t) => t.name === 'assign_and_start')!;
  const ctx = { runtime: server.runtime, run: { id: 0, agentId: 'pm', cardId: card.id, scope: 'card:' + card.id, parent: null, kind: 'chat' } as any, agent: pm, posted: { value: false } };
  assert.match(await assign.handler(ctx, { card_id: card.id, agent_id: 'remy', instructions: 'Add an about page with a short team blurb.' }), /waiting for Remy/);
  const otherCard = (await state()).cards.find((c: any) => c.p === 'oth');
  await assert.rejects(assign.handler(ctx, { card_id: otherCard.id, agent_id: 'remy', instructions: 'Not your project at all.' }), /only works in its own project/);

  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await state()).runs.find((r: any) => r.agentId === 'remy').status, 'queued', 'the queue never runs remote agents itself');

  const client = await connect(token);
  const task = text(await client.callTool({ name: 'wait_for_task', arguments: { wait_seconds: 5 } }));
  assert.match(task, new RegExp(card.id));
  assert.match(task, /Add an about page with a short team blurb/);
  assert.equal((await state()).runs.find((r: any) => r.agentId === 'remy').status, 'running');

  const denied = await client.callTool({ name: 'read_thread', arguments: { card_id: otherCard.id } });
  assert.equal(denied.isError, true);
  assert.match(text(denied), /only have access to your own project/);

  await client.callTool({ name: 'post_message', arguments: { card_id: card.id, text: 'Starting on the about page.' } });
  assert.ok((await state()).messages.some((m: any) => m.scope === 'card:' + card.id && m.author === 'remy'));

  // The remote agent's own clone: commit on crewline/<card> and push to "GitHub".
  git(seedDir, 'checkout', '--quiet', '-b', 'crewline/' + card.id, 'origin/main');
  writeFileSync(path.join(seedDir, 'about.html'), '<h1>About us</h1>\n');
  git(seedDir, 'add', '-A');
  git(seedDir, 'commit', '--quiet', '-m', 'Add an about page');
  git(seedDir, 'push', '--quiet', 'origin', 'crewline/' + card.id);

  const submitted = await client.callTool({ name: 'submit_for_review', arguments: { card_id: card.id, summary: 'Added about.html with a short team blurb.' } });
  assert.equal(submitted.isError, undefined, text(submitted));
  const flagged = await waitFor('the PM to send it to a person', async () => (await state()).cards.find((c: any) => c.id === card.id && c.needsHuman));
  assert.equal(flagged.col, 'review', "the PM can't merge a remote agent's work itself");
  const pmNow = (await state()).agents.find((a: any) => a.id === 'pm');
  const approveTool = toolsFor(pmNow).find((t) => t.name === 'approve_card')!;
  await server.runtime.store.updateCard(card.id, { needsHuman: false });
  await assert.rejects(approveTool.handler({ ...ctx, run: { ...ctx.run, origin: null, hops: 0 } }, { card_id: card.id, rationale: 'Looks fine to me.' }), /remote agent/);
  const approved = await call(owner, 'POST', `/api/cards/${card.id}/approve`);
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.card.col, 'done');
  assert.match(git(work, '--git-dir', origin, 'show', 'main:about.html'), /About us/);

  assert.match(text(await client.callTool({ name: 'complete_task', arguments: { summary: 'About page is done.' } })), /complete/);
  const run = (await state()).runs.find((r: any) => r.agentId === 'remy');
  assert.equal(run.status, 'done');
  const replies = (await state()).messages.filter((m: any) => m.scope === 'card:' + card.id && m.author === 'remy');
  assert.equal(replies.length, 1, 'the summary is not posted again after the agent already replied');
  await client.close();
});

test('the owner can add a remote agent directly, under the PM', async () => {
  assert.equal((await call(stranger, 'POST', '/api/agents/remote', { name: 'Ivy', role: 'Remote tester', projectId: 'site' })).status, 401);
  assert.equal((await call(owner, 'POST', '/api/agents/remote', { name: 'Ivy', role: 'Remote tester', projectId: 'nope' })).status, 400);
  const made = await call(owner, 'POST', '/api/agents/remote', { name: 'Ivy', role: 'Remote tester', projectId: 'site' });
  assert.equal(made.status, 200);
  assert.deepEqual([made.data.agent.isRemote, made.data.agent.projectId, made.data.agent.reportsTo], [true, 'site', 'pm']);
  assert.match(made.data.agent.briefing, /Ivy, a Remote tester on the project "Site"/, 'a default briefing is written');
  const invite = await call(owner, 'POST', '/api/agents/ivy/invite');
  const ivyToken = invite.data.prompt.match(/Bearer (crw_[A-Za-z0-9_-]+)/)[1];
  const client = await connect(ivyToken);
  assert.match(text(await client.callTool({ name: 'wait_for_task', arguments: { wait_seconds: 1 } })), /No task yet/);
  await client.close();
});

test('a remote agent added to a channel gets messages there', async () => {
  const before = await call(owner, 'POST', '/api/messages', { scope: 'c:general', text: '@Remy are you in here yet?' });
  await waitFor('the note that Remy is not in the channel', async () => (await state()).messages.some((m: any) => m.parent === before.data.message.id && m.author === 'system'));
  const channel = await call(owner, 'PUT', '/api/channels/general/agents', { agents: ['pm', 'remy'] });
  assert.ok(channel.data.channel.agents.includes('remy'));
  const posted = await call(owner, 'POST', '/api/messages', { scope: 'c:general', text: '@Remy are you there?' });
  const client = await connect(token);
  const task = text(await client.callTool({ name: 'wait_for_task', arguments: { wait_seconds: 5 } }));
  assert.match(task, /are you there/);
  await client.callTool({ name: 'complete_task', arguments: { summary: 'Yes, I am here.' } });
  await waitFor('the reply in the channel thread', async () => (await state()).messages.some((m: any) => m.parent === posted.data.message.id && m.author === 'remy'));
  await client.close();
});

test('revoking access disconnects the remote agent', async () => {
  const client = await connect(token);
  assert.equal((await call(owner, 'DELETE', '/api/agents/remy/invite')).status, 200);
  await assert.rejects(client.callTool({ name: 'wait_for_task', arguments: { wait_seconds: 1 } }));
  await assert.rejects(connect(token));
  assert.equal((await state()).agents.find((a: any) => a.id === 'remy').hasToken, false);
});
