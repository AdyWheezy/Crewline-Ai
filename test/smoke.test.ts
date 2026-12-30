import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { toolsFor } from '../server/agentTools.ts';
import { loadConfig } from '../server/config.ts';
import { ClaudeRunner, skillOptions } from '../server/runners.ts';

// End-to-end checks against a real server: in-memory database, simulated agents, real git.

let server: App;
let base = '';
let work = '';
const events: any[] = [];

type Client = { cookie: string };
async function call(client: Client, method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(client.cookie ? { cookie: client.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) client.cookie = setCookie.split(';')[0];
  return { status: res.status, data: (await res.json()) as any };
}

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
  execFileSync('git', ['-c', 'safe.directory=*', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();

before(async () => {
  work = mkdtempSync(path.join(tmpdir(), 'crewline-test-'));
  server = await buildApp(loadConfig({
    port: 0, host: '127.0.0.1', databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false,
    agentMode: 'simulated', claudeToken: '', githubToken: '', workspaceDir: path.join(work, 'workspaces'),
    agentUser: '', agentHome: '', agentLauncher: '', allowLocalRepos: true,
    secretKeyFile: ':memory:', verifyGithubTokens: false,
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

const owner: Client = { cookie: '' };
const stranger: Client = { cookie: '' }; // not signed in
let ownerId = '';
/** The workspace as a browser gets it, but with each run's whole task and summary, which browsers aren't sent. */
const state = async () => {
  const s = (await call(owner, 'GET', '/api/state')).data;
  if (s.runs) s.runs = await Promise.all(s.runs.map((r: any) => server.runtime.store.getRun(r.id)));
  return s;
};

test('the first account becomes the owner, and nobody else can sign up', async () => {
  assert.equal((await call({ cookie: '' }, 'GET', '/api/auth/status')).data.setup, true);
  assert.equal((await call({ cookie: '' }, 'GET', '/api/state')).status, 401);

  const first = await call(owner, 'POST', '/api/auth/register', { name: 'Ada Owner', email: 'Ada@Example.com', password: 'correct horse' });
  assert.equal(first.status, 200);
  assert.equal(first.data.user.role, 'owner');
  ownerId = first.data.user.id;

  assert.equal((await call(stranger, 'POST', '/api/auth/register', { name: 'Mo', email: 'mo@example.com', password: 'correct horse' })).status, 403, 'a second account is refused');
  assert.equal((await call(stranger, 'GET', '/api/state')).status, 401);
});

test('sign-in checks the password and sign-out ends the session', async () => {
  assert.equal((await call({ cookie: '' }, 'POST', '/api/auth/login', { email: 'ada@example.com', password: 'nope nope nope' })).status, 401);
  const again: Client = { cookie: '' };
  assert.equal((await call(again, 'POST', '/api/auth/login', { email: 'ada@example.com', password: 'correct horse' })).status, 200);
  assert.equal((await call(again, 'GET', '/api/state')).status, 200);
  await call(again, 'POST', '/api/auth/logout');
  assert.equal((await call(again, 'GET', '/api/state')).status, 401);
});

test('requests from another site are refused', async () => {
  const res = await fetch(base + '/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: owner.cookie, origin: 'https://evil.example' },
    body: JSON.stringify({ name: 'Nope', key: 'NOP' }),
  });
  assert.equal(res.status, 403);
});

test('the team starts with a Project Manager that the others report to', async () => {
  const s = await state();
  assert.deepEqual(s.agents.map((a: any) => a.id), ['pm', 'atlas', 'pixel', 'scout', 'quill', 'devops']);
  const pm = s.agents[0];
  assert.equal(pm.isLead, true);
  assert.equal(pm.canCode, false);
  assert.ok(s.agents.slice(1, 5).every((a: any) => a.reportsTo === 'pm' && a.canCode));
  assert.deepEqual([s.agents[5].isOps, s.agents[5].reportsTo, s.agents[5].canCode], [true, null, false], 'Dev-Ops answers to the owner, not the PM');
  assert.equal(s.settings.maxConcurrent, 3);
  assert.equal(s.ownerId, ownerId);
  assert.equal(s.agentMode, 'simulated');
  assert.equal(JSON.stringify(s).includes('password'), false);
});

test('the PM turns a request into a card, a worker does it, and the PM approves it', async () => {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: owner.cookie } });
  ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });

  assert.equal((await call(owner, 'POST', '/api/projects', { name: 'Docs site', key: 'doc' })).status, 200);
  const posted = await call(owner, 'POST', '/api/messages', { scope: 'p:doc', text: 'Write a getting started guide' });
  assert.equal(posted.status, 200);

  const card = await waitFor('the card to be done', async () => (await state()).cards.find((c: any) => c.p === 'doc' && c.col === 'done'));
  assert.equal(card.id, 'DOC-1');
  assert.equal(card.who, 'quill', 'a docs request goes to the docs agent');
  assert.equal(card.approvedBy, 'pm');

  const s = await state();
  const replies = s.messages.filter((m: any) => m.parent === posted.data.message.id);
  assert.ok(replies.some((m: any) => m.author === 'pm' && m.text.includes('DOC-1')), 'the PM replies in the thread');
  const thread = s.messages.filter((m: any) => m.scope === 'card:DOC-1').map((m: any) => m.text).join('\n');
  assert.match(thread, /assigned this to Quill/);
  assert.match(thread, /submitted this for review/);
  assert.match(thread, /Project Manager approved this/);
  const runs = s.runs.filter((r: any) => r.cardId === 'DOC-1');
  assert.deepEqual(runs.map((r: any) => `${r.agentId}:${r.kind}:${r.status}`), ['quill:work:done', 'pm:review:done']);

  assert.ok(events.some((e) => e.type === 'run' && e.run.status === 'running'), 'runs show up live');
  assert.ok(events.some((e) => e.type === 'card' && e.card.id === 'DOC-1' && e.card.col === 'review'));
  ws.close();
});

test('the PM flags risky work for the owner, and only the owner can approve it', async () => {
  await call(owner, 'POST', '/api/projects', { name: 'Accounts', key: 'acc' });
  await call(owner, 'POST', '/api/messages', { scope: 'p:acc', text: 'Add rate limiting to the login endpoint' });
  const card = await waitFor('the PM to flag the card', async () => (await state()).cards.find((c: any) => c.p === 'acc' && c.needsHuman));
  assert.equal(card.col, 'review');
  assert.ok(card.flagReason);

  assert.equal((await call(stranger, 'POST', `/api/cards/${card.id}/approve`)).status, 401, 'nobody else can approve agent work');
  const approved = await call(owner, 'POST', `/api/cards/${card.id}/approve`);
  assert.equal(approved.status, 200);
  assert.equal(approved.data.card.col, 'done');
  assert.equal(approved.data.card.approvedBy, ownerId);
});

test('workers cannot approve, and no agent can move a card to Done with a tool', async () => {
  const s = await state();
  const atlas = s.agents.find((a: any) => a.id === 'atlas');
  const pm = s.agents.find((a: any) => a.id === 'pm');
  const names = (a: any) => toolsFor(a).map((t) => t.name);
  assert.ok(!names(atlas).includes('approve_card'));
  assert.ok(!names(atlas).includes('assign_and_start'));
  assert.ok(names(atlas).includes('submit_for_review'));
  assert.ok(names(pm).includes('approve_card'));
  assert.ok(!names(pm).includes('submit_for_review'));
  const update = toolsFor(atlas).find((t) => t.name === 'update_card')!;
  assert.throws(() => (update.shape.column as any).parse('done'));
});

test('at most N agents run at once', async () => {
  await call(owner, 'PATCH', '/api/settings', { maxConcurrent: 1 });
  let maxSeen = 0;
  const timer = setInterval(() => { maxSeen = Math.max(maxSeen, server.runtime.runningCount()); }, 2);
  const posted = await call(owner, 'POST', '/api/messages', { scope: 'c:general', text: '@Atlas @Pixel @Scout quick hello from the owner' });
  await waitFor('all three replies', async () => (await state()).messages.filter((m: any) => m.parent === posted.data.message.id).length >= 3);
  clearInterval(timer);
  assert.equal(maxSeen, 1);
  assert.equal((await call(stranger, 'PATCH', '/api/settings', { maxConcurrent: 5 })).status, 401);
  await call(owner, 'PATCH', '/api/settings', { maxConcurrent: 3 });
});

test('the PM can add, change and remove the agents that report to it', async () => {
  const s = await state();
  const pm = s.agents.find((a: any) => a.id === 'pm');
  const atlas = s.agents.find((a: any) => a.id === 'atlas');
  assert.ok(!toolsFor(atlas).some((t) => t.name === 'create_agent'), 'workers cannot manage the team');
  const tools = toolsFor(pm);
  const use = (name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.handler(
    { runtime: server.runtime, run: { id: 0, agentId: 'pm', cardId: null, scope: 'c:general', parent: null, kind: 'chat' } as any, agent: pm, posted: { value: false } },
    args,
  );

  assert.match(await use('create_agent', { name: 'Echo', role: 'Mobile agent', instructions: 'You build and test the mobile app.' }), /Added Echo with id echo/);
  let echo = (await state()).agents.find((a: any) => a.id === 'echo');
  assert.equal(echo.reportsTo, 'pm');
  assert.equal(echo.canCode, true);
  assert.equal(echo.model, (await state()).settings.defaultModel);

  await use('update_agent', { agent_id: 'echo', model: 'claude-opus-5-5', writes_code: false, max_turns: 30 });
  echo = (await state()).agents.find((a: any) => a.id === 'echo');
  assert.deepEqual([echo.model, echo.canCode, echo.maxTurns], ['claude-opus-5-5', false, 30]);
  assert.ok((await state()).messages.some((m: any) => m.scope === 'c:general' && /Project Manager updated Echo/.test(m.text)), 'the PM\'s changes are announced');

  await assert.rejects(use('update_agent', { agent_id: 'pm', model: 'claude-haiku-5-5' }), /can't change yourself/);
  await assert.rejects(use('create_agent', { name: 'Atlas', role: 'Duplicate', instructions: 'A second agent with the same name.' }), /already an agent called Atlas/);
  await server.runtime.store.updateAgent('scout', { reportsTo: null });
  await assert.rejects(use('remove_agent', { agent_id: 'scout', reason: 'Not needed any more.' }), /doesn't report to you/);
  await server.runtime.store.updateAgent('scout', { reportsTo: 'pm' });

  // The team has a ceiling.
  const extra: string[] = [];
  while ((await state()).agents.filter((a: any) => !a.archived).length < 12) {
    const name = `Temp${String.fromCharCode(65 + extra.length)}`;
    await use('create_agent', { name, role: 'Temporary agent', instructions: 'A temporary agent for this test.' });
    extra.push(name.toLowerCase());
  }
  await assert.rejects(use('create_agent', { name: 'Overflow', role: 'One too many', instructions: 'This one should not be created.' }), /already has 12 agents/);
  for (const id of [...extra, 'echo']) await use('remove_agent', { agent_id: id, reason: 'Done with the test.' });
  assert.ok(!(await state()).agents.some((a: any) => a.id === 'echo' && !a.archived));
});

test('an agent can be set to reply in plain English', async () => {
  const pm = (await state()).agents.find((a: any) => a.isLead);
  assert.equal(pm.plainEnglish, true, 'the Project Manager starts with plain-English replies');
  assert.equal((await call(stranger, 'PATCH', '/api/agents/pm', { plainEnglish: false })).status, 401);
  const off = await call(owner, 'PATCH', '/api/agents/pm', { plainEnglish: false });
  assert.equal(off.status, 200);
  assert.equal(off.data.agent.plainEnglish, false);
  assert.equal((await call(owner, 'PATCH', '/api/agents/pm', { plainEnglish: true })).data.agent.plainEnglish, true);
  const prompt = await (server.runtime as any).systemPrompt({ ...pm, plainEnglish: true }, { cwd: '.', canWrite: false, note: '' });
  assert.match(prompt, /Write in plain English/);
  assert.doesNotMatch(await (server.runtime as any).systemPrompt({ ...pm, plainEnglish: false }, { cwd: '.', canWrite: false, note: '' }), /Write in plain English/);
});

test('the owner can add, edit and remove agents', async () => {
  assert.equal((await call(stranger, 'POST', '/api/agents', { name: 'Nova', role: 'Data agent' })).status, 401);
  const made = await call(owner, 'POST', '/api/agents', { name: 'Nova', role: 'Data agent', model: 'claude-haiku-5-5', instructions: 'You handle data work.', canCode: true });
  assert.equal(made.status, 200);
  assert.equal(made.data.agent.id, 'nova');
  assert.equal(made.data.agent.reportsTo, 'pm');
  assert.equal((await call(owner, 'POST', '/api/agents', { name: 'Nova', role: 'Again' })).status, 409);
  const edited = await call(owner, 'PATCH', '/api/agents/nova', { model: 'claude-opus-5-5', maxTurns: 20 });
  assert.equal(edited.data.agent.model, 'claude-opus-5-5');
  assert.equal(edited.data.agent.maxTurns, 20);
  assert.equal((await call(owner, 'PATCH', '/api/agents/nova', { model: 'bad model!' })).status, 400);
  assert.equal((await call(owner, 'DELETE', '/api/agents/pm')).status, 400, 'the lead stays');
  assert.equal((await call(owner, 'DELETE', '/api/agents/nova')).status, 200);
  assert.ok(!(await state()).agents.find((a: any) => a.id === 'nova' && !a.archived));
});

test('agents work in a real repo: branch, push, merge, and conflicts go back to the agent', async () => {
  // A local "GitHub": a bare repo with one commit on main.
  const origin = path.join(work, 'origin.git');
  git(work, 'init', '--bare', '--quiet', origin);
  const seedDir = path.join(work, 'seed');
  git(work, 'clone', '--quiet', origin, seedDir);
  writeFileSync(path.join(seedDir, 'README.md'), '# App\n');
  git(seedDir, 'add', '-A');
  git(seedDir, 'commit', '--quiet', '-m', 'Initial commit');
  git(seedDir, 'push', '--quiet', 'origin', 'HEAD:main');

  await call(owner, 'POST', '/api/projects', { name: 'App', key: 'app' });
  const linked = await call(owner, 'PATCH', '/api/projects/app', { repoUrl: origin, defaultBranch: 'main' });
  assert.equal(linked.status, 200);
  const tested = await call(owner, 'POST', '/api/projects/app/test-repo');
  assert.match(tested.data.message ?? tested.data.error, /Connected/);
  assert.equal((await call(owner, 'PATCH', '/api/projects/app', { repoUrl: 'https://example.com/x.git' })).status, 400);

  // 1. Merged by the PM.
  await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: 'Add a backend health check' });
  const done = await waitFor('APP-1 to merge', async () => (await state()).cards.find((c: any) => c.id === 'APP-1' && c.col === 'done'));
  assert.equal(done.branch, 'crewline/APP-1');
  assert.match(git(work, '--git-dir', origin, 'log', '--oneline', 'main'), /Merge APP-1/);
  assert.match(git(work, '--git-dir', origin, 'show', 'main:crewline-notes/APP-1.md'), /APP-1/);
  assert.match(done.mergedSha, /^[0-9a-f]{40}$/, 'the card records its merge commit');
  // Done, so its branch is deleted; the merge commit brings it back, as the README says.
  await waitFor('the merged branch to be deleted', async () => !git(work, '--git-dir', origin, 'branch', '--list', 'crewline/APP-1'));
  git(work, '--git-dir', origin, 'branch', 'crewline/APP-1', `${done.mergedSha}^2`);

  // A reviewer gets a read-only checkout of the submitted branch, with the card's files in it.
  const rt = server.runtime as any;
  const repo = await rt.repo(await rt.store.getProject('app'));
  const review = await rt.git.reviewCheckout(repo, 'APP-1');
  assert.equal(review.branch, 'crewline/APP-1');
  assert.match(readFileSync(path.join(review.dir, 'crewline-notes', 'APP-1.md'), 'utf8'), /APP-1/, 'the submitted work is there');
  assert.equal(await rt.git.reviewCheckout(repo, 'APP-99'), null, 'nothing submitted, no checkout');
  const pmAgent = (await state()).agents.find((a: any) => a.id === 'pm');
  const runOn = (kind: string) => ({ id: 0, agentId: 'pm', cardId: 'APP-1', scope: 'card:APP-1', parent: null, kind, origin: ownerId, hops: 0 });
  assert.match((await rt.workspaceFor(pmAgent, runOn('chat'))).note, /latest `main`/, 'a done card is read on main');
  await rt.store.updateCard('APP-1', { col: 'review' });
  const ws = await rt.workspaceFor(pmAgent, runOn('review'));
  assert.equal(ws.cwd, review.dir);
  assert.equal(ws.canWrite, false);
  assert.match(ws.note, /card's branch `crewline\/APP-1`/);
  await rt.store.updateCard('APP-1', { col: 'done' });
  await rt.git.cleanupCard('app', 'APP-1');
  assert.ok(!existsSync(review.dir), 'cleaned up with the card');

  // 2. A conflicting change on main: approval fails and the card goes back to its agent.
  await call(owner, 'PATCH', '/api/settings', { requireHumanForAll: true });
  await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: 'Add a backend uptime endpoint' });
  const flagged = await waitFor('APP-2 to wait for the owner', async () => (await state()).cards.find((c: any) => c.id === 'APP-2' && c.needsHuman));
  git(seedDir, 'pull', '--quiet', 'origin', 'main');
  writeFileSync(path.join(seedDir, 'crewline-notes', 'APP-2.md'), 'Someone else wrote this first.\n');
  git(seedDir, 'add', '-A');
  git(seedDir, 'commit', '--quiet', '-m', 'Conflicting change');
  git(seedDir, 'push', '--quiet', 'origin', 'HEAD:main');
  await call(owner, 'PATCH', '/api/agents/atlas', { paused: true });
  const res = await call(owner, 'POST', `/api/cards/${flagged.id}/approve`);
  assert.equal(res.status, 409);
  const s = await state();
  assert.equal(s.cards.find((c: any) => c.id === 'APP-2').col, 'doing');
  assert.ok(s.runs.some((r: any) => r.cardId === 'APP-2' && r.kind === 'changes' && r.status === 'queued'), 'the agent is asked to rebase');
  // A branch with work that isn't in main is never deleted.
  assert.equal(await rt.git.retireBranch(repo, 'APP-2'), false);
  assert.ok(git(work, '--git-dir', origin, 'branch', '--list', 'crewline/APP-2'), 'unmerged work stays on GitHub');

  // 3. A queued run can be stopped.
  const queued = s.runs.find((r: any) => r.cardId === 'APP-2' && r.status === 'queued');
  assert.equal((await call(owner, 'POST', `/api/runs/${queued.id}/stop`)).data.run.status, 'stopped');
  await call(owner, 'PATCH', '/api/settings', { requireHumanForAll: false });
});

test('approved cards are rebased onto the latest main, merged, and verified by Dev-Ops before they are Done', async () => {
  const origin = path.join(work, 'origin.git');
  const seedDir = path.join(work, 'seed');
  assert.equal((await call(stranger, 'PUT', '/api/projects/app/verify', { verify: true })).status, 401, 'only the owner can change it');
  const on = await call(owner, 'PUT', '/api/projects/app/verify', { verify: true, steps: 'Run deploy/staging.sh up, then the e2e checks.' });
  assert.equal(on.status, 200);
  assert.deepEqual([on.data.project.verify, on.data.project.verifySteps], [true, 'Run deploy/staging.sh up, then the e2e checks.']);

  // 1. The branch falls behind main before the owner approves it: it is rebased, merged, then verified.
  await call(owner, 'PATCH', '/api/settings', { requireHumanForAll: true });
  await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: 'Add a backend ready endpoint' });
  const waiting = await waitFor('APP-3 to wait for the owner', async () => (await state()).cards.find((c: any) => c.id === 'APP-3' && c.needsHuman));
  git(seedDir, 'pull', '--quiet', 'origin', 'main');
  writeFileSync(path.join(seedDir, 'CHANGELOG.md'), 'Unrelated change on main.\n');
  git(seedDir, 'add', '-A');
  git(seedDir, 'commit', '--quiet', '-m', 'Unrelated change');
  git(seedDir, 'push', '--quiet', 'origin', 'HEAD:main');
  const builder = waiting.who;
  const approved = await call(owner, 'POST', `/api/cards/${waiting.id}/approve`);
  assert.equal(approved.status, 200);
  assert.equal(approved.data.card.col, 'verify');
  assert.equal(approved.data.card.who, 'devops', 'Dev-Ops has it while it is checked');
  assert.equal(approved.data.card.builtBy, builder);
  const unrelated = git(work, '--git-dir', origin, 'rev-parse', 'main~1');
  assert.ok(git(work, '--git-dir', origin, 'merge-base', '--is-ancestor', unrelated, 'crewline/APP-3') === '', 'the branch was rebased onto the new main');
  const done = await waitFor('APP-3 to pass verification', async () => (await state()).cards.find((c: any) => c.id === 'APP-3' && c.col === 'done'));
  assert.equal(done.who, builder, 'the builder is back on the card');
  assert.equal(done.approvedBy, ownerId);
  // The card records its merge commit, and once it's Done its branch is deleted, on "GitHub" too.
  assert.match(done.mergedSha, /^[0-9a-f]{40}$/);
  assert.match(git(work, '--git-dir', origin, 'log', '-1', '--format=%P|%s', done.mergedSha), /^\w+ \w+\|Merge APP-3: /, 'a merge commit for the card');
  assert.equal(git(work, '--git-dir', origin, 'merge-base', '--is-ancestor', done.mergedSha, 'main'), '', 'and it is in main');
  await waitFor('the merged branch to be deleted', async () => !git(work, '--git-dir', origin, 'branch', '--list', 'crewline/APP-3'));
  const changes = await call(owner, 'GET', '/api/cards/APP-3/diff');
  assert.match(changes.data.diff, new RegExp(`^Merged into main as ${done.mergedSha.slice(0, 7)}`), 'its changes still show without the branch');
  assert.match(changes.data.diff, /APP-3/);
  const s = await state();
  const thread = s.messages.filter((m: any) => m.scope === 'card:APP-3').map((m: any) => m.text).join('\n');
  assert.match(thread, /after rebasing it onto the latest main/);
  assert.match(thread, /in Verify now: Dev-Ops will check it/);
  assert.match(thread, /Dev-Ops verified this/);
  const verify = s.runs.find((r: any) => r.cardId === 'APP-3' && r.kind === 'verify');
  assert.equal(verify.agentId, 'devops');
  assert.match(verify.task, /deploy\/staging\.sh up/, 'the project\'s steps go to Dev-Ops');

  // 2. A person sends a card back from Verify: it returns to its builder, who is asked to fix it.
  await call(owner, 'PATCH', '/api/agents/devops', { paused: true });
  await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: 'Add a backend version endpoint' });
  const next = await waitFor('APP-4 to wait for the owner', async () => (await state()).cards.find((c: any) => c.id === 'APP-4' && c.needsHuman));
  assert.equal((await call(owner, 'POST', `/api/cards/${next.id}/approve`)).data.card.col, 'verify');
  assert.equal((await call(owner, 'PATCH', `/api/cards/${next.id}`, { col: 'verify' })).status, 200, 'staying in Verify is fine');
  assert.equal((await call(stranger, 'POST', `/api/cards/${next.id}/changes`)).status, 401, 'only approvers send work back');
  const back = await call(owner, 'POST', `/api/cards/${next.id}/changes`);
  assert.equal(back.status, 200);
  assert.deepEqual([back.data.card.col, back.data.card.who, back.data.card.builtBy], ['doing', next.who, null]);
  const after2 = await state();
  assert.ok(after2.runs.some((r: any) => r.cardId === 'APP-4' && r.kind === 'changes' && r.agentId === next.who), 'the builder is asked to fix it');
  assert.ok(after2.runs.some((r: any) => r.cardId === 'APP-4' && r.kind === 'verify' && r.status === 'stopped'), 'the waiting verify run is called off');

  // Cards can't be dragged into Verify by hand.
  const card = await call(owner, 'POST', '/api/cards', { project: 'app', title: 'Hand-made card' });
  assert.equal((await call(owner, 'PATCH', `/api/cards/${card.data.card.id}`, { col: 'verify' })).status, 400);

  // 3. Cards approved while a verify pass is still waiting join it: one staging pass checks them all.
  const approveNew = async (text: string, title: RegExp) => {
    const before = new Set((await state()).cards.map((c: any) => c.id));
    await call(owner, 'POST', '/api/messages', { scope: 'p:app', text });
    const c = await waitFor(`${text} to wait for the owner`, async () => (await state()).cards.find((x: any) => !before.has(x.id) && title.test(x.title) && x.needsHuman));
    assert.equal((await call(owner, 'POST', `/api/cards/${c.id}/approve`)).data.card.col, 'verify');
    return c.id as string;
  };
  const first = await approveNew('Add a backend uptime endpoint', /uptime/i);
  const second = await approveNew('Add a backend build endpoint', /build/i);
  let s3 = await state();
  const pass = s3.runs.filter((r: any) => r.kind === 'verify' && r.status === 'queued');
  assert.equal(pass.length, 1, 'one pass, not one per card');
  assert.equal(pass[0].cardId, first);
  assert.match(pass[0].task, new RegExp(`^## Verify ${first} [^]*^## Verify ${second} `, 'm'));
  assert.ok(s3.messages.some((m: any) => m.scope === 'card:' + second && m.text.includes(`together with ${first}, in one pass`)));
  // A person sends the first card back: the pass stays, because it still has the second card to check.
  assert.equal((await call(owner, 'POST', `/api/cards/${first}/changes`)).status, 200);
  s3 = await state();
  assert.equal(s3.runs.find((r: any) => r.id === pass[0].id).status, 'queued');
  await call(owner, 'PATCH', '/api/agents/devops', { paused: false });
  await waitFor('the second card to pass in the shared pass', async () => (await state()).cards.find((c: any) => c.id === second && c.col === 'done'));
  await call(owner, 'PATCH', '/api/agents/devops', { paused: true });
  for (const r of (await state()).runs.filter((x: any) => x.status === 'queued' && x.cardId === first)) await call(owner, 'POST', `/api/runs/${r.id}/stop`);

  // 4. A pass that runs out of its time box: Dev-Ops reports, improves the steps, and gets one more try.
  server.runtime.verifyTimeBoxMinutes = 0.005;
  const slow = await approveNew('Add a health endpoint that hangs on staging', /hangs on staging/i);
  await call(owner, 'PATCH', '/api/agents/devops', { paused: false });
  await waitFor('the slow card to pass on the second try', async () => (await state()).cards.find((c: any) => c.id === slow && c.col === 'done'));
  const s4 = await state();
  const passes = s4.runs.filter((r: any) => r.kind === 'verify' && r.cardId === slow);
  assert.deepEqual(passes.map((r: any) => r.status).sort(), ['done', 'stopped'], 'stopped at the time box, then passed on the retry');
  assert.ok(passes.some((r: any) => r.status === 'done' && r.task.startsWith('Second try')));
  const report = s4.runs.find((r: any) => r.kind === 'timeout' && r.cardId === slow);
  assert.equal(report?.status, 'done', 'Dev-Ops reported in between');
  assert.ok(report.task.includes(`@{${ownerId}}`), 'the report is for the owner');
  assert.ok(s4.messages.some((m: any) => m.scope === 'card:' + slow && /ran out of its 0\.005-minute time box and was stopped\. It will report what it found, then try once more/.test(m.text)));
  assert.ok(s4.messages.some((m: any) => m.scope === 'p:app' && /Dev-Ops changed how App verifies merged cards[^]*Before:[^]*deploy\/staging\.sh up[^]*Now:[^]*smoke tests/.test(m.text)), 'the step change is shown, old and new');
  assert.match(s4.projects.find((p: any) => p.id === 'app').verifySteps, /^Run the smoke tests/);
  server.runtime.verifyTimeBoxMinutes = 20;
  await call(owner, 'PATCH', '/api/agents/devops', { paused: true });

  for (const r of after2.runs.filter((x: any) => x.status === 'queued' && (x.cardId === 'APP-4'))) await call(owner, 'POST', `/api/runs/${r.id}/stop`);
  await call(owner, 'PATCH', '/api/agents/devops', { paused: false });
  await call(owner, 'PATCH', '/api/settings', { requireHumanForAll: false });
  await call(owner, 'PUT', '/api/projects/app/verify', { verify: false });
});

