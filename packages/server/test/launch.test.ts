import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, test } from 'node:test';
import type { AgentProcess } from '@crewline/protocol';
import { baseEnv } from '../src/launch/env.ts';
import { LaunchError, Processes, findProgram, isolationProblem } from '../src/launch/index.ts';
import { runAs } from '../src/launch/isolation.ts';
import { alive, family } from '../src/launch/table.ts';

const WINDOWS = process.platform === 'win32';
const root = mkdtempSync(join(tmpdir(), 'crewline launch '));
const dataDir = join(root, 'data'), work = join(root, 'a folder');
const processes = new Processes({ dataDir, isolation: 'local' }, { graceMs: 300 });
const env = baseEnv(root), launch = processes.launcher({ home: root, workspace: work });
before(() => { mkdirSync(work); });
after(async () => { await processes.stopAll(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

const node = (code: string, ...args: string[]): AgentProcess => launch({ file: process.execPath, args: ['-e', code, ...args], cwd: work, env });
const all = async (stream: NodeJS.ReadableStream): Promise<string> => { let s = ''; for await (const c of stream) s += String(c); return s; };
const until = async (what: () => boolean, ms = 5000): Promise<void> => { const end = Date.now() + ms; while (!what()) { if (Date.now() > end) throw new Error('This took too long.'); await new Promise((r) => setTimeout(r, 20)); } };
/** Writes its own number to a file, then stays. */
const stay = (file: string): string => `require('fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); setInterval(() => {}, 1000);`;
const pidIn = async (file: string): Promise<number> => { await until(() => existsSync(file) && readFileSync(file, 'utf8') !== ''); return Number(readFileSync(file, 'utf8')); };

test('arguments arrive exactly as they were given, whatever is in them', async () => {
  const odd = ['two words', '"quoted"', '$HOME %PATH% `x`', 'a&b|c>d', '\\back\\', '', 'é', "it's"];
  const p = node('process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...odd);
  assert.deepEqual(JSON.parse(await all(p.stdout)), odd);
  assert.deepEqual(await p.exited, { code: 0, signal: null });
});

test('it can be talked to, and only sees the environment it was given', async () => {
  process.env.CREWLINE_TEST_SECRET = 'oops';
  const p = node(`process.stdin.on('data', (d) => process.stdout.write(d + (process.env.CREWLINE_TEST_SECRET ?? 'nothing')))`);
  p.stdin.end('saw: ');
  assert.equal(await all(p.stdout), 'saw: nothing');
  delete process.env.CREWLINE_TEST_SECRET;
});

test('a program nobody listens to still ends', async () => {
  const p = node(`process.stderr.write('x'.repeat(3_000_000), () => process.exit(7))`);
  assert.equal((await p.exited).code, 7);
});

test('writing to a program that has ended does no harm', async () => {
  const p = node('process.exit(0)');
  await p.exited;
  p.stdin.write('hello?');
  await p.kill();
  await p.kill();
});

test('stopping ends everything it started, not only itself', async () => {
  const child = join(work, 'child'), grand = join(work, 'grand');
  const p = node(`const { spawn } = require('child_process');
    spawn(process.execPath, ['-e', ${JSON.stringify(`require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stay(grand))}], { stdio: 'ignore' }); ${stay(child)}`)}], { stdio: 'ignore' });
    process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
  const pids = [p.pid!, await pidIn(child), await pidIn(grand)];
  assert.ok(pids.every(alive));
  await p.kill();
  await until(() => !pids.some(alive), 2000);
});

test('what a program leaves running when it ends by itself is ended too', async () => {
  const file = join(work, 'left');
  // It holds the output open, as a server started in the background does.
  const p = node(`require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stay(file))}], { stdio: ['ignore', 'inherit', 'inherit'] }); setInterval(() => { if (require('fs').existsSync(${JSON.stringify(file)})) setTimeout(() => process.exit(3), 100); }, 20);`);
  p.stdout.on('data', () => {});
  const pid = await pidIn(file);
  assert.equal((await p.exited).code, 3);
  await until(() => !alive(pid), 3000);
});

test('stopping through the signal works, and an already stopped one never starts', async () => {
  const stop = new AbortController();
  const p = launch({ file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: work, env, signal: stop.signal });
  stop.abort();
  await p.exited;
  assert.equal(alive(p.pid!), false);
  assert.throws(() => launch({ file: process.execPath, args: [], cwd: work, env, signal: stop.signal }), /stopped before it started/);
});

test('what can not start says so in plain words', () => {
  const says = (file: string, cwd: string, words: RegExp) => assert.throws(() => launch({ file, args: [], cwd, env }), (e) => e instanceof LaunchError && words.test(e.message));
  says('crewline-no-such-program', work, /isn't installed, or Crewline can't find it/);
  says('./tool', work, /Give the full path/);
  says(join(root, 'nope'), work, /There is no program at/);
  says(process.execPath, join(root, 'gone'), /no longer exists/);
});

test('a program in the working folder is never picked up by its name', () => {
  writeFileSync(join(work, WINDOWS ? 'sneaky.exe' : 'sneaky'), '#!/bin/sh\n', { mode: 0o755 });
  assert.throws(() => findProgram('sneaky', { PATH: ['.', '', 'relative'].join(delimiter) }), LaunchError);
});

test('npm commands start on every system, without a shell', async () => {
  const bin = join(root, 'npm bin'), pkg = join(bin, 'node_modules', 'tool');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'cli.mjs'), '#!/usr/bin/env node\nconsole.log(JSON.stringify([process.argv.slice(2), process.execArgv]));');
  if (WINDOWS) {
    const shim = (flags: string, target: string) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" ${flags} "%dp0%\\${target}" %*\r\n`;
    writeFileSync(join(bin, 'tool.cmd'), shim('', 'node_modules\\tool\\cli.mjs'));
    writeFileSync(join(bin, 'flagged.cmd'), shim('--no-warnings', 'node_modules\\tool\\cli.mjs'));
    writeFileSync(join(bin, 'pnpm.cmd'), '@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\tool\\cli.mjs" %*\r\n) ELSE (\r\n  node  "%~dp0\\node_modules\\tool\\cli.mjs" %*\r\n)\r\n');
    writeFileSync(join(bin, 'native.cmd'), '@ECHO off\r\n"%~dp0\\node_modules\\tool\\real.exe"   %*\r\n');
    writeFileSync(join(pkg, 'real.exe'), '');
    writeFileSync(join(bin, 'other.cmd'), '@echo hello\r\n');
    const path = { PATH: bin };
    assert.deepEqual(findProgram('flagged', path).args, ['--no-warnings', join(pkg, 'cli.mjs')]);
    assert.deepEqual(findProgram('native', path), { file: join(pkg, 'real.exe'), args: [] });
    assert.throws(() => findProgram('other', path), /is a batch file/);
    assert.match(findProgram('npm', env).args[0]!, /npm-cli\.js$/);
    const pnpm = findProgram('pnpm', path);
    assert.deepEqual(pnpm.args, [join(pkg, 'cli.mjs')]);
  } else {
    writeFileSync(join(bin, 'tool'), readFileSync(join(pkg, 'cli.mjs')));
    chmodSync(join(bin, 'tool'), 0o755);
  }
  const p = launch({ file: 'tool', args: ['a b', '%PATH%'], cwd: work, env: { ...env, PATH: `${bin}${delimiter}${env.PATH}` } });
  assert.deepEqual(JSON.parse(await all(p.stdout)), [['a b', '%PATH%'], []]);
});

