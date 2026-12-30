import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { FEED_THREADS } from '../server/store.ts';

// What a browser is sent when it opens the workspace, and what it fetches later: a discussion's
// earlier threads, an archived card's thread, the messages it missed while offline, and the page's files.

let server: App;
let base = '';
let work = '';
type C = { cookie: string };
const owner: C = { cookie: '' };
let ownerId = '';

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
const state = async (c: C = owner, query = '') => (await call(c, 'GET', '/api/state' + query)).data;
const THREADS = FEED_THREADS + 45;

before(async () => {
  work = mkdtempSync(path.join(tmpdir(), 'crewline-loading-'));
  server = await buildApp(loadConfig({
    port: 0, host: '127.0.0.1', databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false,
    agentMode: 'simulated', claudeToken: '', githubToken: '', workspaceDir: path.join(work, 'ws'),
    agentUser: '', agentHome: '', agentLauncher: '', allowLocalRepos: true, secretKeyFile: ':memory:', verifyGithubTokens: false,
  }));
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  const address = server.app.server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const first = await call(owner, 'POST', '/api/auth/register', { name: 'Olive', email: 'olive@example.com', password: 'a-long-test-password-1' });
  ownerId = first.data.user.id;
  await call(owner, 'POST', '/api/projects', { name: 'Shop', key: 'SHOP' });
  await call(owner, 'POST', '/api/cards', { project: 'shop', title: 'On the board' });
  await call(owner, 'POST', '/api/cards', { project: 'shop', title: 'In the archive' });
  const store = server.runtime.store;
  // A long discussion: every thread has one reply.
  for (let i = 1; i <= THREADS; i++) {
    const root = await store.postMessage('c:general', null, ownerId, `Thread ${i}`, { notify: false });
    await store.postMessage('c:general', root.id, ownerId, `Reply to thread ${i}`, { notify: false });
  }
  await store.postMessage('card:SHOP-1', null, ownerId, 'About the card on the board', { notify: false });
  await store.postMessage('card:SHOP-2', null, ownerId, 'About the archived card', { notify: false });
  await call(owner, 'PATCH', '/api/cards/SHOP-2', { col: 'done' });
  assert.equal((await call(owner, 'PATCH', '/api/cards/SHOP-2', { archived: true })).status, 200);
});

after(async () => {
  await server.close();
  rmSync(work, { recursive: true, force: true });
});

test("opening the workspace sends each discussion's latest threads, and earlier ones a page at a time", async () => {
  const s = await state();
  const general = s.messages.filter((m: any) => m.scope === 'c:general');
  const roots = general.filter((m: any) => !m.parent);
  assert.equal(roots.length, FEED_THREADS);
  assert.equal(roots[roots.length - 1].text, `Thread ${THREADS}`, 'the newest thread is there');
  assert.equal(roots[0].text, `Thread ${THREADS - FEED_THREADS + 1}`);
  assert.equal(general.length, FEED_THREADS * 2, 'each thread comes with its replies');
  assert.ok(s.more.includes('c:general'), 'the browser is told there are earlier threads');
  assert.ok(!s.more.includes('p:shop'));

  const earlier = await call(owner, 'GET', `/api/messages?scope=${encodeURIComponent('c:general')}&before=${roots[0].id}`);
  assert.equal(earlier.status, 200);
  const earlierRoots = earlier.data.messages.filter((m: any) => !m.parent);
  assert.equal(earlierRoots.length, THREADS - FEED_THREADS, 'the rest fit in one page');
  assert.equal(earlier.data.messages.length, earlierRoots.length * 2, 'with their replies');
  assert.ok(earlier.data.messages.every((m: any) => m.id < roots[0].id));
  assert.equal(earlier.data.more, false);
  assert.equal(earlierRoots[0].text, 'Thread 1');

  const one = await call(owner, 'GET', `/api/messages?thread=${earlierRoots[0].id}`);
  assert.deepEqual(one.data.messages.map((m: any) => m.text), ['Thread 1', 'Reply to thread 1']);
  assert.equal((await call(owner, 'GET', '/api/messages?thread=999999')).status, 404);
  assert.equal((await call(owner, 'GET', '/api/messages?scope=nonsense')).status, 400);
  assert.equal((await call({ cookie: '' }, 'GET', '/api/messages?scope=c%3Ageneral')).status, 401);
});

test("an archived card's thread is left out until someone opens the card", async () => {
  const s = await state();
  assert.ok(s.cards.some((c: any) => c.id === 'SHOP-2' && c.archived), 'the card itself is still listed');
  assert.ok(s.messages.some((m: any) => m.scope === 'card:SHOP-1'), "a card on the board comes with its thread");
  assert.ok(!s.messages.some((m: any) => m.scope === 'card:SHOP-2'));
  const thread = await call(owner, 'GET', `/api/messages?scope=${encodeURIComponent('card:SHOP-2')}`);
  assert.ok(thread.data.messages.some((m: any) => m.text === 'About the archived card'));

  // Back on the board, it is sent with the workspace again.
  await call(owner, 'PATCH', '/api/cards/SHOP-2', { archived: false });
  assert.ok((await state()).messages.some((m: any) => m.scope === 'card:SHOP-2'));
});

