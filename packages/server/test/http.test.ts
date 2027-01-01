import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { open, type Opened } from './harness.ts';

let web: string, s: Opened, owner: string;
const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex'), FILES: Record<string, Buffer> = { fil_PICTURE: PNG, fil_PAGE: Buffer.from('<script>alert(1)</script>') };
before(async () => {
  web = mkdtempSync(join(tmpdir(), 'crewline-web-'));
  mkdirSync(join(web, 'assets'));
  writeFileSync(join(web, 'index.html'), '<!doctype html><script>theme()</script><script type="module" src="/assets/index-Ab12Cd34.js"></script>');
  writeFileSync(join(web, 'assets', 'index-Ab12Cd34.js'), `// ${'x'.repeat(5000)}`);
  writeFileSync(join(web, 'assets', 'index-Ab12Cd34.js.map'), '{}');
  s = await open({ webDir: web, origins: ['https://crew.example.com'] }, { files: { read: async (id) => FILES[id] ?? null } });
  owner = s.person('owner').cookie;
});
after(async () => { await s.close(); rmSync(web, { recursive: true, force: true }); });

test('only known names for this server are answered', async () => {
  for (const host of ['evil.example', 'evil.example:4747', '127.0.0.1.evil.example', 'localhost.evil.example', 'localhost@evil.example', '169.254.1.1'])
    for (const path of ['/', '/api/me', '/health', '/agent/mcp']) assert.ok((await s.send('GET', path, { headers: { host, cookie: owner } })).status >= 400, `${host} ${path}`);
  for (const host of ['localhost:9', 'LOCALHOST', '[::1]:4747', 'crew.example.com']) assert.equal((await s.send('GET', '/api/me', { headers: { host, cookie: owner } })).status, 200, host);
  assert.equal((await s.send('GET', 'http://evil.example/api/me', { headers: { cookie: owner } })).status, 200, 'the name in the request line is not trusted for anything');
});

