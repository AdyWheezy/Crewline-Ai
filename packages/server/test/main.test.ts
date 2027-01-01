import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Me } from '@crewline/protocol';
import { hasScreen } from '../src/cli/browser.ts';
import { AlreadyRunning, claimFolder, clearDemo, findRunning, isRunning, takeInstance } from '../src/cli/instance.ts';
import { createServer } from '../src/index.ts';
import { printDoctor, readLine } from '../src/main.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url)), started: ChildProcess[] = [], folders: string[] = [];
const folder = (): string => { const d = mkdtempSync(join(tmpdir(), 'crewline main ')); folders.push(d); return d; };
after(async () => {
  for (const c of started) if (c.exitCode === null && c.signalCode === null) { const gone = new Promise((done) => c.once('exit', done)); c.kill('SIGKILL'); await gone; }
  for (const d of folders) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
/** Runs the program the way a person does. Settles when it has said `until`, or when it ends. */
function crewline(args: string[], until?: RegExp): Promise<{ out: string; code: number | null; child: ChildProcess }> {
  const child = spawn(process.execPath, [MAIN, ...args], { env: { ...process.env, CI: '1' }, windowsHide: true });
  started.push(child);
  let out = '';
  return new Promise((done, fail) => {
    const late = setTimeout(() => { child.kill('SIGKILL'); fail(new Error(`It took too long. It said:\n${out}`)); }, 60_000);
    const end = (code: number | null) => { clearTimeout(late); done({ out, code, child }); };
    const hear = (d: Buffer) => { out += d; if (until?.test(out)) end(null); };
    child.stdout.on('data', hear); child.stderr.on('data', hear);
    child.on('close', end);
  });
}
const enter = async (out: string) => {
  const [, url, secret] = /(http:\/\/127\.0\.0\.1:\d+)\/#link=(\S+)/.exec(out)!;
  const res = await fetch(`${url}/auth/link`, { method: 'POST', headers: { origin: url!, 'content-type': 'application/json' }, body: JSON.stringify({ secret }) });
  return { url: url!, status: res.status, me: (await res.json()) as Me, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
};

test('the command line', async () => {
  assert.deepEqual(readLine(['demo', '--speed', '4', '--no-open', '--reset']), { command: 'demo', words: [], argv: ['demo', '--demo-speed', '4'], open: false, json: false, reset: true });
  assert.deepEqual(readLine(['--port', '5000']).argv, ['--port', '5000']);
  assert.deepEqual(readLine(['backup', 'a b.db', '--data', 'demo']), { command: 'backup', words: ['a b.db'], argv: ['--data', 'demo'], open: true, json: false, reset: false });
  assert.equal(readLine(['start', '--help']).command, 'help');
  assert.throws(() => readLine(['strat']), /doesn't know "strat"/);
  assert.equal(hasScreen({}, 'linux'), false);
  assert.match(printDoctor({ ok: false, items: [{ id: 'git', label: 'Git', state: 'problem', detail: 'Not found', fix: 'Install it' }] }), /problem {2}Git {2}Not found\n.*Install it/);
  const wrong = await crewline(['--colour']);
  assert.equal(wrong.code, 1);
  assert.doesNotMatch(wrong.out, /\n\s+at /, 'a mistake gets a sentence, not a stack');
});

test('one server for each folder, and the demo never touches real work', () => {
  const dir = folder(), first = takeInstance(dir);
  first.announce({ url: 'http://127.0.0.1:1', pid: 1 });
  assert.ok(isRunning(dir));
  assert.throws(() => takeInstance(dir), (e) => e instanceof AlreadyRunning && e.running?.url === 'http://127.0.0.1:1');
  first.release();
  assert.ok(!isRunning(dir));

  writeFileSync(join(dir, 'thesis.txt'), 'mine');
  assert.throws(() => claimFolder({ dataDir: dir, demo: true }), /has other things in it/);
  clearDemo(dir);
  assert.ok(existsSync(join(dir, 'thesis.txt')), 'a folder that is not the demo\'s is never cleared');
  const demo = folder();
  claimFolder({ dataDir: demo, demo: true });
  assert.throws(() => claimFolder({ dataDir: demo, demo: false }), /belongs to the demo/);
});

test('the demo starts, lets one person in per link, and survives being killed', async () => {
  const data = folder(), args = ['demo', '--no-open', '--port', '0', '--speed', '1000', '--data', data];
  const { out, child } = await crewline(args, /Ctrl\+C/);
  const { url, status, me, cookie } = await enter(out);
  assert.equal(status, 200);
  assert.deepEqual([me.demo, me.edition, me.member.role], [true, 'solo', 'owner']);
  assert.equal((await enter(out)).status, 403, 'the link works once');
  const ask = (name: string, input: object) => fetch(`${url}/api/${name}`, { method: 'POST', headers: { origin: url, cookie, 'content-type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal((await ask('project.create', { name: 'Mine', source: data })).status, 403);

  const again = await crewline(args);
  assert.equal(again.code, 0);
  assert.match(again.out, /already running/);
  assert.equal((await enter(again.out)).status, 200);
  const link = await crewline(['link', '--demo', '--data', data]);
  assert.equal((await enter(link.out)).status, 200);

  const copy = join(data, 'copy of it.db');
  assert.equal((await crewline(['backup', copy, '--data', data])).code, 0);
  assert.equal(readFileSync(copy).subarray(0, 15).toString(), 'SQLite format 3');
  assert.match((await crewline(['backup', copy, '--data', data])).out, /already exists/);

  const gone = new Promise((done) => child.once('exit', done));
  child.kill('SIGKILL');
  await gone;
  assert.equal(findRunning(data)?.url, url, 'nothing was tidied up');
  assert.match((await crewline(['link', '--demo', '--data', data])).out, /isn't running/);
  const back = await crewline(args, /Ctrl\+C/);
  const second = await enter(back.out);
  assert.equal((await fetch(`${second.url}/api/me`, { headers: { cookie } })).status, 200, 'people stay signed in over a restart');
});

test('several that start at the same moment each find a port', async () => {
  const all = await Promise.all([1, 2, 3].map(() => crewline(['demo', '--no-open', '--data', folder()], /Ctrl\+C/)));
  assert.deepEqual(all.map((c) => /Running at \S+:(\d+)/.exec(c.out)?.[1] !== undefined), [true, true, true], all.map((c) => c.out).join('\n'));
});

test('it starts and stops cleanly, and tells open tabs', async () => {
  const dataDir = folder(), server = await createServer({ demo: true, dataDir, port: 0 }, { log: () => {} });
  await assert.rejects(createServer({ demo: true, dataDir, port: 0 }, { log: () => {} }), AlreadyRunning);
  await server.ready;
  const { store } = server.services;
  assert.deepEqual(store.list('agent').map((a) => a.role).sort(), ['builder', 'builder', 'planner', 'reviewer']);
  assert.equal(store.list('project')[0]!.isDemo, true);
  assert.equal(store.list('engine').length > 0 && (await fetch(`${server.url}/health`)).status, 200);
  await Promise.all([server.close(), server.close()]);
  await assert.rejects(fetch(`${server.url}/health`));
  assert.ok(!isRunning(dataDir));
});