test('a restart finds and ends what a crashed Crewline left, and leaves a running one alone', { timeout: 20_000 }, async () => {
  const other = join(root, 'other'), index = new URL('../src/launch/index.ts', import.meta.url).href, file = join(work, 'orphan');
  // On Windows, Node's own children go down with it. One that was cut loose doesn't, and on Linux that one also has a group of its own.
  const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stay(file))}], { stdio: 'ignore', detached: true }); setInterval(() => {}, 1000);`;
  const crewline = spawn(process.execPath, ['--input-type=module', '-e', `import { Processes } from ${JSON.stringify(index)};
    const p = new Processes({ dataDir: ${JSON.stringify(other)}, isolation: 'local' });
    p.launcher({ home: '.', workspace: '.' })({ file: process.execPath, args: ['-e', ${JSON.stringify(parent)}], cwd: ${JSON.stringify(work)}, env: process.env });
    setInterval(() => {}, 1000);`], { stdio: 'inherit' });
  const pid = await pidIn(file), next = new Processes({ dataDir: other, isolation: 'local' });
  assert.deepEqual(await next.killRecorded(), [], 'the first one is still running');
  assert.ok(alive(pid));
  const dead = new Promise((done) => crewline.once('exit', done));
  crewline.kill('SIGKILL');
  await dead;
  const found = await next.findOrphans();
  assert.deepEqual(found.map((o) => o.pids.includes(pid)), [true]);
  assert.equal(JSON.stringify(found).includes('setInterval'), false, 'arguments are never written down');
  assert.equal((await next.killRecorded()).length, 1);
  await until(() => !alive(pid), 2000);
  assert.deepEqual(readdirSync(join(other, 'running')), []);
});

test('nothing is left written down after everything ended', async () => {
  await processes.stopAll();
  await until(() => processes.count === 0);
  assert.deepEqual(readdirSync(join(dataDir, 'running')), []);
});

test('a number that was given to somebody else is left alone', () => {
  const p = (pid: number, parent: number, at: number) => ({ pid, parent, group: pid, at });
  const old = { pid: 50, at: 100_000, endedAt: null, mark: '' };
  assert.deepEqual(family([p(50, 1, 100_500), p(60, 50, 101_000), p(70, 60, 102_000), p(80, 1, 1)], old), [50, 60, 70]);
  assert.deepEqual(family([p(50, 1, 900_000), p(60, 50, 901_000)], old), [], 'somebody else has the number now');
  assert.deepEqual(family([p(50, 1, 900_000), p(60, 50, 101_000)], old), WINDOWS ? [60] : [60], 'but this one was ours');
  assert.deepEqual(family([p(60, 50, 200_000)], { ...old, endedAt: 150_000 }), [], 'started after ours had ended');
});

test('separate users are refused where they can not work', () => {
  assert.match(isolationProblem('user', 'win32', undefined)!, /only works on Linux/);
  assert.match(isolationProblem('user', 'linux', 1000)!, /has to run as root/);
  assert.equal(isolationProblem('user', 'linux', 0), null);
  assert.equal(isolationProblem('local', 'win32', undefined), null);
  if (process.platform !== 'linux') assert.throws(() => new Processes({ dataDir, isolation: 'user' }), /only works on Linux/);
  assert.deepEqual(runAs(20_001, '/usr/bin/setpriv', '/usr/bin/node', ['a b']).args, ['--reuid=20001', '--regid=20001', '--clear-groups', '--no-new-privs', '--', 'nice', '-n', '10', '/usr/bin/node', 'a b']);
});

test('with separate users, one agent can not read what another has', { skip: isolationProblem('user') ?? false }, async () => {
  const shared = join(root, 'shared'), one = join(shared, 'one'), two = join(shared, 'two'), home = join(shared, 'home');
  for (const d of [shared, one, two]) mkdirSync(d, { recursive: true });
  for (const d of [root, shared]) chmodSync(d, 0o711);
  writeFileSync(join(one, 'mine'), 'secret');
  const users = new Processes({ dataDir: shared, isolation: 'user' }), as = (workspace: string) => users.launcher({ home, workspace });
  const read = (workspace: string, file: string) => as(workspace)({ file: process.execPath, args: ['-e', `try { console.log(process.getuid() >= 20000, process.env.HOME === require('os').homedir(), require('fs').readFileSync(${JSON.stringify(file)}, 'utf8')) } catch (e) { console.log(e.code) }`], cwd: workspace, env: baseEnv(home) });
  assert.equal((await all(read(one, join(one, 'mine')).stdout)).trim(), 'true true secret');
  assert.equal((await all(read(two, join(one, 'mine')).stdout)).trim(), 'EACCES');
  await users.stopAll();
});