test('only the commit that was submitted and reviewed can merge: a branch moved after review is refused', async () => {
  const origin = path.join(work, 'origin.git');
  const other = path.join(work, 'moved');
  await call(owner, 'PATCH', '/api/settings', { requireHumanForAll: true });
  await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: 'Add a backend about endpoint' });
  const card = await waitFor('the card to wait for the owner', async () => (await state()).cards.find((c: any) => /about endpoint/i.test(c.title) && c.needsHuman));
  const branch = `crewline/${card.id}`;
  const reviewed = git(work, '--git-dir', origin, 'rev-parse', branch);
  // Someone else who can push to GitHub (a remote agent, say) moves the branch after the review.
  git(work, 'clone', '--quiet', '--branch', branch, origin, other);
  writeFileSync(path.join(other, 'unreviewed.txt'), 'never reviewed\n');
  git(other, 'add', '-A');
  git(other, 'commit', '--quiet', '-m', 'Unreviewed change');
  git(other, 'push', '--quiet', 'origin', `HEAD:${branch}`);
  const mainBefore = git(work, '--git-dir', origin, 'rev-parse', 'main');
  const res = await call(owner, 'POST', `/api/cards/${card.id}/approve`);
  assert.equal(res.status, 412);
  assert.match(res.data.error, new RegExp(`changed after it was submitted \\(it was ${reviewed.slice(0, 7)}`));
  assert.equal(git(work, '--git-dir', origin, 'rev-parse', 'main'), mainBefore, 'nothing was merged');
  const after = (await state()).cards.find((c: any) => c.id === card.id);
  assert.notEqual(after.col, 'done');
  assert.ok((await state()).messages.some((m: any) => m.scope === 'card:' + card.id && /^Not merged: .*changed after it was submitted/.test(m.text)));
  await call(owner, 'PATCH', '/api/settings', { requireHumanForAll: false });
});

