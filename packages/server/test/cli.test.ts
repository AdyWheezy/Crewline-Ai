import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { Doctor } from '@crewline/protocol';
import { hasScreen } from '../src/cli/browser.ts';
import { commandFor, programName, quoted } from '../src/cli/program.ts';
import { ConfigError, loadConfig, type LoadedConfig } from '../src/config.ts';
import { HELP, OPTIONS, printDoctor, readLine } from '../src/main.ts';
import { ROOT, crewline, enter, folder, kill, typed } from './programKit.ts';

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
const TABLE = read('docs/configuration.md').split('## Flags and variables')[1]!.split('\n## ')[0]!;
type Flag = keyof typeof OPTIONS;
type Line = ReturnType<typeof readLine>;

/** What each option does. The type makes sure that none is left out. `env` is the variable that does the same. */
const DOES: Record<Flag, { give?: string; env?: [string, string]; config?: Partial<LoadedConfig>; line?: Partial<Line> }> = {
  port: { give: '5000', env: ['PORT', '5000'], config: { port: 5000, portChosen: true } },
  host: { give: '0.0.0.0', env: ['HOST', '0.0.0.0'], config: { host: '0.0.0.0' } },
  data: { give: 'some where', env: ['DATA_DIR', 'some where'], config: { dataDir: resolve('some where') } },
  origin: { give: 'https://crewline.example.com', env: ['ORIGINS', 'https://crewline.example.com'], config: { origins: ['https://crewline.example.com'], portChosen: true } },
  isolation: { give: 'container', env: ['ISOLATION', 'container'], config: { isolation: 'container' } },
  team: { env: ['EDITION', 'team'], config: { edition: 'team' } },
  'trust-proxy': { env: ['TRUST_PROXY', 'true'], config: { trustProxy: true } },
  demo: { env: ['DEMO', 'true'], config: { demo: true, dataDir: join(homedir(), '.crewline-demo') } },
  'demo-speed': { give: '4', env: ['DEMO_SPEED', '4'], config: { demoSpeed: 4 } },
  speed: { give: '4', config: { demoSpeed: 4 } },
  reset: { line: { reset: true } },
  'no-open': { line: { open: false } },
  json: { line: { json: true } },
  check: { line: { check: true } },
  help: { line: { command: 'help' } },
  version: { line: { command: 'version' } },
};
const has = (got: object, want: object, why: string): void => { for (const [k, v] of Object.entries(want)) assert.deepEqual((got as Record<string, unknown>)[k], v, `${why}: ${k}`); };

