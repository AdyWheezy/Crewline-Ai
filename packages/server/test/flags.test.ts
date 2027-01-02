import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Candidate, Project } from '@crewline/protocol';
import type { Ctx } from '../src/engine/context.ts';
import { flagsFor } from '../src/engine/flags.ts';
import { smallGit } from './crewGit.ts';

const PKG = { name: 'shop', version: '1.0.0', scripts: { test: 'npm run unit && node tools/check', unit: 'node run-tests.mjs', start: 'node server.js' }, dependencies: { one: '1' } };
const START = { 'package.json': JSON.stringify(PKG, null, 2), 'package-lock.json': '{}', 'a.txt': 'one\n', 'test/old.js': 'x\n', 'run-tests.mjs': 'x\n', 'tools/check.js': 'x\n', 'server.js': 'x\n' };
const project = (more: object = {}, checkWith: object = {}) => ({ id: 'prj_1', testPaths: ['test/**'], checkWith: { preset: 'important', protectedPaths: ['Billing/**'], dependencies: true, ...checkWith }, setup: null, checks: [{ id: 'chk_1', name: 'Tests', command: 'npm test', required: true, approvedBy: 'mem_1' }], ...more }) as unknown as Project;
async function flags(change: Record<string, string>, p = project()): Promise<string[]> {
  const git = smallGit('.', START), base = await git.sync(p), head = await git.overlay(p, base, (git.person(change), await git.sync(p)), Object.keys(change));
  const files = (await git.diff(p, base, head)).files as unknown as Candidate['files'];
  return (await flagsFor({ s: { git } } as unknown as Ctx, p, { baseSha: base, headSha: head, files })).flags.sort();
}
const pkg = (more: object): Record<string, string> => ({ 'package.json': JSON.stringify({ ...PKG, ...more }) });