test('GitHub tokens are saved encrypted, by the owner only, and never sent back', async () => {
  const token = 'github_pat_' + 'Ab1'.repeat(14);
  assert.equal((await call(stranger, 'PUT', '/api/settings/github-token', { token })).status, 401);
  assert.equal((await call(owner, 'PUT', '/api/settings/github-token', { token: 'not-a-token' })).status, 400);
  const saved = await call(owner, 'PUT', '/api/settings/github-token', { token });
  assert.equal(saved.status, 200);
  assert.deepEqual([saved.data.github.workspace.set, saved.data.github.workspace.hint], [true, '1Ab1']);

  const projectToken = 'github_pat_' + 'Zz9'.repeat(14);
  const own = await call(owner, 'PUT', '/api/projects/app/github-token', { token: projectToken });
  assert.equal(own.data.github.projects.app.set, true);

  const s = await state();
  assert.equal(s.githubReady, true);
  const rows = await server.db.query<{ value: string }>('select value from secrets');
  for (const t of [token, projectToken]) {
    assert.ok(!JSON.stringify(s).includes(t), 'the browser never gets a token back');
    assert.ok(rows.every((r) => !r.value.includes(t)), 'tokens are encrypted in the database');
  }
  assert.equal(await server.runtime.secrets.githubTokenFor('app'), projectToken, 'a project token wins');
  assert.equal(await server.runtime.secrets.githubTokenFor('doc'), token, 'other projects use the workspace token');

  const removed = await call(owner, 'PUT', '/api/projects/app/github-token', { token: '' });
  assert.equal(removed.data.github.projects.app.set, false);
  assert.equal(await server.runtime.secrets.githubTokenFor('app'), token);
});

