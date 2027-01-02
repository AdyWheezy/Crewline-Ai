import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import { agentConfig, suggest } from '../src/git/suggest.ts';
import { commit, join, kit, local, put, repo, sh, work } from './gitKit.ts';

const k = kit();
after(() => k.close());
const from = (files: Record<string, string>) => suggest(new Set(Object.keys(files)), (f) => files[f] ?? null);

test('setup and checks are guessed from what a project has', () => {
  assert.deepEqual(from({ 'package.json': JSON.stringify({ scripts: { test: 'vitest', typecheck: 'tsc', build: 'vite build', deploy: 'rm -rf /' } }), 'pnpm-lock.yaml': '' }),
    { setup: 'pnpm install --frozen-lockfile', checks: [{ name: 'Tests', command: 'pnpm test', why: 'package.json has a "test" script' }, { name: 'Types', command: 'pnpm run typecheck', why: 'package.json has a "typecheck" script' }, { name: 'Build', command: 'pnpm run build', why: 'package.json has a "build" script' }] });
  assert.deepEqual(from({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }), { setup: null, checks: [] });
  const commands = (f: Record<string, string>) => { const s = from(f); return [s.setup, ...s.checks.map((c) => c.command)]; };
  assert.deepEqual(commands({ 'pyproject.toml': '[tool.pytest]\n[tool.ruff]\n', 'uv.lock': '' }), ['uv sync --frozen', 'uv run pytest', 'uv run ruff check .']);
  assert.deepEqual(commands({ 'go.mod': '', 'Makefile': 'test:\n\tgo test\nlint: x\nCHECK := 1\n' }), ['go mod download', 'go test ./...', 'go vet ./...', 'make lint']);
  assert.deepEqual(commands({ 'Cargo.toml': '' }), ['cargo fetch', 'cargo test', 'cargo clippy -- -D warnings']);
  assert.deepEqual(commands({ 'package.json': 'not json', 'README.md': '' }), [null]);
});

test('settings for coding agents are listed, one line per folder', () => {
  assert.deepEqual(agentConfig(['src/a.ts', 'AGENTS.md', 'web/AGENTS.md', '.mcp.json', '.claude/settings.json', '.claude/skills/x/SKILL.md', '.claude/skills/y/SKILL.md', '.codex/config.toml', '.other/mcp.json', '.github/workflows/x.yml', '.vscode/mcp.json']),
    ['.mcp.json', 'AGENTS.md', '.claude/settings.json', '.codex/config.toml', '.other/mcp.json', 'web/AGENTS.md', '.claude/skills/']);
});

describe('looking at a folder', { concurrency: true }, () => {
  test('repositories that can\'t be used say what to do', async () => {
    const at = (n: string): string => { const d = join(k.dir, n); mkdirSync(d); return d; };
    assert.match((await k.git.inspect(at('nothing'))).problem!, /isn't a Git repository\. Run "git init"/);
    assert.match((await k.git.inspect(join(k.dir, 'missing'))).problem!, /isn't there/);
    const empty = at('empty'); await sh(k, empty, 'init', '-q');
    assert.match((await k.git.inspect(empty)).problem!, /no commits yet\. Make a first commit/);
    await assert.rejects(k.git.sync(local(empty)), /no commits yet/);
    const r = await repo(k, 'whole', { 'in/a.txt': 'a' });
    assert.match((await k.git.inspect(join(r, 'in'))).problem!, /part of the repository at .*whole\. Add that one instead/);
    await assert.rejects(k.git.sync(local(r, { defaultBranch: 'nope' })), /no branch called nope\. It has main/);
    assert.match((await k.git.inspect(k.data)).problem!, /belongs to Crewline itself/);
  });

  test('finds the main branch from a detached HEAD, a linked worktree and a bare copy, and notices unsaved work', async () => {
    const at = await repo(k, 'détaché', { 'a.txt': 'a\n' }), linked = join(k.dir, 'linked');
    await sh(k, at, 'checkout', '-q', '--detach');
    const look = async (path: string) => { const s = await k.git.inspect(path); return [s.ok, s.defaultBranch, s.dirty]; };
    assert.deepEqual(await look(at), [true, 'main', false]);
    writeFileSync(join(at, 'new.txt'), 'x');
    assert.deepEqual(await look(at), [true, 'main', true]);
    await sh(k, at, 'worktree', 'add', '-q', linked, 'main');
    assert.deepEqual(await look(linked), [true, 'main', false]);
    writeFileSync(join(linked, 'a.txt'), 'b\n');
    assert.deepEqual(await look(linked), [true, 'main', true]);
    await sh(k, k.dir, 'clone', '-q', '--bare', at, join(k.dir, 'b.git'));
    assert.deepEqual(await look(join(k.dir, 'b.git')), [true, 'main', false]);
  });

  test('a change made in the very second of the last commit is noticed too', async () => {
    const at = await repo(k, 'quick', { 'a.txt': 'a\n' });
    // The same size and time before and after. Then only what is in the file can tell, and git has to know that it must look.
    const file = join(at, 'a.txt'), moment = Math.floor(Date.now() / 1000) + 1, write = (text: string): void => { writeFileSync(file, text); utimesSync(file, moment, moment); };
    write('a\n'); await sh(k, at, 'add', 'a.txt'); write('b\n');
    await new Promise((done) => setTimeout(done, 2200));
    assert.equal((await k.git.inspect(at)).dirty, true);
  });

  test('a shallow copy and other hash formats work from end to end', async () => {
    const full = await repo(k, 'full'); await commit(k, full, { 'a.txt': '2\n' }); await commit(k, full, { 'a.txt': '3\n' });
    await sh(k, k.dir, 'clone', '-q', '--depth=1', `file://${process.platform === 'win32' ? '/' : ''}${full.replaceAll('\\', '/')}`, join(k.dir, 'shallow'));
    const newer = join(k.dir, 'sha256'); mkdirSync(newer); await sh(k, newer, 'init', '-q', '-b', 'main', '--object-format=sha256'); await commit(k, newer, { 'a.txt': 'x\n' });
    for (const at of [join(k.dir, 'shallow'), newer]) {
      const p = local(at), w = await work(k, p, 'att_1', { 'b.txt': 'b\n' }), s = await k.git.submit(p, w.path, w.base), c = await k.git.combine(p, s.headSha, 'm');
      assert.deepEqual(s.problems, []); assert.ok(c.ok);
      assert.deepEqual(await k.git.push(p, c.sha, 'main', c.base), { ok: true });
      assert.equal(await sh(k, at, 'status', '--porcelain'), '');
    }
  });

  test('folders can be browsed', async () => {
    put(k.dir, { 'browse/b/x': '', 'browse/A é/x': '', 'browse/.hidden/x': '', 'browse/file': '' }); await repo(k, 'browse/c');
    const list = await k.git.folders(join(k.dir, 'browse'));
    assert.deepEqual([list.parent, list.folders.map((f) => [f.name, f.isRepo])], [k.dir, [['A é', false], ['b', false], ['c', true]]]);
    await assert.rejects(k.git.folders(join(k.dir, 'nope')), /isn't there/);
    await assert.rejects(k.git.folders('relative'), /whole path/);
    assert.ok((await k.git.folders()).folders);
  });
});
