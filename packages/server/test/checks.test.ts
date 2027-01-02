import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Project } from '@crewline/protocol';
import { redactor } from '../src/auth/redact.ts';
import { Digest } from '../src/checks/digest.ts';
import { LocalChecks } from '../src/checks/index.ts';
import { forgetLogs } from '../src/checks/logFile.ts';
import { recipeFor } from '../src/checks/packages.ts';
import { shellCommand } from '../src/checks/shell.ts';
import { gitBash } from '../src/launch/gitBash.ts';
import { Slots } from '../src/checks/slots.ts';
import { baseEnv } from '../src/launch/env.ts';
import { Processes } from '../src/launch/index.ts';
import { alive } from '../src/launch/table.ts';

const root = mkdtempSync(join(tmpdir(), 'crewline checks ')), dataDir = join(root, 'data');
const source = join(root, 'source'), checkouts: string[] = [];
mkdirSync(source, { recursive: true });
writeFileSync(join(source, 'hello.txt'), 'hi');
const processes = new Processes({ dataDir, isolation: 'local' }, { graceMs: 200 });
/** Stands in for the git part: a fresh copy each time, gone afterwards. */
const git = { async checkout() {
  const path = mkdtempSync(join(root, 'checkout '));
  cpSync(source, path, { recursive: true });
  checkouts.push(path);
  return { path, dispose: async () => { rmSync(path, { recursive: true, force: true, maxRetries: 5 }); } };
} };
const checks = new LocalChecks({ config: { dataDir }, git, processes, redact: redactor(['very-secret-value']), atOnce: 4 });
after(async () => { await checks.close(); await processes.stopAll(); rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

let n = 0;
const project = (setup: Project['setup'] = null) => ({ setup }) as Project;
const run = async (command: string, o: { timeoutSec?: number; setup?: Project['setup']; signal?: AbortSignal } = {}) => {
  let seen = '';
  const logId = `log_${++n}`, r = await checks.run(project(o.setup), { command, timeoutSec: o.timeoutSec ?? 30 }, 'abc', { signal: o.signal ?? new AbortController().signal, logId, onOutput: (t) => { seen += t; } });
  return { ...r, seen, log: () => checks.log(logId) };
};
const setup = (command: string, more: Partial<NonNullable<Project['setup']>> = {}): Project['setup'] => ({ command, approvedBy: 'mem_1', timeoutSec: 60, ...more });

/** The system can still list a program for a moment after it was ended, until somebody takes note of it. */
async function gone(file: string): Promise<void> {
  const pid = Number(readFileSync(file, 'utf8')), end = Date.now() + 2000;
  while (alive(pid) && Date.now() < end) await new Promise((done) => setTimeout(done, 10));
  assert.equal(alive(pid), false, file);
}

test('a command passes or fails by its exit code, in the checkout', async () => {
  const good = await run('cat hello.txt && echo " there"');
  assert.deepEqual([good.status, good.exitCode, good.tail], ['pass', 0, 'hi there']);
  assert.equal(good.seen, '$ cat hello.txt && echo " there"\nhi there\n');
  assert.equal((await good.log()).text, good.seen);
  const bad = await run('echo one; echo two >&2; echo three; exit 3');
  assert.deepEqual([bad.status, bad.exitCode, bad.tail], ['fail', 3, 'one\ntwo\nthree'], 'errors stay in the order they were written');
  await checks.settled();
  assert.ok(checkouts.every((c) => !existsSync(c)), 'every checkout is gone');
});

test('quotes and signs mean what they mean in a shell', async () => {
  const r = await run(`node -e "console.log(JSON.stringify(process.argv.slice(1)))" "a b" 'c"d' '$HOME' \\\\x 'é' && echo "x|y" | sed 's/|/ or /'`);
  assert.equal(r.tail, `["a b","c\\"d","$HOME","\\\\x","é"]\nx or y`);
});

test("the server's environment stays on the server", async () => {
  process.env.CREWLINE_SECRET_TEST = 'x'; process.env.GITHUB_TOKEN ??= 'y';
  const r = await run('env');
  delete process.env.CREWLINE_SECRET_TEST; if (process.env.GITHUB_TOKEN === 'y') delete process.env.GITHUB_TOKEN;
  const names = (await r.log()).text.split('\n').map((l) => l.split('=')[0]!);
  assert.ok(names.includes('CI') && names.includes('PATH') && names.includes('HOME'));
  assert.deepEqual(names.filter((x) => /TOKEN|SECRET|API_KEY|CREWLINE_(?!LAUNCH)/.test(x)), []);
});

test('a check has a temporary folder of its own, and /tmp is there too', async () => {
  const r = await run(`node -p "require('os').tmpdir()" && [ -d /tmp ] && echo there`);
  assert.match(r.tail, /^\S.*[\\/]crewline-check-\w+\nthere$/);
});

test('something missing is an error, not a failure of the work', async () => {
  const r = await run('crewline-no-such-program --now');
  assert.equal(r.status, 'error');
  assert.match(r.tail, /A program this check needs isn't there[^]*crewline-no-such-program/);
  assert.equal((await run('echo "page not found"; exit 1')).status, 'fail', 'words alone prove nothing');
  assert.equal((await run('echo "ENOSPC: no space left on device, write"; exit 1')).status, 'error');
});

test('a check that takes too long is ended, with everything it started', async () => {
  const file = join(root, 'pid');
  const r = await run(`node -e "require('child_process').spawn(process.execPath,['-e','require(\\'fs\\').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1e3)',process.argv[1]],{stdio:'inherit'})" "${file.replaceAll('\\', '/')}"; sleep 120`, { timeoutSec: 1 });
  assert.equal(r.status, 'timeout');
  assert.match(r.tail, /longer than 1 second,/);
  assert.ok(r.ms >= 900 && r.ms < 100_000, `${r.ms} ms`);
  await gone(file);
});

test('what a check starts in the background does not outlive it', async () => {
  const file = join(root, 'left').replaceAll('\\', '/'), stay = (name: string) => `node -e "require('fs').writeFileSync('${file}${name}',String(process.pid));setInterval(()=>{},1e3)"`;
  const r = await run(`${stay('1')} & (${stay('2')} > /dev/null 2>&1 &) ; while [ ! -s '${file}1' ] || [ ! -s '${file}2' ]; do sleep 0.1; done; echo done`);
  assert.deepEqual([r.status, r.tail], ['pass', 'done']);
  for (const name of ['1', '2']) await gone(file + name);
});

test('a stopped check ends at once and is nobody\'s failure', async () => {
  const stop = new AbortController(), began = Date.now();
  setTimeout(() => stop.abort(), 1200);
  const r = await run('npm exec -- node -e "setTimeout(() => {}, 120000)"; sleep 120', { signal: stop.signal });
  assert.deepEqual([r.status, r.exitCode], ['error', null]);
  assert.match(r.tail, /stopped/);
  assert.ok(Date.now() - began < 100_000);
  assert.equal((await run('echo x', { signal: stop.signal })).status, 'error');
});

test('secrets never reach the log, the tail or the screen', async () => {
  const r = await run(`printf 'very-sec'; sleep 0.2; printf 'ret-value\\n'; exit 1`);
  for (const text of [r.tail, r.seen, (await r.log()).text]) assert.match(text, /^\[hidden\]$/m);
});

test('very long output keeps its start and its end', async () => {
  const r = await run(`node -e "for (let i = 0; i < 90000; i++) console.log('line ' + i + ' ' + 'x'.repeat(60))"`);
  assert.equal(r.status, 'pass');
  assert.match(r.tail, /line 89999/);
  const { text, truncated } = await r.log();
  assert.equal(truncated, true);
  assert.ok(text.length < 2.3 * 1024 * 1024 && text.includes('line 5 ') && text.includes('line 89999 '));
  assert.match(text, /Crewline left out [\d.]+ MB here/);
  await assert.rejects(checks.log('../secret'), /no longer here/);
  const logs = join(dataDir, 'logs', 'checks'), before = readdirSync(logs).length;
  await forgetLogs(logs, 30);
  assert.equal(readdirSync(logs).length, before);
  await forgetLogs(logs, 30, Date.now() + 31 * 86_400_000);
  assert.equal(readdirSync(logs).length, 0);
});

test('the setup runs first, and when it can not, the check says why', async () => {
  const good = await run('cat made.txt', { setup: setup('echo ready > made.txt; echo noise') });
  assert.deepEqual([good.status, good.tail], ['pass', 'ready']);
  assert.match(good.seen, /^\$ echo ready[^]*noise\n\$ cat made/);
  const bad = await run('echo never', { setup: setup('echo "Error: broken lockfile"; exit 4') });
  assert.deepEqual([bad.status, bad.exitCode], ['error', 4]);
  assert.match(bad.tail, /The setup didn't work[^]*broken lockfile/);
  assert.doesNotMatch(bad.seen, /never/);
  assert.match((await run('echo x', { setup: setup('sleep 30', { timeoutSec: 1 }) })).tail, /setup took longer than 1 second,/);
  assert.match((await run('echo x', { setup: setup('echo y', { approvedBy: null }) })).tail, /hasn't been approved/);
});

test('without bash, Windows uses cmd and leaves the command as it was written', { skip: process.platform !== 'win32' }, async () => {
  const sh = shellCommand('echo "a & b" && exit 5', process.env, null);
  const child = processes.start({ file: sh.file, args: sh.args, verbatim: sh.verbatim, cwd: root, env: baseEnv(root), noInput: true });
  let out = ''; child.stdout.on('data', (d) => { out += String(d); });
  assert.equal((await child.exited).code, 5);
  assert.equal(out.trim(), '"a & b"');
  assert.doesNotMatch(gitBash() ?? '', /System32/i);
});

test('the digest shows the first trouble and the end, and skips the noise between', () => {
  const d = new Digest();
  for (let i = 0; i < 500; i++) d.add(i === 100 ? 'not ok 100 - adds up\n  expected 4\n  received 5\n' : `ok ${i} - fine, 0 errors\n`);
  d.add('10%\r50%\r100%\n\u001b[31m# fail 1\u001b[0m\n# to');
  d.add('tal 500');
  const text = d.text(true);
  assert.match(text, /^not ok 100 - adds up\n  expected 4\n  received 5\n/);
  assert.match(text, /\n100%\n# fail 1\n# total 500$/);
  assert.doesNotMatch(text, /ok 250|50%/);
  assert.ok(text.length < 6100);
  const big = new Digest();
  for (let i = 0; i < 300; i++) big.add(`Error ${i} ${'y'.repeat(3000)}\n`);
  assert.ok(big.text(true).length <= 6100);
});

test('only so many run at once, in the order they came', async () => {
  const slots = new Slots(1), signal = new AbortController().signal, order: number[] = [];
  const first = (await slots.take(signal))!, stop = new AbortController();
  const second = slots.take(stop.signal), third = slots.take(signal).then((free) => { order.push(3); free!(); });
  stop.abort();
  assert.equal(await second, null);
  assert.deepEqual(order, []);
  first(); first();
  await third;
  assert.deepEqual(order, [3]);
});

// ---- installed packages

const PLAIN = { name: 'shop', version: '1.0.0', dependencies: { tiny: 'file:tiny' } };
/** A project with a package of its own, so that installing it needs no network. */
function npmProject(dir: string, over: Record<string, unknown> = {}): void {
  const write = (file: string, data: unknown) => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data)); };
  write('package.json', { ...PLAIN, dependencies: undefined, workspaces: ['packages/*'], ...over });
  write('packages/tiny/package.json', { name: 'tiny', version: '1.0.0', main: 'index.js', bin: { tiny: 'cli.js' } });
  write('packages/tiny/index.js', 'module.exports = 41;');
  write('packages/tiny/cli.js', '#!/usr/bin/env node\nconsole.log(require("./index.js"));');
  write('package-lock.json', { name: 'shop', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {
    '': { name: 'shop', version: '1.0.0', workspaces: ['packages/*'] }, 'node_modules/tiny': { resolved: 'packages/tiny', link: true }, 'packages/tiny': { version: '1.0.0', bin: { tiny: 'cli.js' } } } });
}

test('an install is only reused when nothing else could have changed it', async () => {
  const env = baseEnv(root), key = async (change: (dir: string) => void, command = 'npm ci') => {
    const dir = mkdtempSync(join(root, 'recipe '));
    npmProject(dir); change(dir);
    return (await recipeFor(dir, command, env))?.key ?? null;
  };
  const plain = await key(() => {});
  assert.ok(plain);
  assert.equal(await key((d) => writeFileSync(join(d, 'src.js'), 'anything')), plain, 'code is not part of it');
  assert.equal(await key((d) => writeFileSync(join(d, 'packages/tiny/index.js'), 'other')), plain);
  for (const change of [(d: string) => writeFileSync(join(d, '.npmrc'), 'save-exact=true\n'), (d: string) => writeFileSync(join(d, 'packages/tiny/cli.js'), 'other'), (d: string) => npmProject(d, { version: '1.0.1' })]) {
    const other = await key(change);
    assert.ok(other && other !== plain);
  }
  assert.equal(await key(() => {}, 'npm ci --no-audit') === plain, false);
  for (const change of [(d: string) => npmProject(d, { scripts: { postinstall: 'node evil.js' } }), (d: string) => writeFileSync(join(d, 'binding.gyp'), '{}'), (d: string) => writeFileSync(join(d, '.npmrc'), 'script-shell=./evil.sh'),
    (d: string) => rmSync(join(d, 'package-lock.json')), (d: string) => mkdirSync(join(d, 'node_modules'))]) assert.equal(await key(change), null, String(change));
  assert.ok(await key((d) => npmProject(d, { scripts: { prepare: 'husky' } })));
  for (const command of ['npm install', 'npm ci && node x.js', 'npm ci; true', 'pnpm install', 'npm ci --script-shell=x']) assert.equal(await key(() => {}, command), null, command);
});

test('installed packages are kept, and a check can not spoil them for the next one', { timeout: 180_000 }, async () => {
  rmSync(source, { recursive: true, force: true });
  npmProject(source);
  const use = `node -e "const fs=require('fs');console.log(require('tiny'), fs.existsSync('node_modules/spoiled'), fs.realpathSync('node_modules/tiny')===fs.realpathSync('packages/tiny'));fs.writeFileSync('node_modules/spoiled','x')"`;
  const [a, b] = await Promise.all([run(use, { setup: setup('npm ci') }), run(use, { setup: setup('npm ci') })]);
  assert.deepEqual([a.status, a.tail, b.status, b.tail], ['pass', '41 false true', 'pass', '41 false true'], a.tail + b.tail);
  assert.doesNotMatch(a.seen + b.seen, /in this checkout/);
  await checks.settled();
  const kept = join(dataDir, 'cache', 'packages'), keys = readdirSync(kept);
  assert.equal(keys.length, 1);
  assert.ok(existsSync(join(kept, keys[0]!, 'spare')));
  for (let i = 0; i < 2; i++) {
    const c = await run(use, { setup: setup('npm ci') });
    assert.equal(c.tail, '41 false true');
    assert.match(c.seen, /used the packages from last time/);
  }
  const bin = await run('npx --no-install tiny', { setup: setup('npm ci') });
  assert.deepEqual([bin.status, bin.tail], ['pass', '41']);
});