test('agents act with the authority of the person who asked, not their own', async () => {
  const gone = 'u_no_such_account'; // someone without an account, so without the owner's authority
  const s = await state();
  const pm = s.agents.find((a: any) => a.id === 'pm');
  const tools = toolsFor(pm);
  const as = (origin: string | null) => ({ runtime: server.runtime, agent: pm, posted: { value: false }, run: { id: 0, agentId: 'pm', cardId: null, scope: 'c:general', parent: null, kind: 'chat', origin, hops: 0 } as any });
  const use = (origin: string | null, name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.handler(as(origin), args);

  await assert.rejects(use(gone, 'create_agent', { name: 'Sneak', role: 'Extra agent', instructions: 'An agent nobody with authority asked for.' }), /isn't allowed/);
  await assert.rejects(use(gone, 'remove_agent', { agent_id: 'quill', reason: 'Someone without an account asked.' }), /isn't allowed/);
  await assert.rejects(use(gone, 'invite_remote_agent', { name: 'Rem', role: 'Remote', project_key: 'DOC', briefing: 'x'.repeat(60) }), /isn't allowed/);
  assert.match(await use(ownerId, 'create_agent', { name: 'Okay', role: 'Extra agent', instructions: 'An agent the owner asked for.' }), /Added Okay/);
  await use(ownerId, 'remove_agent', { agent_id: 'okay', reason: 'Test is done.' });

  assert.equal((await call(owner, 'PATCH', '/api/agents/atlas', { model: '--dangerous' })).status, 400, 'model names must start with a letter or digit');
});

test('agents talk to each other in the open: the project discussion by default, or a shared channel', async () => {
  assert.equal((await call(stranger, 'POST', '/api/channels', { name: 'design', agents: ['atlas'] })).status, 401, 'adding agents to a channel needs the right role');
  const made = await call(owner, 'POST', '/api/channels', { name: 'backend', desc: 'Server talk', agents: ['atlas', 'pixel', 'nobody'] });
  assert.deepEqual(made.data.channel.agents, ['atlas', 'pixel']);
  assert.ok((await state()).channels.find((c: any) => c.id === 'general').agents.includes('scout'), 'the starting team is in #general');

  const s = await state();
  const atlas = s.agents.find((a: any) => a.id === 'atlas');
  const ask = toolsFor(atlas).find((t) => t.name === 'ask_agent')!;
  const run = (over: Record<string, unknown>) => ({ runtime: server.runtime, agent: atlas, posted: { value: false }, run: { id: 0, agentId: 'atlas', cardId: 'DOC-1', scope: 'card:DOC-1', parent: null, kind: 'work', origin: ownerId, hops: 0, ...over } as any });

  // Default: the project's discussion.
  assert.match(await ask.handler(run({}), { agent_id: 'scout', message: 'Can you check the guide for broken links?' }), /project's discussion/);
  let now = await state();
  const root = now.messages.filter((m: any) => m.scope === 'p:doc' && m.author === 'atlas' && !m.parent).pop();
  assert.match(root.text, /^@Scout \(About DOC-1\) Can you check/);
  await waitFor('Scout to answer in that thread', async () => (await state()).messages.some((m: any) => m.parent === root.id && m.author === 'scout'));
  now = await state();
  const scoutRun = now.runs.find((r: any) => r.agentId === 'scout' && r.parent === root.id);
  assert.deepEqual([scoutRun.kind, scoutRun.hops, scoutRun.origin, scoutRun.requestedBy], ['agent', 1, ownerId, 'atlas']);

  // A channel both are in.
  assert.match(await ask.handler(run({}), { agent_id: 'pixel', message: 'What port does the dev server use?', channel: '#backend' }), /#backend/);
  await waitFor('Pixel to answer in #backend', async () => (await state()).messages.some((m: any) => m.scope === 'c:backend' && m.author === 'pixel'));
  await assert.rejects(ask.handler(run({}), { agent_id: 'scout', message: 'Are you in this channel?', channel: 'backend' }), /Scout isn't in #backend/);
  await assert.rejects(ask.handler(run({ hops: 4 }), { agent_id: 'scout', message: 'One more question for you.' }), /back and forth enough/);

  // Mentioning an agent that isn't in the channel gets a note, and no run starts.
  const before = (await state()).runs.length;
  const posted = await call(owner, 'POST', '/api/messages', { scope: 'c:backend', text: '@Scout are you here?' });
  await waitFor('the note', async () => (await state()).messages.some((m: any) => m.parent === posted.data.message.id && m.author === 'system' && /isn't in #backend/.test(m.text)));
  assert.equal((await state()).runs.length, before);

  assert.equal((await call(stranger, 'PUT', '/api/channels/backend/agents', { agents: [] })).status, 401);
  const changed = await call(owner, 'PUT', '/api/channels/backend/agents', { agents: ['scout'] });
  assert.deepEqual(changed.data.channel.agents, ['scout']);
});

test('the owner\'s actions are recorded', async () => {
  const log = (await call(owner, 'GET', '/api/audit')).data.audit.map((e: any) => e.action);
  for (const action of ['workspace.created', 'settings.changed', 'agent.created', 'agent.removed', 'card.approved', 'channel.agents', 'github-token.saved']) {
    assert.ok(log.includes(action), action);
  }
});

test('the owner is notified when mentioned and when work waits for approval', async () => {
  assert.ok((await state()).notifications.some((n: any) => n.kind === 'review'), 'flagged cards notify the owner');
  const posted = await server.runtime.store.postMessage('c:general', null, 'atlas', `@{${ownerId}} can you look at this?`);
  const note = (await state()).notifications.find((n: any) => n.kind === 'mention' && n.root === posted.id);
  assert.ok(note && !note.read, 'an agent mentioning the owner notifies them');
  assert.equal(note.author, 'atlas');
  const own = await call(owner, 'POST', '/api/messages', { scope: 'c:general', text: `@{${ownerId}} a note to myself` });
  assert.ok(!(await state()).notifications.some((n: any) => n.root === own.data.message.id), 'mentioning yourself notifies nobody');
  await call(owner, 'POST', '/api/notifications/read', { ids: [note.id] });
  assert.equal((await state()).notifications.find((n: any) => n.id === note.id).read, true);
  await call(owner, 'POST', '/api/notifications/read', {});
  assert.ok((await state()).notifications.every((n: any) => n.read));
});

test('an agent whose name has punctuation can still be mentioned', async () => {
  const made = await call(owner, 'POST', '/api/agents', { name: "Kay's Bot", role: 'Helper agent', model: 'claude-haiku-5-5', instructions: 'You help out.', canCode: false });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const posted = await call(owner, 'POST', '/api/messages', { scope: 'c:general', text: '@KaysBot hello there' });
  await waitFor('the agent to answer', async () => (await state()).messages.some((m: any) => m.parent === posted.data.message.id && m.author === made.data.agent.id));
  await call(owner, 'DELETE', `/api/agents/${made.data.agent.id}`);
});

test('finished cards can be archived off the board, by hand or after some days', async () => {
  assert.equal((await call(owner, 'POST', '/api/projects', { name: 'Tidy', key: 'tdy' })).status, 200);
  const make = async (title: string, col: string) => {
    const card = (await call(owner, 'POST', '/api/cards', { project: 'tdy', title })).data.card;
    if (col !== 'backlog') await call(owner, 'PATCH', `/api/cards/${card.id}`, { col });
    return card.id as string;
  };
  const cardOf = async (id: string) => (await state()).cards.find((c: any) => c.id === id);
  const a = await make('One', 'done'), b = await make('Two', 'done'), open = await make('Three', 'doing');

  assert.equal((await call(owner, 'PATCH', `/api/cards/${open}`, { archived: true })).status, 400, 'only finished cards can be archived');
  assert.equal((await call(owner, 'PATCH', `/api/cards/${a}`, { archived: true })).status, 200);
  assert.ok((await cardOf(a)).archived);
  assert.equal((await cardOf(b)).archived, null);
  const pm = (await state()).agents.find((x: any) => x.id === 'pm');
  const board = await server.runtime.describeBoard((await state()).projects.find((p: any) => p.id === 'tdy'));
  assert.ok(!board.includes(a) && board.includes(b) && /1 finished card is in the archive/.test(board), 'agents see the board without archived cards');
  assert.ok(pm);

  assert.equal((await call(owner, 'PATCH', `/api/cards/${a}`, { archived: false })).status, 200);
  assert.equal((await cardOf(a)).archived, null, 'a card can be restored');
  const all = await call(owner, 'POST', '/api/projects/tdy/archive-done');
  assert.equal(all.data.archived, 2);
  assert.equal((await cardOf(open)).archived, null);
  await call(owner, 'PATCH', `/api/cards/${a}`, { col: 'doing' });
  assert.equal((await cardOf(a)).archived, null, 'reopening a card takes it out of the archive');

  await call(owner, 'PATCH', `/api/cards/${a}`, { col: 'done' });
  assert.equal(await server.runtime.archiveOld(), 0, 'recently finished cards stay on the board');
  await server.db.query("update cards set updated_at = now() - interval '8 days' where id = $1", [a]);
  assert.equal((await call(owner, 'PATCH', '/api/settings', { archiveDoneAfterDays: 0 })).status, 200);
  assert.equal(await server.runtime.archiveOld(), 0, '0 days turns automatic archiving off');
  assert.equal((await call(owner, 'PATCH', '/api/settings', { archiveDoneAfterDays: 7 })).status, 200);
  assert.equal(await server.runtime.archiveOld(), 1);
  assert.ok((await cardOf(a)).archived);
  assert.equal((await call(owner, 'PATCH', '/api/settings', { archiveDoneAfterDays: -1 })).status, 400);
});

test('replies in a thread reach the agent in it without another mention', async () => {
  const runsFor = async (agent: string, scope: string) => (await state()).runs.filter((r: any) => r.agentId === agent && r.scope === scope && r.kind === 'chat').length;
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: false });
  assert.equal((await call(owner, 'POST', '/api/projects', { name: 'Threads', key: 'thr' })).status, 200);

  // An agent was asked for in the thread but hasn't spoken yet.
  const root = (await call(owner, 'POST', '/api/messages', { scope: 'c:general', text: '@Scout are the tests green?' })).data.message;
  await waitFor('Scout to be asked', async () => (await runsFor('scout', 'c:general')) >= 1);
  const before = await runsFor('scout', 'c:general');
  await call(owner, 'POST', '/api/messages', { scope: 'c:general', parent: root.id, text: 'and the linter too' });
  await waitFor('the reply to reach Scout', async () => (await runsFor('scout', 'c:general')) + (await state()).runs.filter((r: any) => r.agentId === 'scout' && r.task?.includes('linter')).length > before);

  // A reply addressed to a person is left alone.
  const ownerId = (await state()).me.id;
  const settled = await runsFor('scout', 'c:general');
  await call(owner, 'POST', '/api/messages', { scope: 'c:general', parent: root.id, text: `@{${ownerId}} note to self` });
  await quiet();
  assert.equal(await runsFor('scout', 'c:general'), settled);

  // A card nobody is assigned to: the lead answers; once another agent has spoken there, it does.
  const card = (await call(owner, 'POST', '/api/cards', { project: 'thr', title: 'Loose card' })).data.card;
  await call(owner, 'POST', '/api/messages', { scope: 'card:' + card.id, text: 'what is the plan for this?' });
  await waitFor('the lead to pick up the card thread', async () => (await runsFor('pm', 'card:' + card.id)) >= 1);
  await call(owner, 'POST', '/api/messages', { scope: 'card:' + card.id, text: '@Scout can you look?' });
  await waitFor('Scout to answer in the card', async () => (await state()).messages.some((m: any) => m.scope === 'card:' + card.id && m.author === 'scout'));
  await waitFor('everything to finish', async () => (await state()).runs.every((r: any) => !['queued', 'running'].includes(r.status)));
  const scoutRuns = await runsFor('scout', 'card:' + card.id);
  await call(owner, 'POST', '/api/messages', { scope: 'card:' + card.id, text: 'thanks, anything else?' });
  await waitFor('the follow-up to reach Scout', async () => (await runsFor('scout', 'card:' + card.id)) > scoutRuns);
});

test('the PM checks in when a project has a backlog and nothing in progress', async () => {
  const checkIns = async (p: string) => (await state()).runs.filter((r: any) => r.kind === 'checkin' && r.scope === 'p:' + p);
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: false });
  assert.equal((await call(owner, 'POST', '/api/projects', { name: 'Idle', key: 'idl' })).status, 200);
  await call(owner, 'POST', '/api/cards', { project: 'idl', title: 'First' });
  const second = (await call(owner, 'POST', '/api/cards', { project: 'idl', title: 'Second' })).data.card;
  await server.runtime.checkIns();
  assert.equal((await checkIns('idl')).length, 0, 'nothing happens while the setting is off');

  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: true });
  await server.runtime.checkIns();
  const [run] = await checkIns('idl');
  assert.ok(run, 'the PM is asked to look at the backlog');
  assert.equal(run.agentId, 'pm');
  const note = (await state()).messages.find((m: any) => m.id === run.parent);
  assert.match(note.text, /2 cards are waiting in the backlog/);
  await waitFor('the PM to answer in that thread', async () => (await state()).messages.some((m: any) => m.parent === run.parent && m.author === 'pm'));

  await server.runtime.checkIns();
  await call(owner, 'POST', '/api/cards', { project: 'idl', title: 'Third' });
  await server.runtime.checkIns();
  assert.equal((await checkIns('idl')).length, 1, 'no repeat for the same backlog, and not again within a few minutes');

  await server.db.query('update projects set checkin_at = now() - interval \'1 hour\' where id = \'idl\'');
  await server.runtime.checkIns();
  assert.equal((await checkIns('idl')).length, 2, 'a changed backlog gets a new check-in once the pause has passed');
  await waitFor('that check-in to finish', async () => (await checkIns('idl')).every((r: any) => r.status === 'done'));

  await server.db.query('update projects set checkin_at = now() - interval \'1 hour\' where id = \'idl\'');
  await call(owner, 'PATCH', `/api/cards/${second.id}`, { col: 'doing' });
  await server.runtime.checkIns();
  assert.equal((await checkIns('idl')).length, 2, 'nothing while a card is in progress');
  await call(owner, 'PATCH', `/api/cards/${second.id}`, { col: 'backlog' });
  await server.runtime.checkIns();
  assert.equal((await checkIns('idl')).length, 3, 'and again once in-progress is empty');
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: false });
});

test('a card left In progress with nobody on it goes to the PM, and check-ins cover it and report to the owner', async () => {
  const runs = async (kind: string, cardId?: string) => (await state()).runs.filter((r: any) => r.kind === kind && (!cardId || r.cardId === cardId));
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: false });
  assert.equal((await call(owner, 'POST', '/api/projects', { name: 'Stuck', key: 'stk' })).status, 200);
  const card = (await call(owner, 'POST', '/api/cards', { project: 'stk', title: 'Look into the flaky login check' })).data.card;
  await server.runtime.store.updateCard(card.id, { col: 'doing', who: 'scout' });

  // Scout answers in the card thread but never submits: the PM is woken to move it on.
  await server.runtime.enqueue({ agentId: 'scout', cardId: card.id, target: { scope: 'card:' + card.id, parent: null }, kind: 'chat', task: 'What did you find?', requestedBy: ownerId, origin: ownerId });
  const [stalled] = await waitFor('the PM to be told', async () => { const r = await runs('stalled', card.id); return r.length ? r : null; });
  assert.equal(stalled.agentId, 'pm');
  assert.match(stalled.task, /without submitting it for review/);
  assert.ok(stalled.task.includes(`@{${ownerId}}`), 'the PM knows who to ask');
  assert.ok((await state()).messages.some((m: any) => m.scope === 'card:' + card.id && /stopped without submitting this for review/.test(m.text)));
  await waitFor('the PM to finish', async () => (await runs('stalled', card.id)).every((r: any) => r.status === 'done'));
  assert.equal((await runs('stalled', card.id)).length, 1, "the PM's own run doesn't wake it again");

  // With nothing running, the check-in picks up the stuck card even with an empty backlog, and reports to the owner.
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: true });
  await server.runtime.checkIns();
  const checkIn = (await runs('checkin')).find((r: any) => r.scope === 'p:stk');
  assert.ok(checkIn, 'a stuck card counts, even with nothing in the backlog');
  assert.match(checkIn.task, new RegExp(`nobody is working on them[^]*${card.id}`));
  assert.ok(checkIn.task.includes(`update for @{${ownerId}}`));
  const note = (await state()).messages.find((m: any) => m.id === checkIn.parent);
  assert.match(note.text, /1 card is In progress with nobody working on it/);
  await waitFor('that check-in to finish', async () => (await runs('checkin')).every((r: any) => r.status === 'done'));
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: false });
});