test("the long text of archived cards and past runs isn't sent up front", async () => {
  const store = server.runtime.store;
  const card = await store.createCard({ projectId: 'shop', title: 'Long one', desc: 'The full description', col: 'done', who: null, createdBy: ownerId });
  await store.updateCard(card.id, { reviewNote: 'What was submitted' } as any);
  const run = await store.createRun({ agentId: (await store.lead())!.id, cardId: card.id, scope: 'card:' + card.id, parent: null, kind: 'work', task: '\n@{note}Fix the header\nand a great deal more', requestedBy: null, origin: null });
  await store.updateRun(run.id, { status: 'done', summary: 'A long summary' } as any);
  const find = async () => { const s = await state(); return { card: s.cards.find((c: any) => c.id === card.id), run: s.runs.find((r: any) => r.id === run.id) }; };
  const open = await find();
  assert.equal(open.card.desc, 'The full description', 'a card on the board comes whole');
  assert.equal(open.run.task, 'Fix the header', 'a run comes with the first line of what it was asked');
  assert.equal(open.run.summary, null);
  assert.match((await store.getRun(run.id))!.task, /a great deal more/, 'the whole of it is still kept');

  await store.setArchived([card.id], true);
  const away = await find();
  assert.deepEqual([away.card.title, away.card.desc, away.card.reviewNote], ['Long one', '', '']);
  const opened = (await call(owner, 'GET', `/api/messages?scope=${encodeURIComponent('card:' + card.id)}`)).data.card;
  assert.deepEqual([opened.desc, opened.reviewNote], ['The full description', 'What was submitted'], 'opening the card fetches its text');
});

test('the page asks for the workspace early, but only for someone with a session', async () => {
  const early = /<link rel="preload" as="fetch" href="\/api\/state" crossorigin>/;
  assert.match(await (await fetch(base + '/', { headers: { cookie: owner.cookie } })).text(), early);
  assert.doesNotMatch(await (await fetch(base + '/')).text(), early);
});

test('a browser that was offline is sent only the messages it missed', async () => {
  const full = await state();
  const last = Math.max(...full.messages.map((m: any) => m.id));
  const fresh = await server.runtime.store.postMessage('c:general', null, ownerId, 'Said while you were away', { notify: false });
  const caught = await state(owner, `?after=${last}`);
  assert.deepEqual(caught.messages.map((m: any) => m.id), [fresh.id]);
  // The ids say what the browser should now hold: the new thread pushed the oldest one out.
  const now = await state();
  assert.deepEqual(caught.messageIds, now.messages.map((m: any) => m.id));
  assert.equal(caught.cards.length, full.cards.length, 'everything else comes whole');
});

test("the page's files are compressed, kept by the browser while unchanged, and need no other site", async () => {
  const page = await fetch(base + '/');
  const html = await page.text();
  const csp = page.headers.get('content-security-policy') ?? '';
  assert.match(csp, /font-src 'self'/);
  assert.doesNotMatch(csp + html, /googleapis|gstatic/, 'fonts come from Crewline itself');
  const src = /src="(\/app\.js\?v=[0-9a-f]+)"/.exec(html)?.[1];
  assert.ok(src, 'the page asks for its script by content hash');

  const hashed = await fetch(base + src, { headers: { 'accept-encoding': 'br' } });
  assert.equal(hashed.headers.get('content-encoding'), 'br');
  assert.match(hashed.headers.get('cache-control') ?? '', /immutable/);
  assert.match(await hashed.text(), /scheduleRender/, 'and it still arrives intact');

  const bare = await fetch(base + '/app.js', { headers: { 'accept-encoding': 'identity' } });
  assert.equal(bare.headers.get('cache-control'), 'no-cache', 'without the hash it is checked on every load');
  assert.equal(bare.headers.get('content-encoding'), null);
  const again = await fetch(base + '/app.js', { headers: { 'if-none-match': bare.headers.get('etag') ?? '' } });
  assert.equal(again.status, 304);

  const font = await fetch(base + '/fonts/ibm-plex-sans-latin-400-normal.woff2');
  assert.equal(font.status, 200);
  assert.match(font.headers.get('cache-control') ?? '', /max-age=2592000/);

  const big = await fetch(base + '/api/state', { headers: { cookie: owner.cookie, 'accept-encoding': 'gzip' } });
  assert.equal(big.headers.get('content-encoding'), 'gzip', 'the workspace goes out compressed');
  assert.ok(Array.isArray(((await big.json()) as any).messages));
});
