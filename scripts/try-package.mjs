// Packs the built package, installs it the way a person would, in a new folder with a space in its name, and uses it.
// npm run try-package [-- a .tgz that is already there]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url))), pack = join(root, 'packages', 'crewline');
const place = mkdtempSync(join(tmpdir(), 'crewline try ')), app = join(place, 'my app'), data = join(place, 'my data'), started = [];
// The npm that is running this. Its command file on Windows can only be started through a shell, which would trip over the space.
const cli = process.env.npm_execpath ?? assert.fail('Start this with npm run try-package.');
const npm = (args, cwd) => execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const did = (what) => console.log(`ok  ${what}`);

/** Starts the installed program. Settles when it has said `until`, or when it ends. */
function crewline(args, until) {
  const child = spawn(process.execPath, [join(app, 'node_modules', 'crewline-ai', 'bin', 'crewline.cjs'), ...args], { cwd: app, env: { ...process.env, CI: '1' }, windowsHide: true });
  started.push(child);
  let out = '';
  return new Promise((done, fail) => {
    const late = setTimeout(() => fail(new Error(`crewline ${args.join(' ')} took too long. It said:\n${out}`)), 90_000);
    const end = (code) => { clearTimeout(late); done({ out, code, child }); };
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; if (until?.test(out)) end(null); });
    child.on('close', end);
  });
}
async function stop(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
  const gone = new Promise((done) => child.once('exit', done));
  child.kill(signal);
  return gone;
}
async function enter(out) {
  const [, url, secret] = /(http:\/\/127\.0\.0\.1:\d+)\/#link=(\S+)/.exec(out) ?? assert.fail(`There is no sign-in link in:\n${out}`);
  const res = await fetch(`${url}/auth/link`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ secret }) });
  assert.equal(res.status, 200);
  return { url, headers: { cookie: res.headers.get('set-cookie').split(';')[0], 'crewline-key': res.headers.get('crewline-key') } };
}

try {
  const tarball = process.argv[2] ? resolve(process.argv[2]) : join(place, JSON.parse(npm(['pack', '--json', '--pack-destination', place], pack))[0].filename);
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{ "private": true }\n');
  npm(['install', '--offline', '--no-audit', '--no-fund', tarball], app);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(app, 'package-lock.json'), 'utf8')).packages).filter(Boolean), ['node_modules/crewline-ai']);
  assert.ok(existsSync(join(app, 'node_modules', '.bin', process.platform === 'win32' ? 'crewline.cmd' : 'crewline')));
  did('installs without a network and without any other package');

  const { version } = JSON.parse(readFileSync(join(pack, 'package.json'), 'utf8'));
  assert.equal((await crewline(['version'])).out.trim(), version);
  assert.match((await crewline(['help'])).out, /crewline demo/);
  const doctor = JSON.parse((await crewline(['doctor', '--json', '--data', data])).out);
  assert.equal(doctor.version, version);
  assert.ok(doctor.items.some((i) => i.id === 'git' && i.state === 'ok'), JSON.stringify(doctor.items));
  did('version, help and doctor');

  const args = ['demo', '--no-open', '--speed', '1000', '--data', data];
  const first = await crewline(args, /Ctrl\+C/), { url, headers } = await enter(first.out);
  const page = await (await fetch(url)).text(), script = /src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1];
  assert.ok(script && (await fetch(url + script)).status === 200, 'the interface is there');
  assert.equal(readFileSync(join(data, 'demo-project', '.gitignore'), 'utf8').length > 0, true);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: join(data, 'demo-project'), encoding: 'utf8' }), '');
  did('the demo starts, serves the interface and has its sample project');

  // Engines that can't call an address themselves are given this small program, so it has to be in the package too.
  const bridge = spawn(process.execPath, [join(app, 'node_modules', 'crewline-ai', 'dist', 'bridge.mjs')], { env: { ...process.env, CREWLINE_URL: `${url}/agent/mcp`, CREWLINE_TOKEN: 'none' }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  started.push(bridge);
  bridge.stdin.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  assert.match(await new Promise((done) => { let said = ''; bridge.stdout.on('data', (d) => { said += d; }).on('end', () => done(said)); }), /This run is over/);
  did('the way in for agents answers');

  const hint = /^npx crewline-ai (link .*)$/m.exec(first.out)?.[1] ?? assert.fail(`The command for a new link doesn't fit how this was started:\n${first.out}`);
  assert.ok(hint.includes(data));
  await enter((await crewline(['link', '--demo', '--data', data])).out);
  const copy = join(place, 'a copy.db');
  assert.equal((await crewline(['backup', copy, '--data', data])).code, 0);
  assert.equal(readFileSync(copy).subarray(0, 15).toString(), 'SQLite format 3');
  did('a new link and a backup while it runs');

  // Windows has no signal to ask nicely with, so there this is the same as pulling the plug.
  const code = await stop(first.child, 'SIGTERM');
  if (process.platform !== 'win32') assert.equal(code, 0);
  const second = await crewline(args, /Ctrl\+C/), again = await enter(second.out);
  assert.equal((await fetch(`${again.url}/api/me`, { headers })).status, 200);
  await stop(second.child, 'SIGTERM');
  did('stops, starts again and still knows who you are');

  const real = await crewline(['start', '--no-open', '--port', '0', '--data', join(place, 'real')], /Ctrl\+C/);
  await enter(real.out);
  await stop(real.child, 'SIGTERM');
  did('starts for real work in an empty folder');
} finally {
  for (const child of started) await stop(child, 'SIGKILL');
  rmSync(place, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