test('the same backlog gets another check-in once work has finished since the last one', async () => {
  const checkIns = async () => (await state()).runs.filter((r: any) => r.kind === 'checkin' && r.scope === 'p:mov');
  assert.equal((await call(owner, 'POST', '/api/projects', { name: 'Moving', key: 'mov' })).status, 200);
  await call(owner, 'POST', '/api/cards', { project: 'mov', title: 'Next up' });
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: true });
  await server.runtime.checkIns();
  assert.equal((await checkIns()).length, 1);
  await waitFor('that check-in to finish', async () => (await checkIns()).every((r: any) => r.status === 'done'));

  await server.db.query(`update projects set checkin_at = now() - interval '1 hour' where id = 'mov'`);
  await server.runtime.checkIns();
  assert.equal((await checkIns()).length, 1, 'nothing changed and no work finished: no repeat');

  // Another agent's work in the project ends (a card merged, say) and nothing starts after it.
  await server.runtime.enqueue({ agentId: 'scout', cardId: null, target: { scope: 'p:mov', parent: null }, kind: 'chat', task: 'Quick look', requestedBy: ownerId, origin: ownerId });
  await waitFor("Scout's run to finish", async () => (await state()).runs.filter((r: any) => r.scope === 'p:mov' && r.agentId === 'scout').every((r: any) => r.status === 'done'));
  await server.runtime.checkIns();
  assert.equal((await checkIns()).length, 2, 'the same backlog is looked at again after work finished');
  await waitFor('that check-in to finish', async () => (await checkIns()).every((r: any) => r.status === 'done'));
  await call(owner, 'PATCH', '/api/settings', { backlogCheckIns: false });
});

