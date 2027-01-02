import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { ConfigError, freePort, loadConfig, prepareDataDir } from '../src/config.ts';
import { createLog } from '../src/log.ts';

test('with nothing set, only this computer can reach it and it keeps to its own folder', () => {
  const c = loadConfig({ env: {} });
  assert.deepEqual([c.host, c.port, c.edition, c.demo, c.isolation, c.trustProxy, c.portChosen], ['127.0.0.1', 4747, 'solo', false, 'local', false, false]);
  assert.equal(c.dataDir, join(homedir(), '.crewline'));
  assert.match(c.version, /^\d+\.\d+\.\d+/);
});

test('the demo never uses the folder with real work', () => {
  assert.equal(loadConfig({ argv: ['demo'], env: {} }).dataDir, join(homedir(), '.crewline-demo'));
  const real = loadConfig({ env: { CREWLINE_DATA_DIR: tmpdir() } }).dataDir;
  assert.notEqual(loadConfig({ argv: ['demo'], env: { CREWLINE_DATA_DIR: tmpdir() } }).dataDir, real);
  assert.equal(loadConfig({ argv: ['demo', '--data', tmpdir()], env: {} }).dataDir, resolve(tmpdir()), 'unless somebody asks for exactly that');
});

test('flags win over names in the environment, and code wins over both', () => {
  const env = { CREWLINE_PORT: '5000', CREWLINE_HOST: '0.0.0.0', CREWLINE_ORIGINS: 'https://a.example/path, http://b.example:81', CREWLINE_TRUST_PROXY: 'yes', CREWLINE_EDITION: 'team', PORT: '1' };
  const c = loadConfig({ argv: ['start', '--port', '6000'], env, overrides: { host: '::1' } });
  assert.deepEqual([c.port, c.host, c.origins, c.trustProxy, c.edition, c.portChosen], [6000, '::1', ['https://a.example', 'http://b.example:81'], true, 'team', true]);
});

test('a wrong setting is explained, not guessed at', () => {
  const says = (argv: string[], env: Record<string, string>, words: RegExp) => assert.throws(() => loadConfig({ argv, env }), (e) => e instanceof ConfigError && words.test(e.message));
  says(['--prot', '5'], {}, /doesn't know the option --prot/);
  says(['--port', 'abc'], {}, /whole number from 0 to 65535, not "abc"/);
  says([], { CREWLINE_ISOLATION: 'none' }, /local, user or container/);
  says([], { CREWLINE_ORIGINS: 'crewline.example' }, /isn't a web address/);
  says([], { CREWLINE_TRUST_PROXY: 'perhaps' }, /true or false/);
  if (process.platform !== 'linux') says(['--isolation', 'user'], {}, /only works on Linux/);
});

test('a busy port moves on to the next one, unless somebody chose it', async () => {
  const busy = createServer((s) => s.destroy()).listen(0, '127.0.0.1');
  await new Promise((done) => busy.once('listening', done));
  const { port } = busy.address() as AddressInfo;
  // Closed also when a check fails, or the tests would never end.
  try {
    const free = await freePort({ host: '127.0.0.1', port });
    assert.ok(free > port && free <= port + 30);
    await assert.rejects(freePort({ host: '127.0.0.1', port, portChosen: true }), /already in use/);
  } finally { await new Promise((done) => busy.close(done)); }
  assert.equal(await freePort({ host: '127.0.0.1', port, portChosen: true }), port);
});

test('somebody listening on every address also counts as busy', async () => {
  const busy = createServer((s) => s.destroy()).listen(0, '::');
  await new Promise((done) => busy.once('listening', done));
  const { port } = busy.address() as AddressInfo;
  try { assert.notEqual(await freePort({ host: '127.0.0.1', port }), port); } finally { await new Promise((done) => busy.close(done)); }
});

test('the data folder is made, and closed to others', () => {
  const at = mkdtempSync(join(tmpdir(), 'crewline test ')), dataDir = join(at, 'a', 'b');
  try {
    prepareDataDir({ dataDir, isolation: 'local' });
    assert.ok(statSync(dataDir).isDirectory());
    if (process.platform !== 'win32') assert.equal(statSync(dataDir).mode & 0o777, 0o700);
  } finally { rmSync(at, { recursive: true, force: true }); }
});

test('a log line is one line, and says no secrets', () => {
  const lines: string[] = [], now = () => new Date(0);
  const log = createLog({ write: (l) => lines.push(l), redact: (t) => t.replaceAll('hunter22', '[hidden]'), now });
  log('info', 'Started\nwell', { port: 4747, token: 'abc', nested: { password: 'x', ok: 1 }, why: 'it is hunter22', none: undefined });
  assert.equal(lines[0], '1970-01-01T00:00:00.000Z info  Started | well port=4747 token=[hidden] nested={"password":"[hidden]","ok":1} why="it is [hidden]"');
  log('error', 'Bad', { err: new Error('boom') });
  assert.equal(lines[1]!.includes('\n'), false);
  assert.match(lines[1]!, /boom/);
  createLog({ write: (l) => lines.push(l), json: true, now })('warn', 'Hm', { n: 1n });
  assert.deepEqual(JSON.parse(lines[2]!), { at: '1970-01-01T00:00:00.000Z', level: 'warn', message: 'Hm', n: '1' });
  const loop: Record<string, unknown> = {}; loop.self = loop;
  assert.doesNotThrow(() => log('info', 'loop', { loop }));
});
