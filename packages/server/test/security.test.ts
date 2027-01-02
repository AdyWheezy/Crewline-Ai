import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { keepDatabasePrivate } from '../src/auth/private.ts';
import { redactor } from '../src/auth/redact.ts';
import { saveBackup } from '../src/cli/offline.ts';
import { PAGE_KEY } from '../src/http/pass.ts';
import { Store } from '../src/store/store.ts';
import { open } from './harness.ts';

const LINUX = { skip: process.platform === 'win32' && 'Windows keeps others out of the folder instead' };
const folder = (): string => mkdtempSync(join(tmpdir(), 'crewline-security-'));

test('a cookie another port got to see opens nothing without the key our page keeps', async () => {
  const s = await open();
  try {
    const { secret } = s.front.accounts.signInLink(s.front.accounts.ensureOwner().id), came = await s.post('/auth/link', { secret });
    const cookie = came.headers['set-cookie']!.split(';')[0]!, key = came.headers[PAGE_KEY]!;
    const me = (sent: string, k: string) => s.send('GET', '/api/me', { headers: { cookie: sent, [PAGE_KEY]: k } }), stolen = s.live(cookie, { origin: s.url }, '');
    assert.equal((await me(cookie, key)).status, 200);
    for (const k of ['', 'new', 'x'.repeat(key.length), `${key}x`, 'é'.repeat(key.length)]) assert.equal((await me(cookie, encodeURIComponent(k))).status, 401, k);
    assert.equal((await s.post('/auth/sign-out', { everywhere: true }, cookie, { [PAGE_KEY]: '' })).status, 200);
    assert.equal((await me(cookie, key)).status, 200, 'and it cannot sign anybody out');
    assert.equal(await stolen.status, 401);
    assert.equal(await s.live(cookie, { origin: s.url }, key).status, 101);
  } finally { await s.close(); }
});

test('everybody who signs in gets a key, and no way in works without it', async () => {
  const s = await open();
  try {
    const came = await s.post('/auth/link', { secret: s.front.accounts.signInLink(s.front.accounts.ensureOwner().id).secret }), cookie = came.headers['set-cookie']!.split(';')[0]!;
    assert.ok(came.headers[PAGE_KEY]!.length > 40);
    assert.equal((await s.send('GET', '/api/me', { headers: { cookie, [PAGE_KEY]: '' } })).status, 401);
    assert.equal((await s.post('/api/me.update', { name: 'x' }, cookie, { [PAGE_KEY]: '' })).status, 401);
    assert.equal(await s.live(cookie, { origin: s.url }, '').status, 401);
  } finally { await s.close(); }
});

test('two Crewlines on one computer keep their own cookies', async () => {
  const [a, b] = [await open(), await open()];
  try { assert.notEqual(a.front.pass.cookie, b.front.pass.cookie); } finally { await a.close(); await b.close(); }
});

test('the door for agents is closed to anything that came through a proxy, and to endless bodies', async () => {
  const s = await open();
  try {
    const go = (headers: Record<string, string>, body = '{}') => s.send('POST', '/agent/mcp', { headers: { 'content-type': 'application/json', ...headers }, body });
    assert.equal((await go({})).status, 200);
    for (const name of ['x-forwarded-for', 'forwarded']) assert.equal((await go({ [name]: '203.0.113.9' })).status, 403, name);
    assert.equal((await go({ 'transfer-encoding': 'chunked' }, 'x'.repeat(2_200_000))).status, 413);
  } finally { await s.close(); }
});

test('very deep JSON is refused like any other mistake', async () => {
  const s = await open();
  try {
    const { cookie } = s.person('owner'), deep = '['.repeat(400_000) + ']'.repeat(400_000);
    for (const body of [deep, `{"name":${deep}}`]) assert.equal((await s.send('POST', '/api/me.update', { headers: { origin: s.url, cookie, 'content-type': 'application/json' }, body })).status, 400);
    assert.equal((await s.send('GET', '/health')).status, 200);
  } finally { await s.close(); }
});

test('a tab that floods the server is let go, and others are not', async () => {
  const s = await open();
  try {
    const { cookie } = s.person('owner'), loud = s.live(cookie), calm = s.live(cookie);
    await Promise.all([loud.status, calm.status]);
    for (let i = 0; i < 100; i++) loud.say({ t: 'hello', since: null });
    assert.equal(await loud.closed, 1008);
    for (let i = 0; i < 100; i++) calm.say({ t: 'watch', runs: ['run_A'] });
    calm.say({ t: 'ping' });
    await calm.until('pong');
  } finally { await s.close(); }
});

test('an agent that prints its environment does not put its token in the log', () => {
  const token = `crewrun_${'aB3-_'.repeat(9)}`;
  assert.equal(redactor([])(`CREWLINE_MCP_1=Bearer ${token}`), 'CREWLINE_MCP_1=Bearer [hidden]');
});

test('the database, what SQLite puts beside it, and a backup are closed to others', LINUX, async () => {
  const dir = folder(), file = join(dir, 'crewline.db'), mode = (f: string) => (statSync(f).mode & 0o777).toString(8);
  try {
    writeFileSync(file, '', { mode: 0o644 });
    keepDatabasePrivate(file);
    const store = new Store(file);
    store.run('create table if not exists more (a)');
    assert.deepEqual(['', '-wal', '-shm'].map((e) => mode(file + e)), ['600', '600', '600']);
    const copy = await saveBackup({ dataDir: dir } as Parameters<typeof saveBackup>[0], join(dir, 'copy.db'));
    assert.equal(mode(typeof copy === 'string' ? copy : join(dir, 'copy.db')), '600');
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
