import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { createSigninLink } from '../server/auth.ts';
import { can, permissionsOf } from '../server/rbac.ts';

// Crewline is for one person: the owner. Checked through the real HTTP API.

let server: App;
let base = '';
let work = '';
type C = { cookie: string };
const owner: C = { cookie: '' };
const stranger: C = { cookie: '' };
let ownerId = '';
const PW = 'correct horse';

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

before(async () => {
  work = mkdtempSync(path.join(tmpdir(), 'crewline-rbac-'));
  server = await buildApp(loadConfig({
    port: 0, host: '127.0.0.1', databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false,
    agentMode: 'simulated', claudeToken: '', githubToken: '', workspaceDir: path.join(work, 'ws'),
    agentUser: '', agentHome: '', agentLauncher: '', allowLocalRepos: true, secretKeyFile: ':memory:', verifyGithubTokens: false,
  }));
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const address = server.app.server.address();
  assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await server.close();
  rmSync(work, { recursive: true, force: true });
});

test('the owner can do everything, and there is no other role', () => {
  for (const p of ['workspace.write', 'agents.talk', 'agents.manage', 'work.approve', 'settings.manage', 'ops.manage'] as const) assert.ok(can('owner', p));
  assert.equal(permissionsOf('owner').length, 6);
  for (const role of ['admin', 'member', 'viewer', '']) assert.deepEqual(permissionsOf(role), [], `${role || 'no role'} can do nothing`);
});

test('the first account is the owner, and nobody else can sign up', async () => {
  assert.equal((await call(stranger, 'GET', '/api/auth/status')).data.setup, true);
  const first = await call(owner, 'POST', '/api/auth/register', { name: 'Owner', email: 'owner@example.com', password: PW });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.user.role, 'owner');
  ownerId = first.data.user.id;
  assert.equal((await call(stranger, 'GET', '/api/auth/status')).data.setup, false);

  const second = await call(stranger, 'POST', '/api/auth/register', { name: 'Someone', email: 'someone@example.com', password: PW });
  assert.equal(second.status, 403);
  assert.match(second.data.error, /already has its owner/);
  assert.equal(stranger.cookie, '', 'no session for them');
  const users = await server.db.query('select id from users');
  assert.equal(users.length, 1);

  const me = (await call(owner, 'GET', '/api/state')).data.me;
  assert.equal(me.role, 'owner');
  assert.equal(me.permissions.length, 6);
});

test('the routes for inviting and managing people are gone', async () => {
  assert.equal((await call(owner, 'POST', '/api/invites', { role: 'member' })).status, 404);
  assert.equal((await call(owner, 'GET', '/api/admin/people')).status, 404);
  assert.equal((await call(owner, 'PATCH', `/api/admin/users/${ownerId}`, { role: 'member' })).status, 404);
  assert.equal((await call(owner, 'PUT', '/api/projects/x/approvers', { people: [] })).status, 404);
  assert.equal((await call(owner, 'PUT', '/api/channels/general/people', { people: [] })).status, 404);
  const s = (await call(owner, 'GET', '/api/state')).data;
  assert.equal(s.settings.teammatesCanUseAgents, undefined);
});

test('nothing works without signing in', async () => {
  assert.equal((await call(stranger, 'GET', '/api/state')).status, 401);
  assert.equal((await call(stranger, 'POST', '/api/messages', { scope: 'c:general', text: 'hi' })).status, 401);
  assert.equal((await call(stranger, 'PATCH', '/api/settings', { maxConcurrent: 5 })).status, 401);
  assert.equal((await call(stranger, 'GET', '/api/audit')).status, 401);
});