test('every option in the documentation exists, and every one that exists is in it', () => {
  assert.deepEqual([...new Set(TABLE.match(/--[a-z][a-z-]*/g))].sort(), Object.keys(OPTIONS).map((o) => `--${o}`).sort());
  const named = new Set([...TABLE.matchAll(/CREWLINE_([A-Z_]+)/g)].map((m) => m[1]));
  for (const { env } of Object.values(DOES)) if (env) assert.ok(named.has(env[0]), env[0]);
  // These three are said in another way there: as a command, and by the shorter name.
  for (const o of Object.keys(OPTIONS)) if (!['help', 'version', 'demo-speed'].includes(o)) assert.ok(HELP.includes(`--${o}`), `help says nothing about --${o}`);
  for (const [, command] of read('docs/configuration.md').matchAll(/^\| `crewline (\w+)/gm)) assert.equal(readLine([command!]).command, command);
});

for (const [name, { give, env, config, line }] of Object.entries(DOES)) test(`--${name} does what the documentation says`, () => {
  const ways = give === undefined ? [[`--${name}`]] : [[`--${name}`, give], [`--${name}=${give}`]], usual = loadConfig({ env: {} });
  for (const way of ways) for (const around of [[...way], ['start', ...way], [...way, 'start']]) {
    const got = readLine(around), why = around.join(' ');
    if (line) has(got, line, why); else assert.equal(got.command, 'start', why);
    if (config) { has(loadConfig({ argv: got.argv, env: {} }), config, why); assert.notDeepEqual({ ...usual, ...config }, usual, 'and that is not how it is anyway'); }
  }
  if (env) has(loadConfig({ env: { [`CREWLINE_${env[0]}`]: env[1] } }), config!, env[0]);
});

test('options can be anywhere, and more than one origin can be given', () => {
  const got = readLine(['demo', '--speed', '4', '--no-open', '--reset']);
  assert.deepEqual(got, { command: 'demo', words: [], argv: ['demo', '--demo-speed', '4'], open: false, json: false, reset: true, check: false });
  assert.deepEqual(readLine(['backup', 'a b.db', '--data', 'demo']), { command: 'backup', words: ['a b.db'], argv: ['--data', 'demo'], open: true, json: false, reset: false, check: false });
  assert.deepEqual(loadConfig({ argv: readLine(['--origin', 'https://a.example', '--origin', 'https://b.example']).argv, env: {} }).origins, ['https://a.example', 'https://b.example']);
  assert.equal(loadConfig({ argv: readLine(['--data=-odd']).argv, env: {} }).dataDir, resolve('-odd'));
  assert.deepEqual([readLine(['-h']).command, readLine(['-v']).command, readLine(['strat', '--help']).command], ['help', 'version', 'help']);
});

test('a mistake is named, and the answer says what would be right', () => {
  const says = (line: string[], words: RegExp) => assert.throws(() => loadConfig({ argv: readLine(line).argv, env: {} }), (e) => e instanceof ConfigError && words.test(e.message) && !e.message.includes('\n'), line.join(' '));
  const all = new RegExp(`the option --prot\\. It knows ${Object.keys(OPTIONS).map((o) => `--${o}`).join(', ')}\\.$`);
  for (const line of [['--prot', '3'], ['start', '--prot', '3'], ['--prot=3'], ['doctor', '--prot', '3']]) says(line, all);
  says(['-x'], /the option -x\./);
  for (const o of Object.keys(OPTIONS) as Flag[]) {
    if (OPTIONS[o].type === 'string') for (const line of [[`--${o}`], [`--${o}`, '--team']]) says(line, new RegExp(`^--${o} needs a value, for example --${o} \\S+\\.$`));
    else says([`--${o}=3`], new RegExp(`^--${o} doesn't take a value\\.$`));
  }
  says(['strat'], /doesn't know "strat"/);
  says(['constructor'], /doesn't know "constructor"/);
  says(['start', 'doctor'], /what to do with "doctor" after "start"/);
  says(['backup', 'my', 'copy.db'], /"copy\.db" after "backup"\. Put quotes/);
  says(['--isolation', 'none'], /local, user or container/);
});

test('npm start takes the same words as the command', () => {
  const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  const npm = (script: string, ...more: string[]) => readLine([...scripts[script]!.split('crewline.cjs')[1]!.trim().split(' ').filter(Boolean), ...more]);
  assert.equal(npm('start').command, 'start');
  assert.equal(npm('start', 'doctor', '--json').command, 'doctor');
  assert.deepEqual([npm('demo', '--reset').command, npm('demo', '--reset').reset], ['demo', true]);
});

test('commands are printed the way this Crewline was started', () => {
  const at = folder(), local = join(at, 'mine'), machine = join(at, 'lib'), source = join(at, 'source');
  for (const d of [local, join(source, 'packages', 'server', 'src')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(local, 'package.json'), '{}');
  const main = join(source, 'packages', 'server', 'src', 'main.ts');
  writeFileSync(main, '');
  const bin = (root: string) => join(root, 'node_modules', 'crewline-ai', 'bin', 'crewline.cjs');
  assert.equal(programName(bin(machine), {}, at), 'crewline', 'installed for the whole computer');
  assert.equal(programName('/usr/local/bin/crewline', {}, at), 'crewline');
  assert.equal(programName(bin(local), {}, at), 'npx crewline-ai', 'installed in one project, or by npx');
  assert.equal(programName(join(local, 'node_modules', '.bin', 'crewline'), {}, at), 'npx crewline-ai');
  assert.equal(programName(main, { npm_lifecycle_event: 'start' }, source), 'npm start --');
  assert.equal(programName(join(source, 'packages', 'crewline', 'bin', 'crewline.cjs'), { npm_lifecycle_event: 'start' }, source), 'npm start --');
  assert.equal(programName(main, {}, source), 'node packages/server/src/main.ts');
  assert.equal(programName(join(source, 'packages', 'crewline', 'bin', 'crewline.cjs'), {}, source), 'node packages/crewline/bin/crewline.cjs');

  const usual = { dataDir: join(homedir(), '.crewline'), demo: false }, demo = { dataDir: join(homedir(), '.crewline-demo'), demo: true };
  assert.equal(commandFor(usual, 'link'), 'crewline link');
  assert.equal(commandFor({ ...demo, program: 'npm start --' }, 'link'), 'npm start -- link --demo');
  assert.equal(commandFor({ ...usual, dataDir: '/srv/crew' }, 'link'), 'crewline link --data /srv/crew');
  assert.equal(commandFor({ ...usual, dataDir: '/srv/crew' }, 'link', false), 'crewline link', 'for strangers');
  assert.deepEqual([quoted('C:\\a b', 'win32'), quoted("/it's $HOME", 'linux')], ['"C:\\a b"', `'/it'\\''s $HOME'`]);
});

test('the command it prints for a new link works when it is copied', async () => {
  const data = folder(), { out } = await crewline(['--demo', '--port', '0', '--data', data], /Ctrl\+C/);
  const again = await typed(/^.* link .*$/m.exec(out)![0]);
  assert.equal(again.code, 0, again.out);
  const { status, url, headers } = await enter(again.out);
  assert.equal(status, 200);
  assert.equal((await fetch(`${url}/api/me`, { headers: { cookie: headers.cookie } })).status, 401, 'the cookie alone is not enough');
  const refused = (await (await fetch(`${url}/api/me`)).json()) as { getLink: string };
  assert.ok(out.includes(refused.getLink), 'the page shows the same command');
});

test('behind a proxy it says where it listens, and never moves', async () => {
  const origin = 'https://crewline.example.com', { out } = await crewline(['--team', '--origin', origin, '--port', '0', '--data', folder()], /Ctrl\+C/);
  assert.match(out, /Running at https:\/\/crewline\.example\.com\n/);
  const local = /listens at (http:\/\/127\.0\.0\.1:\d+)\./.exec(out)?.[1];
  assert.equal((await fetch(`${local}/health`)).status, 200);
  assert.match(out, /https:\/\/crewline\.example\.com\/#setup=\w{4}-/);
  const taken = await crewline(['--team', '--origin', origin, '--data', folder()], undefined, { CREWLINE_PORT: new URL(local!).port });
  assert.equal(taken.code, 1);
  assert.match(taken.out, /is already in use, and https:\/\/crewline\.example\.com leads to it/);
});

test('--reset starts the demo again from nothing, and never touches real work', async () => {
  const data = folder(), args = ['demo', '--port', '0', '--data', data], first = await crewline(args, /Ctrl\+C/), { headers } = await enter(first.out);
  writeFileSync(join(data, 'left-behind.txt'), '');
  await kill(first.child);
  const second = await crewline([...args, '--reset'], /Ctrl\+C/), { url } = await enter(second.out);
  assert.ok(!existsSync(join(data, 'left-behind.txt')));
  assert.equal((await fetch(`${url}/api/me`, { headers })).status, 401);
  const real = folder();
  writeFileSync(join(real, 'mine.txt'), '');
  const no = await crewline(['--reset', '--data', real]);
  assert.equal(no.code, 1);
  assert.match(no.out, /Only the demo can be reset, with: .* demo --reset/);
  assert.ok(existsSync(join(real, 'mine.txt')));
});

test('doctor --json is for programs, and everything else is for people', async () => {
  // With no programs to find there are no engines to start, so this is quick wherever it runs.
  const { out } = await crewline(['doctor', '--json', '--data', folder()], undefined, { PATH: '', Path: '' }), doctor = JSON.parse(out) as Doctor & { version: string };
  assert.equal(doctor.version, loadConfig({ env: {} }).version);
  assert.ok(doctor.items.some((i) => i.id === 'git' && i.state === 'problem'));
  assert.match(printDoctor({ ok: false, items: [{ id: 'git', label: 'Git', state: 'problem', detail: 'Not found', fix: 'Install it' }] }), /problem {2}Git {2}Not found\n.*Install it/);
  const wrong = await crewline(['--colour']);
  assert.equal(wrong.code, 1);
  assert.doesNotMatch(wrong.out, /\n\s+at /, 'a mistake gets a sentence, not a stack');
  assert.equal(hasScreen({}, 'linux'), false);
});