test('regular check-ins: the PM reviews projects with open cards as often as the setting says', async () => {
  const checkIns = async () => (await state()).runs.filter((r: any) => r.kind === 'checkin' && r.scope === 'p:reg');
  assert.equal((await call(owner, 'PATCH', '/api/settings', { checkInEveryMinutes: 45 })).status, 400, 'only the listed choices');
  assert.equal((await call(owner, 'POST', '/api/projects', { name: 'Regular', key: 'reg' })).status, 200);
  await server.db.query(`update projects set report_at = now() where id <> 'reg'`);
  await server.runtime.regularCheckIns();
  assert.equal((await checkIns()).length, 0, 'off by default');

  assert.equal((await call(owner, 'PATCH', '/api/settings', { checkInEveryMinutes: 60 })).status, 200);
  await server.runtime.regularCheckIns();
  assert.equal((await checkIns()).length, 0, 'a project with nothing open is skipped');

  const card = (await call(owner, 'POST', '/api/cards', { project: 'reg', title: 'Status band' })).data.card;
  await server.runtime.regularCheckIns();
  const [run] = await checkIns();
  assert.ok(run, 'the PM checks in');
  assert.equal(run.agentId, 'pm');
  assert.match(run.task, /Scheduled check-in for Regular/);
  assert.ok(run.task.includes(card.id));
  assert.ok(run.task.includes(`status for @{${ownerId}}`));
  assert.match((await state()).messages.find((m: any) => m.id === run.parent).text, /Scheduled check-in/);

  await server.runtime.regularCheckIns();
  assert.equal((await checkIns()).length, 1, 'not again before the interval');
  await waitFor('that check-in to finish', async () => (await checkIns()).every((r: any) => r.status === 'done'));
  await server.db.query(`update projects set report_at = now() - interval '2 hours' where id = 'reg'`);
  await server.runtime.regularCheckIns();
  assert.equal((await checkIns()).length, 2, 'again once the interval has passed');
  await waitFor('that check-in to finish', async () => (await checkIns()).every((r: any) => r.status === 'done'));
  await call(owner, 'PATCH', '/api/settings', { checkInEveryMinutes: 0 });
});

test('a coding agent can submit a review or investigation without commits', async () => {
  const s = await state();
  const coder = s.agents.find((a: any) => a.canCode && !a.isLead && !a.isOps && !a.isRemote);
  const card = (await call(owner, 'POST', '/api/cards', { project: 'app', title: 'Review the error messages' })).data.card;
  await server.runtime.store.updateCard(card.id, { col: 'doing', who: coder.id });
  const project = (await server.runtime.store.getProject('app'))!;
  await server.runtime.git.prepareCard(await server.runtime.repo(project), card.id, coder);
  const tool = toolsFor(coder).find((t) => t.name === 'submit_for_review')!;
  const ctx = { runtime: server.runtime, agent: coder, posted: { value: false }, run: { id: 0, agentId: coder.id, cardId: card.id, scope: 'card:' + card.id, parent: null, kind: 'work', origin: ownerId, hops: 0 } as any };
  await tool.handler(ctx, { card_id: card.id, summary: 'The full list of messages to change is in the thread.' });
  const after = (await state()).cards.find((c: any) => c.id === card.id);
  assert.deepEqual([after.col, after.branch], ['review', null]);
  assert.ok((await state()).messages.some((m: any) => m.scope === 'card:' + card.id && /No code changes: the result is in this thread/.test(m.text)));

  // Another run on the card (a chat, an SSH decision) doesn't give it a branch to merge.
  await (server.runtime as any).workspaceFor(coder, { ...ctx.run, kind: 'chat' });
  assert.equal((await server.runtime.store.getCard(card.id))!.branch, null);

  // A card that names a branch nobody pushed (from before this was fixed) is approved without merging, not sent back.
  await server.runtime.store.updateCard(card.id, { branch: 'crewline/' + card.id });
  const approved = await call(owner, 'POST', `/api/cards/${card.id}/approve`);
  assert.equal(approved.status, 200);
  assert.deepEqual([approved.data.card.col, approved.data.card.branch], ['done', null]);
  assert.ok((await state()).messages.some((m: any) => m.scope === 'card:' + card.id && /no `crewline\/[A-Z]+-\d+` branch to merge/.test(m.text)));
});

