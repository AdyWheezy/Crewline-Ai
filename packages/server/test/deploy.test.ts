import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url)), places: string[] = [];
after(() => { for (const p of places) rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** Git for Windows brings a shell along, but not on the path. */
const shell = process.platform === 'win32' ? [join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..', 'bin', 'sh.exe')].find(existsSync) : 'sh';

/**
 * Stands in for Docker. It writes down what it was told, runs what would run inside the container in an ordinary folder, and answers that Crewline is
 * healthy unless the code it was last built from says otherwise. What Docker itself does is tried in CI, with the real one.
 */
const DOCKER = `#!/bin/sh
echo "$*" >> "$FAKE/calls"
last() { for a in "$@"; do l=$a; done; printf '%s' "$l"; }
run() { line=$(last "$@" | sed "s#/data#$FAKE/data#g; s#/tmp/copy#$FAKE/tmp#g; s#crewline backup#sh $FAKE/backup.sh#g"); sh -c "$line"; }
case "$*" in
  "compose version"*|info*) ;;
  *" crewline link"*) echo "http://127.0.0.1:4747/#link=abc" ;;
  *" ps -q https"*) ;;
  "compose ps -q"*) echo box ;;
  "compose exec"*|"compose run"*) run "$@" ;;
  "compose up"*"--build"*|"compose build"*) grep -q nobuild program.txt && exit 1; cp program.txt "$FAKE/image"; echo "$BUILT_COMMIT $BUILT_BRANCH $BUILT_FROM" > "$FAKE/built"; case "$*" in *up*) cp "$FAKE/image" "$FAKE/box" ;; esac ;;
  "compose up"*) cp "$FAKE/image" "$FAKE/box"; grep -q nostart "$FAKE/box" && echo changed > "$FAKE/data/crewline.db" || true ;;
  "compose logs"*) echo "Open this to set it up:"; echo "https://crewline.example.com/#setup=abc" ;;
  "tag crewline crewline:before") cp "$FAKE/image" "$FAKE/before" ;;
  "tag crewline:before crewline") cp "$FAKE/before" "$FAKE/image" ;;
  inspect*) if grep -q nostart "$FAKE/box"; then echo "starting 3"; else echo "healthy 0"; fi ;;
esac
`;

function server() {
  const top = mkdtempSync(join(tmpdir(), 'crewline-deploy-')), home = join(top, 'published'), here = join(top, 'server'), fake = join(top, 'fake');
  places.push(top);
  for (const d of [home, fake, join(fake, 'data')]) mkdirSync(d);
  writeFileSync(join(fake, 'docker'), DOCKER, { mode: 0o755 });
  writeFileSync(join(fake, 'backup.sh'), 'cp "$FAKE/data/crewline.db" "$1"\n');
  writeFileSync(join(fake, 'data', 'crewline.db'), 'work'); writeFileSync(join(fake, 'data', 'secret.key'), 'key');
  git(home, 'init', '--quiet', '-b', 'main');
  cpSync(join(ROOT, 'deploy.sh'), join(home, 'deploy.sh')); cpSync(join(ROOT, 'compose.yaml'), join(home, 'compose.yaml'));
  const publish = (text: string): string => { writeFileSync(join(home, 'program.txt'), text); writeFileSync(join(home, '.gitignore'), '.env\n/backups/\n'); git(home, 'add', '-A'); git(home, 'commit', '--quiet', '-m', text); return git(home, 'rev-parse', 'HEAD'); };
  publish('one');
  git(top, 'clone', '--quiet', home, 'server');
  const slash = (p: string): string => (process.platform === 'win32' ? p.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`).replaceAll('\\', '/') : p);
  const sh = (...args: string[]) => {
    const r = spawnSync(shell!, ['deploy.sh', ...args], { cwd: here, encoding: 'utf8', windowsHide: true, input: '', env: { ...process.env, FAKE: slash(fake), DEPLOY_TRIES: '3', DEPLOY_WAIT: '0', PATH: `${fake}${delimiter}${process.env.PATH}` } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const read = (f: string): string => readFileSync(join(fake, f), 'utf8').trim(), env = (): Record<string, string> => Object.fromEntries(readFileSync(join(here, '.env'), 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2) as [string, string]));
  return { here, fake, home, publish, sh, read, env, head: () => git(here, 'rev-parse', 'HEAD') };
}
const options = { skip: shell ? false : 'there is no sh here' };

test('setting it up with a domain turns on https and team mode, and shows the setup link', options, () => {
  const s = server(), r = s.sh('--domain', 'https://Crewline.Example.com/', '--engines', 'claude codex');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#setup=abc/);
  assert.deepEqual(s.env(), { ENGINES: 'claude codex', CREWLINE_DOMAIN: 'crewline.example.com', CREWLINE_OWN_PROXY: '', COMPOSE_PROFILES: 'https', CREWLINE_ORIGINS: 'https://crewline.example.com', CREWLINE_EDITION: 'team', CREWLINE_TRUST_PROXY: 'true' });
  assert.match(s.read('built'), new RegExp(`^${s.head()} main `));
  // Changing one thing later keeps the rest, and what somebody added.
  writeFileSync(join(s.here, '.env'), `${readFileSync(join(s.here, '.env'), 'utf8')}TZ=Europe/Paris\n`);
  const own = s.sh('--proxy', 'work.example.com');
  assert.match(own.out, /Lead your proxy for https:\/\/work\.example\.com to 127\.0\.0\.1:4747/);
  assert.deepEqual([s.env().COMPOSE_PROFILES, s.env().CREWLINE_ORIGINS, s.env().CREWLINE_TRUST_PROXY], ['', 'https://work.example.com', 'true']);
  assert.equal(s.sh('--local').code, 0);
  assert.deepEqual([s.env().TZ, s.env().ENGINES, s.env().CREWLINE_ORIGINS, s.env().CREWLINE_EDITION], ['Europe/Paris', 'claude codex', '', 'solo']);
});

test('it says what is wrong with an answer before it builds anything', options, () => {
  const s = server();
  for (const [args, words] of [[['--domain', 'localhost'], /can get a certificate/], [['--domain', 'a.example;rm'], /can get a certificate/], [['--local', '--engines', 'other'], /not other/], [[], /Nobody is here to answer/], [['--wrong'], /doesn't know --wrong/]] as const) {
    const r = s.sh(...args);
    assert.equal(r.code, 1); assert.match(r.out, words);
  }
  assert.ok(!existsSync(join(s.fake, 'image')));
});

test('an update saves the data, builds, and changes over', options, () => {
  const s = server();
  s.sh('--local');
  assert.match(s.sh('update').out, /newest version/);
  const next = s.publish('two'), r = s.sh('update');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Done\. This is/);
  assert.deepEqual([s.head(), s.read('box'), s.read('built').split(' ')[0]], [next, 'two', next]);
  assert.equal(readdirSync(join(s.fake, 'data', 'backups')).length, 1);
});

test('a version that does not build, or does not start, leaves everything as it was', options, () => {
  const s = server();
  s.sh('--local');
  const before = s.head();
  s.publish('nobuild');
  const first = s.sh('update');
  assert.equal(first.code, 1); assert.match(first.out, /could not be built/);
  assert.deepEqual([s.head(), s.read('box')], [before, 'one']);
  s.publish('nostart');
  const second = s.sh('update');
  assert.equal(second.code, 1); assert.match(second.out, /runs as before the update/);
  assert.deepEqual([s.head(), s.read('box'), s.read('data/crewline.db')], [before, 'one', 'work'], second.out);
});

test('files changed by hand stop an update', options, () => {
  const s = server();
  s.sh('--local'); s.publish('two');
  writeFileSync(join(s.here, 'compose.yaml'), 'mine');
  const r = s.sh('update');
  assert.equal(r.code, 1); assert.match(r.out, /changed by hand/);
  assert.equal(readFileSync(join(s.here, 'compose.yaml'), 'utf8'), 'mine');
});

test('a copy of the data can be put back', options, () => {
  const s = server();
  s.sh('--local');
  const made = s.sh('backup'), [stamp] = readdirSync(join(s.here, 'backups'));
  assert.equal(made.code, 0, made.out);
  assert.deepEqual(readdirSync(join(s.here, 'backups', stamp!)).sort(), ['crewline.db', 'secret.key']);
  writeFileSync(join(s.fake, 'data', 'crewline.db'), 'later');
  const back = s.sh('restore', `backups/${stamp}`);
  assert.equal(back.code, 0, back.out);
  assert.equal(s.read('data/crewline.db'), 'work');
  const old = readdirSync(join(s.fake, 'data')).find((f) => f.startsWith('before-restore-'))!;
  assert.equal(s.read(`data/${old}/crewline.db`), 'later');
});