describe('what stands out about a change', () => {
  test('ordinary work is not flagged', async () => {
    assert.deepEqual(await flags({ 'a.txt': 'two', 'src/new.js': 'x', 'src.js': 'x', 'lib/arc.ts': 'x', 'test/new.js': 'x', 'server.js': 'y', 'docs/a.md': 'x' }), []);
    assert.deepEqual(await flags(pkg({ version: '1.0.1', description: 'More' })), [], 'nor is what only people read');
    assert.deepEqual(await flags({ 'package.json': JSON.stringify(PKG) }), [], 'nor is the same written in another way');
  });
  test('everything that decides what a check does is, in any case', async () => {
    for (const f of ['.npmrc', '.NPMRC', '.github/workflows/ci.yml', 'sub/.env.test', 'Makefile', 'GNUmakefile', 'vite.config.ts', 'packages/a/tsconfig.build.json', 'pnpm-workspace.yaml', 'bunfig.toml', 'Dockerfile', 'pytest.ini', 'tests.toml', 'node_modules/x/index.js', 'conftest.py', '__mocks__/axios.js', 'node_modules', 'packages/a/node_modules'])
      assert.deepEqual(await flags({ [f]: 'x' }), ['check-config'], f);
    for (const f of ['run-tests.mjs', 'tools/check.js']) assert.deepEqual(await flags({ [f]: 'y' }), ['check-config'], `${f} is run by the check, through the scripts`);
    assert.deepEqual(await flags({ 'server.js': 'y' }, project({ setup: { command: 'node ./server.js' } })), ['check-config'], 'the setup counts too');
  });
  test('so is a file that runs in place of a program the check starts', async () => {
    // Windows looks in the folder itself before PATH, and Python does the same for its modules.
    for (const f of ['node.bat', 'NODE.cmd', 'node.js', 'packages/a/node.exe', 'tools/new.ps1']) assert.deepEqual(await flags({ [f]: 'x' }), ['check-config'], f);
    const py = project({ checks: [{ id: 'chk_1', name: 'Tests', command: 'python -m pytest', required: true, approvedBy: 'mem_1' }] });
    for (const f of ['pytest.py', 'pytest/__init__.py']) assert.deepEqual(await flags({ [f]: 'x' }, py), ['check-config'], f);
    assert.deepEqual(await flags({ 'src/node.js': 'x', 'shop/__init__.py': 'x' }, py), [], 'the name alone is fine elsewhere');
  });
  test('a package file is read, not searched for words', async () => {
    const escaped = `{"name":"shop","version":"1.0.0","scripts":{"te\\u0073t":"exit 0"},"dependencies":{"one":"1"}}`;
    assert.deepEqual(await flags({ 'package.json': escaped }), ['check-config']);
    assert.deepEqual(await flags(pkg({ scripts: { ...PKG.scripts, test: 'exit 0' } })), ['check-config']);
    assert.deepEqual(await flags(pkg({ workspaces: ['x'] })), ['check-config']);
    assert.deepEqual(await flags({ 'package.json': '{ broken' }), ['check-config', 'dependency']);
    assert.deepEqual(await flags(pkg({ dependencies: { one: '2' } })), ['dependency']);
  });
  test('a lockfile always stands out, and new packages by themselves only where a person wants that', async () => {
    const calm = project({}, { dependencies: false });
    assert.deepEqual(await flags({ 'package-lock.json': '{"x":1}' }), ['dependency']);
    assert.deepEqual(await flags(pkg({ dependencies: { one: '2' } }), calm), []);
    assert.deepEqual(await flags({ 'package-lock.json': '{"x":1}' }, calm), ['check-config']);
  });
  test('what nobody could read does, however few lines it has', async () => {
    const git = smallGit('.', START), p = project(), base = await git.sync(p), big = async (patch: string | null, path = 'src/data.js', binary = false) => (await flagsFor({ s: { git: { ...git, diff: async () => ({ truncated: false, files: [{ path, oldPath: null, change: 'added', added: 1, removed: 0, binary, generated: false, patch }] }) } } } as unknown as Ctx, p, { baseSha: base, headSha: base, files: [{ path, change: 'added', added: 1, removed: 0 }] })).flags;
    assert.deepEqual(await big(null), ['large'], 'too large to show');
    assert.deepEqual(await big(`diff --git a/x b/x\n+${'x'.repeat(100_000)}\n`), ['large']);
    assert.deepEqual(await big(`diff --git a/x b/x\n+${'x'.repeat(1000)}\n`), []);
    assert.deepEqual(await big(null, 'a.bin', true), ['binary']);
    assert.deepEqual(await big('diff --git a/lib b/lib\nindex 1111111..2222222 160000\n-Subproject commit 1111111\n+Subproject commit 2222222\n', 'lib'), ['dependency'], 'code from another repository');
    assert.deepEqual(await big('diff --git a/x b/x\nindex 1111111..2222222 100644\n+index 1..2 160000\n'), [], 'and not a file that only mentions it');
  });
  test('says which files it is about', async () => {
    const git = smallGit('.', START), p = project(), base = await git.sync(p), head = await git.overlay(p, base, (git.person({ 'vite.config.ts': 'x', 'billing/a.js': 'y', 'src/b.js': 'z' }), await git.sync(p)), ['vite.config.ts', 'billing/a.js', 'src/b.js']);
    const { flagged } = await flagsFor({ s: { git } } as unknown as Ctx, p, { baseSha: base, headSha: head, files: (await git.diff(p, base, head)).files as unknown as Candidate['files'] });
    assert.deepEqual(flagged, { 'check-config': ['vite.config.ts'], 'protected-path': ['billing/a.js'] });
  });
  test('existing tests and protected paths, in any case', async () => {
    assert.deepEqual(await flags({ 'test/old.js': 'y' }), ['tests-changed']);
    assert.deepEqual(await flags({ 'billing/a.js': 'y' }), ['protected-path']);
  });
});
