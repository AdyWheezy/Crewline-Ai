import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isFine } from '../../../scripts/licences.mjs';
import { versions } from '../../../scripts/version.mjs';

const root = join(import.meta.dirname, '..', '..', '..'), read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');
const LAUNCHER = join(root, 'packages', 'crewline', 'bin', 'crewline.cjs');

test('an old Node is told what is needed', () => {
  // Stands in for the old one: the launcher only looks at the number.
  const start = (version: string) => spawnSync(process.execPath, ['-e', `Object.defineProperty(process, 'versions', { value: { node: ${JSON.stringify(version)} } }); process.argv.splice(1, 0, 'crewline'); require(${JSON.stringify(LAUNCHER)})`], { encoding: 'utf8', windowsHide: true });
  for (const old of ['8.17.0', '22.20.0', '24.14.9']) {
    const { status, stderr } = start(old);
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`^Crewline needs Node 24\\.15 or newer\\. This is Node ${old.replaceAll('.', '\\.')}\\.`));
  }
  for (const fine of ['24.15.0', '26.0.0']) assert.doesNotMatch(start(fine).stderr, /needs Node/);
  // Node 8 has to be able to read the file at all.
  assert.doesNotMatch(read('packages', 'crewline', 'bin', 'crewline.cjs').replace(/^\/\/.*$/gm, ''), /=>|\b(const|let|await|import)\b|`|\?\.|\?\?/);
});

test('there is one version, and one oldest Node', () => {
  assert.equal(new Set(versions().map((v) => v.version)).size, 1);
  const node = (file: string): string => (JSON.parse(file) as { engines: { node: string } }).engines.node.replace('>=', '');
  assert.equal(node(read('packages', 'crewline', 'package.json')), node(read('package.json')));
  assert.ok(read('.github', 'workflows', 'ci.yml').includes(`node: ["${node(read('package.json'))}"`), 'the oldest Node we promise is the one we test');
});

test('only licences that ask for little go into the package', () => {
  for (const ok of ['MIT', 'apache-2.0', '(MIT OR GPL-3.0-only)', 'MIT AND ISC', 'BSD-3-Clause']) assert.ok(isFine(ok), ok);
  for (const no of [undefined, '', 'GPL-3.0-only', 'MIT AND LGPL-3.0', 'MPL-2.0', 'SEE LICENSE IN README.md', '(MIT AND (ISC OR GPL-2.0))', 'UNLICENSED']) assert.ok(!isFine(no), String(no));
  assert.ok(isFine('OFL-1.1', '@fontsource-variable/commit-mono'));
  assert.ok(!isFine('OFL-1.1', 'something-else'), 'that licence is only for fonts');
});

test('every action is pinned to one exact commit', () => {
  const folder = join(root, '.github', 'workflows');
  for (const file of readdirSync(folder)) for (const [, action] of readFileSync(join(folder, file), 'utf8').matchAll(/uses:\s*(\S+)/g)) assert.match(action!, /@[0-9a-f]{40}$/, `${file}: ${action}`);
});
