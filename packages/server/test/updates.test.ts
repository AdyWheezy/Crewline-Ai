import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { putInPlace } from '../src/cli/switch.ts';
import { findInstall, publicAddress, Updates, type Built, type Install, type Ready } from '../src/updates.ts';
import { open } from './harness.ts';

const places: string[] = [];
after(() => { for (const p of places) rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Where Crewline is published, and somebody's clone of it that was built once. */
function world() {
  const top = mkdtempSync(join(tmpdir(), 'crewline updates ')), home = join(top, 'published'), root = join(top, 'mine'), dataDir = join(top, 'data'), pack = join(root, 'packages', 'crewline');
  places.push(top);
  mkdirSync(home); mkdirSync(dataDir);
  git(home, 'init', '--quiet', '-b', 'main');
  const publish = (title: string, files: Record<string, string>): string => {
    for (const [f, text] of Object.entries(files)) { mkdirSync(join(home, f, '..'), { recursive: true }); writeFileSync(join(home, f), text); }
    git(home, 'add', '-A'); git(home, 'commit', '--quiet', '-m', title);
    return git(home, 'rev-parse', 'HEAD');
  };
  const first = publish('First', { 'package.json': '{ "name": "crewline-workspace" }', 'program.txt': 'one', '.gitignore': 'dist/\n.dist-*/\n', 'packages/crewline/package.json': '{}' });
  git(top, 'clone', '--quiet', home, 'mine');
  mkdirSync(join(pack, 'dist')); writeFileSync(join(pack, 'dist', 'program.txt'), 'one');
  const built: Built = { commit: first, branch: 'main', from: null }, install: Install = { kind: 'source', root, built }, went: Ready[] = [], built_: string[] = [];
  const make = (more: Partial<ConstructorParameters<typeof Updates>[0]> = {}) => new Updates({
    config: { isolation: 'local', version: '2.0.0', dataDir, demo: false }, log: () => {}, install, restart: (r) => { went.push(r); },
    build: async (dir) => { built_.push(dir); const to = join(dir, 'packages', 'crewline', 'dist'); mkdirSync(to, { recursive: true }); cpSync(join(dir, 'program.txt'), join(to, 'program.txt')); }, ...more,
  });
  const runs = (): string => readFileSync(join(pack, 'dist', 'program.txt'), 'utf8');
  return { top, home, root, dataDir, pack, first, publish, make, went, tried: built_, runs };
}
const settled = async (u: Updates): Promise<void> => { for (let i = 0; i < 400 && u.status().state === 'building'; i++) await new Promise((r) => setTimeout(r, 25)); };

test('it says what is newer, and changes nothing by looking', async () => {
  const w = world(), u = w.make();
  assert.deepEqual([(await u.check()).behind, u.status().can], [0, false]);
  w.publish('Second', { 'program.txt': 'two' });
  const third = w.publish('Third', { 'program.txt': 'three' }), s = await u.check();
  assert.deepEqual([s.behind, s.changes.map((c) => c.title), s.newest?.commit, s.can, s.problem], [2, ['Third', 'Second'], third, true, null]);
  assert.deepEqual([git(w.root, 'rev-parse', 'HEAD'), w.runs(), w.tried.length], [w.first, 'one', 0]);
});

test('the new version is made beside the old one, and then takes its place with the data saved', async () => {
  const w = world(), u = w.make(), db = new DatabaseSync(join(w.dataDir, 'crewline.db'));
  db.exec("create table t (x); insert into t values ('before')"); db.close();
  const next = w.publish('Second', { 'program.txt': 'two' });
  await u.check();
  assert.equal(u.begin(next).state, 'building');
  assert.throws(() => u.begin(next), /already under way/);
  await settled(u);
  assert.deepEqual([w.went.length, w.runs(), git(w.root, 'rev-parse', 'HEAD'), existsSync(join(w.dataDir, 'update'))], [1, 'one', next, false], 'what runs is untouched until the switch');
  assert.equal(git(w.root, 'worktree', 'list').split('\n').length, 1);

  const place = await putInPlace({ dataDir: w.dataDir }, w.went[0]!);
  assert.equal(w.runs(), 'two');
  // The new one changes the data, and then doesn't start.
  const changed = new DatabaseSync(join(w.dataDir, 'crewline.db')); changed.exec("update t set x = 'after'"); changed.close();
  await place.goBack();
  const back = new DatabaseSync(join(w.dataDir, 'crewline.db'));
  assert.deepEqual([w.runs(), git(w.root, 'rev-parse', 'HEAD'), { ...back.prepare('select x from t').get() }], ['one', w.first, { x: 'before' }]);
  back.close();
  assert.equal(readdirSync(join(w.dataDir, 'backups')).length, 1);
  assert.ok(existsSync(join(w.dataDir, 'crewline.db.not-used')), 'what the new one wrote is kept too');
});

test('a version that can not be built leaves everything as it was, and says why', async () => {
  const w = world(), u = w.make({ build: async () => { throw new Error('a tool is missing'); } }), next = w.publish('Broken', { 'program.txt': 'two' });
  await u.check(); u.begin(next); await settled(u);
  const s = u.status();
  assert.deepEqual([s.state, s.detail, w.went.length, w.runs(), git(w.root, 'rev-parse', 'HEAD')], ['idle', 'a tool is missing', 0, 'one', w.first]);
  assert.match(s.problem!, /did not work/);
  assert.deepEqual([existsSync(join(w.dataDir, 'update')), existsSync(join(w.pack, '.dist-next'))], [false, false]);
});

test('work of somebody’s own in the folder is never touched', async () => {
  const w = world(), u = w.make(), next = w.publish('Second', { 'program.txt': 'two' });
  writeFileSync(join(w.root, 'program.txt'), 'mine');
  assert.match((await u.check()).problem!, /changed by hand/);
  assert.throws(() => u.begin(next), /changed by hand/);
  git(w.root, 'commit', '--quiet', '-am', 'Mine');
  assert.match((await u.check()).problem!, /commits of its own/);
  git(w.root, 'checkout', '--quiet', '--detach');
  assert.match((await u.check()).problem!, /doesn't follow a branch/);
  assert.equal(readFileSync(join(w.root, 'program.txt'), 'utf8'), 'mine');
});

test('only the version that was shown is installed', async () => {
  const w = world(), u = w.make(), shown = w.publish('Second', { 'program.txt': 'two' });
  await u.check();
  const later = w.publish('Third', { 'program.txt': 'three' });
  assert.throws(() => u.begin(later), /Look again/);
  u.begin(shown); await settled(u);
  assert.equal(git(w.root, 'rev-parse', 'HEAD'), shown);
});

test('when GitHub can’t be reached it says so', async () => {
  const w = world(), u = w.make();
  rmSync(w.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const s = await u.check();
  assert.match(s.problem!, /could not reach/); assert.equal(s.can, false);
});

test('a container and a package say how it is done from outside', async () => {
  const w = world(), built: Built = { commit: w.first, branch: 'main', from: null };
  const box = w.make({ install: { kind: 'container', root: null, built } }), s = await box.check();
  assert.deepEqual([s.kind, s.can, s.command], ['container', false, 'sh deploy.sh update']);
  assert.match(s.problem!, /does not know/);
  assert.equal(w.make({ install: { kind: 'package', root: null, built } }).status().command, null);
  assert.equal(findInstall({ isolation: 'container' }).kind, 'container');
  assert.equal(findInstall({ isolation: 'local' }, w.top).kind, 'package');
  assert.equal(findInstall({ isolation: 'local' }, join(w.pack, 'dist')).kind, 'source');
});

test('an address is shown without what opens it', () => {
  assert.equal(publicAddress('https://robin:secret@github.com/a/b.git'), 'https://github.com/a/b.git');
  assert.equal(publicAddress('git@github.com:a/b.git'), 'https://github.com/a/b.git');
  assert.equal(publicAddress('ssh://git@github.com/a/b.git'), 'https://github.com/a/b.git');
});

test('only the owner can replace the program, and it is written down', async () => {
  const w = world(), updates = w.make(), s = await open({}, { updates: { status: () => updates.status(), check: () => updates.check(), begin: (c: string) => updates.begin(c) } as never }), owner = s.person('owner'), admin = s.person('admin'), member = s.person('member');
  try {
    const next = w.publish('Second', { 'program.txt': 'two' });
    assert.equal((await s.call('system.checkUpdates', {}, admin.cookie)).behind, 1);
    await assert.rejects(s.call('system.updates', {}, member.cookie));
    await assert.rejects(s.call('system.update', { commit: next }, admin.cookie));
    assert.equal(w.tried.length, 0);
    assert.equal((await s.call('system.update', { commit: next }, owner.cookie)).state, 'building');
    await settled(updates);
    assert.equal(w.went.length, 1);
    await assert.rejects(s.call('system.update', { commit: 'main; rm -rf /' }, owner.cookie));
  } finally { await s.close(); }
});