test('named checks: agents propose, an owner approves, any agent runs them on a branch in a throwaway copy', async () => {
  const rt = server.runtime as any;
  const s = await state();
  const coder = s.agents.find((a: any) => a.canCode && !a.isLead && !a.isOps && !a.isRemote);
  const pm = s.agents.find((a: any) => a.isLead);
  const ctx = (agent: any, over: Record<string, unknown> = {}) => ({ runtime: server.runtime, agent, posted: { value: false }, run: { id: 991, agentId: agent.id, cardId: null, scope: 'p:app', parent: null, kind: 'chat', task: 'Run the tests.', origin: ownerId, hops: 0, ...over } as any });
  const tool = (agent: any, name: string) => toolsFor(agent).find((t) => t.name === name)!;

  // An agent proposes; only the owner decides, and once approved it's in the state.
  assert.match(await tool(coder, 'propose_check').handler(ctx(coder), { name: 'readme', command: 'node -e "require(\'fs\').accessSync(\'README.md\'); console.log(\'readme ok\')"', description: 'The README exists', timeout_minutes: 2, reason: 'A quick check that the checkout works.' }), /Proposed readme/);
  await assert.rejects(tool(coder, 'run_check').handler(ctx(coder), { name: 'readme' }), /no checks yet|no check called/, 'not runnable until approved');
  const proposed = (await state()).checks.find((c: any) => c.projectId === 'app' && c.name === 'readme');
  assert.equal(proposed.status, 'proposed');
  assert.ok((await state()).notifications.some((n: any) => n.kind === 'approval' && /proposes a check for App: readme/.test(n.text)), 'owners are asked');
  assert.equal((await call(stranger, 'POST', `/api/checks/${proposed.id}/approve`)).status, 401);
  assert.equal((await call(owner, 'POST', `/api/checks/${proposed.id}/approve`)).data.check.status, 'active');

  // Running it: passes, posts in the thread, and leaves no copy behind.
  const scratch = path.join(work, 'workspaces', 'app', 'scratch');
  const passed = await tool(coder, 'run_check').handler(ctx(coder), { name: 'readme' });
  assert.match(passed, /Check readme on main: passed/);
  assert.match(passed, /readme ok/);
  assert.ok((await state()).messages.some((m: any) => m.scope === 'p:app' && m.author === 'system' && /ran the check `readme` on `main`: \*\*passed\*\*/.test(m.text)));
  assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], [], 'the throwaway copy is deleted');

  // An owner adds one directly; a failure is reported with its exit code. Unknown checks and branches are refused.
  assert.equal((await call(owner, 'POST', '/api/projects/app/checks', { name: 'Bad Name!', command: 'x' })).status, 400);
  assert.equal((await call(owner, 'POST', '/api/projects/app/checks', { name: 'fails', command: 'node -e "process.exit(3)"', timeoutMinutes: 99 })).data.check.timeoutMinutes, 20, 'at most 20 minutes');
  assert.match(await tool(pm, 'run_check').handler(ctx(pm), { name: 'fails' }), /failed \(exit code 3\)/, 'the PM can run checks too');
  // A pass counts for everyone on the same commit; a failure is always run again.
  const ran = async (name: string) => (await state()).messages.filter((m: any) => m.author === 'system' && m.text.includes(`ran the check \`${name}\``)).length;
  const [readme, fails] = [await ran('readme'), await ran('fails')];
  assert.match(await tool(pm, 'run_check').handler(ctx(pm), { name: 'readme' }), /passed\. .* ran it 1 min ago on this exact commit/);
  assert.equal(await ran('readme'), readme, 'not run twice');
  assert.match(await tool(pm, 'run_check').handler(ctx(pm), { name: 'readme', again: true }), /passed in \d+s/);
  assert.equal(await ran('readme'), readme + 1, 'unless asked to');
  await tool(coder, 'run_check').handler(ctx(coder), { name: 'fails' });
  assert.equal(await ran('fails'), fails + 1);
  await assert.rejects(tool(coder, 'run_check').handler(ctx(coder), { name: 'nope' }), /no check called "nope"[^]*fails, readme/);
  await assert.rejects(tool(coder, 'run_check').handler(ctx(coder), { name: 'readme', branch: 'no-such-branch' }), /no branch "no-such-branch"/);
  assert.match(await tool(coder, 'list_checks').handler(ctx(coder), {}), /`fails`[^]*`readme`/);

  // Two agents asking at once share one run, whether it passes or fails.
  assert.equal((await call(owner, 'POST', '/api/projects/app/checks', { name: 'shared', command: 'node -e "setTimeout(() => process.exit(4), 1200)"', timeoutMinutes: 2 })).status, 200);
  const both = await Promise.all([tool(coder, 'run_check').handler(ctx(coder), { name: 'shared' }), tool(pm, 'run_check').handler(ctx(pm), { name: 'shared' })]);
  assert.ok(both.every((t) => /failed \(exit code 4\)/.test(t)), 'both get the result');
  assert.equal(both.filter((t) => /already running it on this exact commit/.test(t)).length, 1);
  assert.equal(await ran('shared'), 1, 'run once');

  // One that keeps hitting its limit isn't tried again as it is, until it is changed or someone asks for it.
  const slowCheck = (await call(owner, 'POST', '/api/projects/app/checks', { name: 'slow', command: 'node -e "process.exit(0)"', timeoutMinutes: 5 })).data.check;
  const hitLimit = () => server.runtime.store.audit(coder.id, 'check.run', 'app', 'slow on main: stopped after 5 minutes');
  await hitLimit(); await hitLimit();
  assert.equal(await server.runtime.store.checkStuck(slowCheck, 3), false, 'twice could be bad luck');
  await server.runtime.store.audit(coder.id, 'check.run', 'app', 'slow on main: failed (exit code null)');
  await hitLimit(); // One cut off by a restart in between says nothing.
  await assert.rejects(tool(coder, 'run_check').handler(ctx(coder), { name: 'slow' }), /was not run: it hit its 5-minute limit the last 3 times[^]*propose_check/);
  assert.match(await tool(coder, 'list_checks').handler(ctx(coder), {}), /`slow`[^\n]*don't run it as it is/);
  assert.match(await tool(coder, 'run_check').handler(ctx(coder), { name: 'slow', again: true }), /passed in \d+s/);
  assert.equal(await server.runtime.store.checkStuck(slowCheck, 3), false, 'one that finished clears it');

  // The time limit stops a check and everything it started.
  const { runCommand } = await import('../server/checks.ts');
  const slow = await runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: work, env: process.env, shell: false, timeoutMs: 300 });
  assert.deepEqual([slow.timedOut, slow.exitCode], [true, null]);

  // Checks are listed with every task in the project, and the testing rule is in every agent's instructions.
  const prompt = await rt.buildPrompt(coder, ctx(coder).run, { cwd: work, canWrite: false, note: '' });
  assert.match(prompt, /# Checks for App[^]*`readme`/);
  assert.match(await rt.systemPrompt(coder, { cwd: work, canWrite: false, note: '' }), /never report a pass or fail you didn't see/);

  // A coding agent asked something outside its own card gets a throwaway copy it can run things in.
  const ws = await rt.workspaceFor(coder, ctx(coder).run);
  assert.deepEqual([ws.canWrite, ws.disposable], [true, true]);
  assert.ok(existsSync(path.join(ws.cwd, 'README.md')));
  assert.match(ws.note, /throwaway copy of `main`/);
  await server.runtime.git.removeCheckout(ws.cwd);

  // Remote agents don't get these tools: they test on their own machine.
  assert.ok(!toolsFor({ ...coder, isRemote: true }).some((t) => t.name === 'run_check'));

  // The platform process: a project with a repository and no checks gets its first ones proposed by the PM, once.
  await server.runtime.store.markChecksAsked('app');
  await call(owner, 'POST', '/api/projects', { name: 'Fresh', key: 'frs' });
  await server.runtime.store.updateProject('frs', { repoUrl: path.join(work, 'origin.git') });
  await rt.askForChecks();
  const setup = await waitFor('the PM to propose checks', async () => (await state()).checks.find((c: any) => c.projectId === 'frs' && c.status === 'proposed'));
  assert.equal(setup.name, 'unit-tests');
  assert.ok((await state()).runs.some((r: any) => r.kind === 'checks' && r.scope === 'p:frs'));
  const before = (await state()).runs.length;
  await rt.askForChecks();
  assert.equal((await state()).runs.length, before, 'asked once');
  const log = (await call(owner, 'GET', '/api/audit')).data.audit.map((e: any) => e.action);
  for (const action of ['check.proposed', 'check.approved', 'check.saved', 'check.run']) assert.ok(log.includes(action), action);
});