test('the owner deletes any message, an agent\'s too, and cards', async () => {
  await call(owner, 'POST', '/api/projects', { name: 'Site', key: 'SITE' });
  const mine = (await call(owner, 'POST', '/api/messages', { scope: 'c:general', text: 'typo, ignore' })).data.message;
  const reply = (await call(owner, 'POST', '/api/messages', { scope: 'c:general', parent: mine.id, text: 'ok' })).data.message;
  const gone = await call(owner, 'DELETE', `/api/messages/${mine.id}`);
  assert.equal(gone.status, 200, JSON.stringify(gone.data));
  assert.deepEqual([...gone.data.ids].sort(), [mine.id, reply.id].sort(), 'a thread goes with its replies');
  const fromAgent = await server.runtime.store.postMessage('c:general', null, 'atlas', 'An agent said this.');
  assert.equal((await call(owner, 'DELETE', `/api/messages/${fromAgent.id}`)).status, 200);
  assert.equal((await call(owner, 'DELETE', `/api/messages/${fromAgent.id}`)).status, 404);

  const card = (await call(owner, 'POST', '/api/cards', { project: 'site', title: 'Delete me' })).data.card;
  await call(owner, 'POST', '/api/messages', { scope: 'card:' + card.id, text: 'a note on the card' });
  assert.equal((await call(owner, 'DELETE', `/api/cards/${card.id}`)).status, 200);
  const s = (await call(owner, 'GET', '/api/state')).data;
  assert.ok(!s.cards.some((c: any) => c.id === card.id));
  assert.ok(!s.messages.some((m: any) => m.scope === 'card:' + card.id), 'its thread is gone too');
  const next = (await call(owner, 'POST', '/api/cards', { project: 'site', title: 'After' })).data.card;
  assert.notEqual(next.id, card.id, 'card numbers are never reused');
});

test('the activity log records what the owner does', async () => {
  await call(owner, 'PATCH', '/api/settings', { maxConcurrent: 4 });
  const log = (await call(owner, 'GET', '/api/audit')).data.audit.map((e: any) => e.action);
  for (const action of ['workspace.created', 'settings.changed', 'card.deleted']) assert.ok(log.includes(action), action);
});

test('guessing one account is slowed down even from many addresses', async () => {
  const other = await buildApp(loadConfig({
    port: 0, host: '127.0.0.1', databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false, trustProxy: true,
    agentMode: 'simulated', claudeToken: '', githubToken: '', workspaceDir: path.join(work, 'ws2'),
    agentUser: '', agentHome: '', agentLauncher: '', allowLocalRepos: true, secretKeyFile: ':memory:', verifyGithubTokens: false,
  }));
  try {
    const attempt = (i: number) => other.app.inject({
      method: 'POST', url: '/api/auth/login', headers: { 'x-forwarded-for': `10.1.1.${i}` },
      payload: { email: 'target@example.com', password: 'wrong guess' },
    });
    for (let i = 1; i <= 10; i++) assert.equal((await attempt(i)).statusCode, 401);
    assert.equal((await attempt(11)).statusCode, 429, 'the eleventh guess at one account is refused, whatever address it claims');
  } finally {
    await other.close();
  }
});

test('a sign-in link made on the server lets a locked-out owner set a new password, once', async () => {
  const first = (await createSigninLink(server.db))!;
  const link = (await createSigninLink(server.db))!;
  assert.equal(link.email, 'owner@example.com');
  const stored = await server.db.query<{ token_hash: string }>('select token_hash from password_resets');
  assert.ok(stored.every((r) => r.token_hash !== link.token), 'the link token is stored hashed');
  assert.equal((await call({ cookie: '' }, 'POST', '/api/auth/reset', { token: first.token, password: 'a brand new password' })).status, 403, 'a newer link cancels an older one');

  assert.equal((await call({ cookie: '' }, 'POST', '/api/auth/reset', { token: link.token, password: 'short' })).status, 400);
  const fresh: C = { cookie: '' };
  const reset = await call(fresh, 'POST', '/api/auth/reset', { token: link.token, password: 'a brand new password' });
  assert.equal(reset.status, 200);
  assert.equal(reset.data.user.id, ownerId);
  assert.equal((await call(fresh, 'GET', '/api/state')).status, 200, 'they are signed in');
  assert.equal((await call(owner, 'GET', '/api/state')).status, 401, 'older sessions are signed out');
  assert.equal((await call({ cookie: '' }, 'POST', '/api/auth/reset', { token: link.token, password: 'another password' })).status, 403, 'the link works once');
  assert.equal((await call({ cookie: '' }, 'POST', '/api/auth/login', { email: 'owner@example.com', password: PW })).status, 401);
  assert.equal((await call(owner, 'POST', '/api/auth/login', { email: 'owner@example.com', password: 'a brand new password' })).status, 200);
});