test('a change must come from our own page', async () => {
  const go = (headers: Record<string, string>) => s.send('POST', '/api/me.update', { headers: { 'content-type': 'application/json', cookie: owner, ...headers }, body: '{"name":"Changed"}' });
  for (const origin of ['http://evil.example', 'null', s.url.replace(/\d+$/, '1'), `${s.url}.evil.example`, s.url.replace('http', 'https'), 'http://crew.example.com']) assert.equal((await go({ origin })).status, 403, origin);
  assert.equal((await go({})).status, 403, 'no origin at all');
  assert.equal((await go({ origin: s.url, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal(s.store.list('member')[0]!.name, 'Owner');
  assert.equal((await go({ origin: s.url })).status, 200);
  assert.equal((await go({ origin: 'https://crew.example.com', host: 'crew.example.com' })).status, 200);
});

test('a form on another site gets nowhere, even with the right origin', async () => {
  for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x', ''])
    assert.equal((await s.send('POST', '/api/me.update', { headers: { origin: s.url, cookie: owner, ...(type ? { 'content-type': type } : {}) }, body: '{"name":"Form"}' })).status, 415, type);
});

test('commands are checked, and the answer says what is wrong', async () => {
  assert.deepEqual((await s.post('/api/me.update', { name: '' }, owner)).body.field, 'name');
  assert.equal((await s.send('POST', '/api/me.update', { headers: { origin: s.url, cookie: owner, 'content-type': 'application/json' }, body: '{nope' })).body.code, 'invalid');
  for (const name of ['nothing.here', '__proto__', 'constructor', 'toString', '%2e%2e%2fhealth']) assert.equal((await s.post(`/api/${name}`, {}, owner)).status, 404, name);
  assert.equal((await s.post('/api/me.update', { name: 'x' })).status, 401);
  assert.deepEqual((await s.post('/api/me.update', { name: 'x' })).body, { error: 'Sign in first.', code: 'signed-out', next: 'link', edition: 'solo', getLink: 'crewline link' }, 'and strangers are not told where the data is');
  assert.equal((await s.post('/api/job.load', { id: 'job_NOTHERE' }, owner)).body.code, 'not-found');
});

test('a fault inside is logged, not shown', async () => {
  const r = await s.post('/api/folders.list', {}, owner);
  assert.equal(r.status, 500);
  assert.doesNotMatch(r.text, /The test has no/);
  assert.ok(s.calls.some((c) => c.includes('The test has no git.folders')));
});

test('a body that is too large is refused, declared or not', async () => {
  const body = JSON.stringify({ name: 'x'.repeat(1_100_000) });
  assert.equal((await s.send('POST', '/api/me.update', { headers: { origin: s.url, cookie: owner, 'content-type': 'application/json', 'content-length': String(body.length) }, body })).status, 413);
  assert.equal((await s.send('POST', '/api/me.update', { headers: { origin: s.url, cookie: owner, 'content-type': 'application/json', 'transfer-encoding': 'chunked' }, body })).status, 413);
  assert.equal((await s.send('GET', '/health')).status, 200, 'and the server carries on');
});

test('the solo edition refuses team commands, whoever asks', async () => {
  for (const [name, input] of [['member.invite', { role: 'admin' }], ['member.setRole', { id: 'mem_AAA', role: 'admin' }], ['member.disable', { id: 'mem_AAA', disabled: true }], ['member.signInLink', { id: 'mem_AAA' }]] as const)
    assert.equal((await s.post(`/api/${name}`, input, owner)).body.code, 'solo', name);
});

test('no path reaches the disk', async () => {
  writeFileSync(join(web, '..', 'crewline-outside.txt'), 'outside');
  try {
    for (const path of ['/../crewline-outside.txt', '/..%2fcrewline-outside.txt', '/%2e%2e/crewline-outside.txt', '/assets/..%5c..%5ccrewline-outside.txt', '/assets/../../crewline-outside.txt', '/C:/Windows/win.ini', '/files/..%2f..%2fcrewline-outside.txt', '/assets/index-Ab12Cd34.js.map', '/index.html%00.js'])
      { const r = await s.send('GET', path, { headers: { cookie: owner } }); assert.doesNotMatch(r.text, /outside|\[fonts\]/, path); assert.ok(r.status === 404 || r.status === 400, `${path} ${r.status}`); }
  } finally { rmSync(join(web, '..', 'crewline-outside.txt')); }
});

test('the pages are compressed, cached and locked down', async () => {
  await new Promise((done) => setTimeout(done, 100));
  const page = await s.send('GET', '/jobs/SHOP-1');
  assert.match(page.text, /theme\(\)/);
  assert.equal(page.headers['cache-control'], 'no-cache');
  const policy = page.headers['content-security-policy']!;
  assert.match(policy, /script-src 'self' 'wasm-unsafe-eval' 'sha256-[^']+'/);
  assert.match(policy, /default-src 'none'.*frame-ancestors 'none'/);
  assert.doesNotMatch(policy.match(/script-src[^;]*/)![0], /unsafe-inline/);
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.equal((await s.send('GET', '/', { headers: { 'if-none-match': page.headers.etag! } })).status, 304);

  const res = await fetch(`${s.url}/assets/index-Ab12Cd34.js`, { headers: { 'accept-encoding': 'br' } });
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(res.headers.get('content-encoding'), 'br');
  assert.equal((await res.text()).length, 5003);
  const plain = await s.send('GET', '/assets/index-Ab12Cd34.js');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal((await s.send('GET', '/api/nothing')).status, 404);
  assert.equal((await s.send('POST', '/', { headers: { origin: s.url } })).status, 404);
});

test('an attached page is saved, never shown', async () => {
  assert.equal((await s.send('GET', '/files/fil_PAGE')).status, 401);
  const page = await s.send('GET', '/files/fil_PAGE', { headers: { cookie: owner } });
  assert.equal(page.headers['content-type'], 'application/octet-stream');
  assert.match(page.headers['content-disposition']!, /^attachment/);
  assert.match(page.headers['content-security-policy']!, /sandbox/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  const picture = await s.send('GET', '/files/fil_PICTURE', { headers: { cookie: owner } });
  assert.equal(picture.headers['content-type'], 'image/png');
  assert.equal((await s.send('GET', '/files/fil_GONE', { headers: { cookie: owner } })).status, 404);
});

test('the door for agents is not for browsers', async () => {
  assert.equal((await s.send('POST', '/agent/mcp', { headers: { origin: s.url, 'content-type': 'application/json' }, body: '{}' })).status, 403);
  assert.deepEqual((await s.send('POST', '/agent/mcp', { headers: { 'content-type': 'application/json' }, body: '{}' })).body, { agent: true });
});