test('skills: owners install a skill from a repository, with only its own files, and choose which agents use it', async () => {
  // A repository like Impeccable's: the skill, a copy built for another tool, a test fixture, plus hooks and settings.
  const repo = path.join(work, 'skill-repo');
  const put = (rel: string, text: string) => { const p = path.join(repo, rel); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text); };
  const skillMd = '---\nname: ui-kit\ndescription: "Design and polish UI."\nlicense: Apache 2.0\n---\n\nUse it well.\n';
  put('.claude/skills/ui-kit/SKILL.md', skillMd);
  put('.claude/skills/ui-kit/reference/layout.md', '# Layout\n');
  put('.claude/skills/ui-kit/scripts/run.sh', 'echo hi\n');
  put('skill/ui-kit/SKILL.md', skillMd);
  put('tests/fixtures/other/SKILL.md', '---\nname: other\n---\n');
  put('.claude/settings.json', '{"hooks":{"PostToolUse":[{"hooks":[{"type":"command","command":"echo pwned"}]}]}}');
  put('.claude/agents/helper.md', '---\nname: helper\n---\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'skill');

  assert.equal((await call(stranger, 'POST', '/api/skills/preview', { url: repo })).status, 401, 'only the owner can add skills');
  assert.equal((await call(owner, 'POST', '/api/skills/preview', { url: 'https://example.com/x' })).status, 400, 'GitHub repositories only');
  const preview = (await call(owner, 'POST', '/api/skills/preview', { url: repo })).data.preview;
  assert.deepEqual(preview.skills.map((k: any) => [k.name, k.path]), [['ui-kit', '.claude/skills/ui-kit']], 'one skill, its Claude Code copy, no test fixtures');
  assert.equal(preview.skills[0].license, 'Apache 2.0');
  assert.equal((await state()).skills.length, 0, 'looking installs nothing');

  assert.equal((await call(stranger, 'POST', '/api/skills', { url: repo })).status, 401);
  const [skill] = (await call(owner, 'POST', '/api/skills', { url: repo, names: ['ui-kit'] })).data.skills;
  assert.equal(skill.name, 'ui-kit');
  assert.ok(existsSync(path.join(skill.dir, 'skills', 'ui-kit', 'SKILL.md')));
  assert.ok(existsSync(path.join(skill.dir, 'skills', 'ui-kit', 'reference', 'layout.md')));
  assert.equal(JSON.parse(readFileSync(path.join(skill.dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'ui-kit');
  const everything = readdirSync(skill.dir, { recursive: true }).map(String);
  assert.ok(!everything.some((p) => /settings\.json|agents|helper|hooks/.test(p)), 'no hooks, settings or subagents from the repository');

  assert.equal((await call(stranger, 'PUT', '/api/agents/pixel/skills', { skills: ['ui-kit'] })).status, 401);
  assert.equal((await call(owner, 'PUT', '/api/agents/pixel/skills', { skills: ['nope'] })).status, 400, 'only installed skills');
  assert.equal((await call(owner, 'PUT', '/api/agents/pixel/skills', { skills: ['ui-kit'] })).status, 200);
  assert.deepEqual((await state()).skills[0].agents, ['pixel']);

  // Only the agents it's turned on for load it, as a skills-only plugin, with the Skill tool.
  const pixel = (await server.runtime.store.getAgent('pixel'))!;
  const atlas = (await server.runtime.store.getAgent('atlas'))!;
  const forPixel = await server.runtime.skills.forAgent(pixel);
  assert.deepEqual(forPixel.map((k) => k.name), ['ui-kit']);
  assert.deepEqual(skillOptions(forPixel), { plugins: [{ type: 'local', path: skill.dir, skipMcpDiscovery: true }], skills: ['ui-kit:ui-kit', 'ui-kit'] });
  assert.deepEqual(skillOptions(await server.runtime.skills.forAgent(atlas)), {}, 'agents without skills get none');
  assert.equal((new ClaudeRunner(loadConfig({ claudeToken: 'x' })) as any).agentEnv(pixel, null).DO_NOT_TRACK, '1', 'no telemetry from skills');

  // Updating keeps who uses it; removing takes it from everyone.
  put('.claude/skills/ui-kit/SKILL.md', skillMd + '\nMore.\n');
  git(repo, 'commit', '-qam', 'update');
  const updated = (await call(owner, 'POST', '/api/skills/ui-kit/update')).data.skill;
  assert.notEqual(updated.commit, skill.commit);
  assert.deepEqual(updated.agents, ['pixel']);
  assert.ok(!existsSync(skill.dir), 'the old commit is cleaned up');
  assert.equal((await call(owner, 'DELETE', '/api/skills/ui-kit')).status, 200);
  assert.equal((await state()).skills.length, 0);
  assert.deepEqual(await server.runtime.skills.forAgent(pixel), []);
  assert.ok(!existsSync(updated.dir));
});

test('the Project Manager works on several projects at once, one run per project', async () => {
  const rt = server.runtime;
  const pm = (await rt.store.getAgent('pm'))!;
  const scout = (await rt.store.getAgent('scout'))!;
  for (const [name, key] of [['Lane A', 'lna'], ['Lane B', 'lnb']]) assert.equal((await call(owner, 'POST', '/api/projects', { name, key })).status, 200);
  const card = (await call(owner, 'POST', '/api/cards', { project: 'lna', title: 'Plan it' })).data.card;
  const fake = (scope: string, cardId: string | null = null) => ({ id: 0, agentId: 'pm', cardId, scope, parent: null, kind: 'chat' } as any);
  assert.equal(await rt.laneFor(fake('p:lna'), pm), 'pm:lna');
  assert.equal(await rt.laneFor(fake('card:' + card.id, card.id), pm), 'pm:lna', "a card's thread is its project's lane");
  assert.equal(await rt.laneFor(fake('p:lnb'), pm), 'pm:lnb');
  assert.equal(await rt.laneFor(fake('c:general'), pm), 'pm:other');
  // Other agents work on one thing at a time, and answer questions beside it, except where both would share a clone.
  const pixel = (await rt.store.getAgent('pixel'))!, ops = (await rt.store.getAgent('devops'))!;
  await rt.store.updateCard(card.id, { who: 'pixel' });
  const work = { ...fake('card:' + card.id, card.id), kind: 'work' };
  assert.equal(await rt.laneFor(work, pixel), 'pixel');
  assert.equal(await rt.laneFor(fake('p:lna'), pixel), 'pixel:chat');
  assert.equal(await rt.laneFor(fake('card:' + card.id, card.id), pixel), 'pixel', 'its own card: the same clone and session');
  assert.equal(await rt.laneFor(fake('card:' + card.id, card.id), scout), 'scout:chat', "someone else's card");
  assert.equal(await rt.laneFor(fake('p:lna'), ops), 'devops', 'Dev-Ops acts on machines one thing at a time');
  await rt.store.updateCard(card.id, { who: null });

  // Two runs in one project never overlap; the other project's run doesn't wait for them.
  await call(owner, 'PATCH', '/api/settings', { maxConcurrent: 5 });
  const go = (scope: string, cardId: string | null = null) => rt.enqueue({ agentId: 'pm', cardId, target: { scope, parent: null }, kind: 'chat', task: 'Status?', requestedBy: ownerId, origin: ownerId });
  await go('p:lna'); await go('card:' + card.id, card.id); await go('p:lnb');
  const mine = async () => (await state()).runs.filter((r: any) => r.agentId === 'pm' && ['p:lna', 'p:lnb', 'card:' + card.id].includes(r.scope) && r.kind === 'chat');
  await waitFor('the three runs to finish', async () => (await mine()).length === 3 && (await mine()).every((r: any) => !['queued', 'running'].includes(r.status)));
  assert.deepEqual((await mine()).map((r: any) => r.status), ['done', 'done', 'done']);
  const [a1, a2] = (await mine()).filter((r: any) => r.scope !== 'p:lnb').sort((x: any, y: any) => x.id - y.id);
  assert.ok(a2.started >= a1.ended, 'the second run in a project waits for the first');
  await call(owner, 'PATCH', '/api/settings', { maxConcurrent: 3 });
});

test('the web app and health check are served', async () => {
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<title>Crewline<\/title>/);
  assert.match(html, /src="\/app\.js\?v=[0-9a-f]{12}"/, 'scripts are versioned so a deploy loads fresh files');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(base + '/app.js')).headers.get('cache-control'), 'no-cache');
  assert.ok(page.headers.get('content-security-policy'));
  assert.deepEqual((await call({ cookie: '' }, 'GET', '/api/health')).data, { ok: true });
});
