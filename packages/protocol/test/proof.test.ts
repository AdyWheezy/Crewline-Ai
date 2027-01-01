import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Candidate, CheckDef, CheckResult, Contract, Finding, Review } from '../src/index.ts';
import { evidence, isBlocking, isTest, matches, mayLandAlone, runsTests, withoutTree } from '../src/index.ts';

const check = (id: string, name: string, command: string, more: Partial<CheckDef> = {}): CheckDef => ({ id, name, command, required: true, timeoutSec: 60, version: 1, approvedBy: 'mem_1', ...more });
const CHECKS = [check('chk_1', 'Tests', 'npm test'), check('chk_2', 'Lint', 'npm run lint')], PATHS = ['test/**'];
const contract = (proof: string, risk = 'low'): Contract => ({ acceptance: [{ id: 'A1', text: 'It works', proof }], risk }) as unknown as Contract;
const work = (files: Record<string, 'added' | 'modified' | 'deleted'>, claim: Partial<Candidate['claims'][number]> | null = {}): Candidate => ({
  id: 'can_1', baseSha: 'base', treeSha: 'tree', flags: [], added: 1, removed: 0, files: Object.entries(files).map(([path, change]) => ({ path, change, added: 1, removed: 0 })),
  claims: claim ? [{ criterionId: 'A1', checkId: null, files: [], note: '', ...claim }] : [] }) as unknown as Candidate;
type Where = 'tree' | 'base' | 'without';
/** Results as `where check status`, for the work, the code as it was, and that with only the new tests. */
const ran = (c: Candidate, ...all: `${Where} ${string} ${CheckResult['status']}`[]): CheckResult[] => all.map((line, i) => {
  const [where, checkId, status] = line.split(' ') as [Where, string, CheckResult['status']], def = CHECKS.find((k) => k.id === checkId)!;
  return { id: `res_${i}`, checkId, checkVersion: 1, name: def.name, status, treeSha: where === 'without' ? withoutTree(c, PATHS) : where, updatedAt: '1' } as CheckResult;
});
const PROVEN = ['tree chk_1 pass', 'tree chk_2 pass', 'without chk_1 fail', 'base chk_1 pass'] as const;
const row = (c: Candidate, results: CheckResult[], proof = 'test', checks = CHECKS) => evidence(contract(proof), c, checks, results, [], PATHS)[0]!;

describe('a criterion that wants a test', () => {
  const good = work({ 'src.js': 'modified', 'test/a.js': 'added' });
  test('is shown by a new test that passes, and fails without the change', () => {
    for (const claim of [{}, { files: ['test/a.js'] }, { checkId: 'chk_1' }, { checkId: 'chk_2' }, { checkId: 'gone' }]) {
      const c = work({ 'src.js': 'modified', 'test/a.js': 'added' }, claim), r = row(c, ran(c, ...PROVEN));
      assert.deepEqual([r.state, r.proven, r.checkId, r.files], ['shown', true, 'chk_1', ['test/a.js']]);
    }
  });
  test('is not shown by anything less, and it says what is missing', () => {
    const cases: [string, Candidate, RegExp, CheckResult[]?][] = [
      ['a source file', work({ 'src.js': 'modified' }, { files: ['src.js'], checkId: 'chk_1' }), /added no test/],
      ['a source file beside a test', work({ 'src.js': 'modified', 'test/a.js': 'added' }, { files: ['src.js'] }), /isn't a test/],
      ['a test that is not in the work', work({ 'src.js': 'modified' }, { files: ['test/a.js'] }), /added no test/],
      ['a test that was deleted', work({ 'test/a.js': 'deleted' }, { files: ['test/a.js'] }), /added no test/],
      ['no claim', work({ 'src.js': 'modified', 'test/a.js': 'added' }, null), /names no test/],
      ['a test that passes without the change', good, /passes without this change too/, ran(good, 'tree chk_1 pass', 'tree chk_2 pass', 'without chk_1 pass')],
      ['a test nobody tried without the change', good, /hasn't seen the new test fail/, ran(good, 'tree chk_1 pass', 'tree chk_2 pass')],
      ['a check that could not run there', good, /hasn't seen the new test fail/, ran(good, 'tree chk_1 pass', 'without chk_1 error', 'base chk_1 pass')],
      ['a check that failed before', good, /already failed before/, ran(good, 'tree chk_1 pass', 'without chk_1 fail', 'base chk_1 fail')],
      ['only a linter', good, /haven't passed yet/, ran(good, 'tree chk_2 pass', 'without chk_2 fail', 'base chk_2 pass')],
    ];
    for (const [what, c, why, results] of cases) { const r = row(c, results ?? ran(c, ...PROVEN)); assert.equal(r.state, 'not_shown', what); assert.match(r.why, why, what); assert.ok(!r.proven, what); }
    assert.match(row(good, ran(good, ...PROVEN), 'test', [CHECKS[1]!]).why, /No required check runs the tests/);
  });
  test('is not proven by a pass or a failure that says little, so somebody reviews it', () => {
    const all = ran(good, ...PROVEN), with_ = (id: string, where: string, more: Partial<CheckResult>): CheckResult[] => all.map((r) => (r.checkId === id && r.treeSha.startsWith(where) ? { ...r, ...more } : r));
    const loads = ["Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/src.js'", "SyntaxError: The requested module '../src.js' does not provide an export named 'sum'", "ModuleNotFoundError: No module named 'shop.tax'", "ImportError: cannot import name 'tax'", 'src/a.test.ts(3,10): error TS2305: Module has no exported member', 'error[E0425]: cannot find function `tax`', 'FAIL shop [build failed]', 'cannot load such file -- tax'];
    const cases: [CheckResult[], RegExp][] = [[with_('chk_1', 'tree', { flaky: true }), /only on the second try/], ...loads.map((tail): [CheckResult[], RegExp] => [with_('chk_1', 'without', { tail }), /can't even start/])];
    for (const [results, why] of cases) { const r = row(good, results); assert.deepEqual([r.state, Boolean(r.proven)], ['shown', false], r.why); assert.match(r.why, why); }
    assert.equal(row(good, with_('chk_1', 'without', { tail: 'AssertionError: expected 6, got 42' })).proven, true);
    assert.ok(!row(good, with_('chk_1', 'base', { flaky: true })).proven, 'nor by a check that fails now and then anyway');
  });
  test('is not proven by the test for something else', () => {
    const c = work({ 'src.js': 'modified', 'test/a.js': 'added', 'test/b.js': 'added' }, { files: ['test/a.js'] }), two = { ...contract('test'), acceptance: ['A1', 'A2'].map((id) => ({ id, text: id, proof: 'test' as const })) };
    c.claims.push({ criterionId: 'A2', checkId: null, files: ['test/b.js'], note: '' });
    for (const r of evidence(two, c, CHECKS, ran(c, ...PROVEN), [], PATHS)) { assert.deepEqual([r.state, Boolean(r.proven)], ['shown', false]); assert.match(r.why, /can't tell which/); }
  });
  test('is broken when the tests fail on the work', () => assert.equal(row(good, ran(good, 'tree chk_1 fail')).state, 'broken'));
  test('a result for other work, another base or an older check counts for nothing', () => {
    for (const other of [{ ...good, treeSha: 'other' }, { ...good, baseSha: 'other' }]) assert.ok(!row(good, [...ran(good, 'tree chk_1 pass', 'base chk_1 pass'), ...ran(other, 'without chk_1 fail')]).proven);
    assert.equal(row(good, ran(good, ...PROVEN).map((r) => ({ ...r, checkVersion: 0 }))).state, 'not_shown');
  });
});

test('a check is shown when it passes, and proven when it failed before', () => {
  const c = work({ 'src.js': 'modified' }, null), at = (...r: Parameters<typeof ran>[1][]) => { const x = row(c, ran(c, ...r), 'check:chk_1'); return [x.state, Boolean(x.proven)]; };
  assert.deepEqual(at('tree chk_1 pass'), ['shown', false]);
  assert.deepEqual(at('tree chk_1 pass', 'base chk_1 pass'), ['shown', false]);
  assert.deepEqual(at('tree chk_1 pass', 'base chk_1 fail'), ['shown', true]);
  assert.ok(!row(c, ran(c, 'tree chk_1 pass', 'base chk_1 fail').map((r) => ({ ...r, flaky: r.status === 'pass' })), 'check:chk_1').proven, 'a pass on the second try can be luck');
  assert.deepEqual(at('tree chk_1 pass', 'base chk_1 timeout'), ['shown', false]);
  assert.deepEqual(at('base chk_1 fail'), ['not_shown', false]);
});

test('merging with nobody asked needs a review, or proof that Crewline saw', () => {
  const project = { checkWith: { preset: 'important' as const, protectedPaths: [], dependencies: true }, checks: CHECKS }, c = work({ 'src.js': 'modified' }), task = { contract: contract('check:chk_1') };
  const shown = [{ criterion: task.contract.acceptance[0]!, state: 'shown' as const, why: '', checkId: 'chk_1', files: [] }], proven = [{ ...shown[0]!, proven: true }];
  const finding = (more: Partial<Finding>) => ({ findings: [{ id: 'R1-1', severity: 'blocking', topic: 'correctness', claim: 'x', evidence: { kind: 'failing_command', detail: 'x' }, confirmed: null, waivedBy: null, ...more } as Finding] }) as Pick<Review, 'findings'>;
  const ok = (rows: typeof shown, review: Pick<Review, 'findings'> | null = null): boolean => mayLandAlone(project, task, c, rows, review).ok;
  assert.equal(ok(shown), false); assert.equal(ok(proven), true); assert.equal(ok(shown, { findings: [] }), true); assert.equal(ok([]), false);
  assert.equal(ok(proven, finding({})), false, 'a command nobody tried is for a person');
  assert.equal(ok(proven, finding({ evidence: { kind: 'reasoning', detail: 'x' } })), false);
  assert.equal(ok(proven, finding({ confirmed: false })), true); assert.equal(ok(proven, finding({ waivedBy: 'mem_1' })), true); assert.equal(ok(proven, finding({ severity: 'advice' })), true);
  assert.equal(mayLandAlone({ ...project, checkWith: { ...project.checkWith, preset: 'problems' } }, task, c, shown).ok, false);
  const unsure = { findings: [], criteria: [{ id: 'A1', met: false, evidence: 'Negative numbers break' }] };
  assert.equal(ok(proven, unsure), false, 'a reviewer who says it is not met, without a finding, is heard too');
  assert.match(evidence(task.contract, c, CHECKS, ran(c, 'tree chk_1 pass'), [{ ...unsure, id: 'rev_1', candidateId: c.id, status: 'done', reviewerName: 'Scout' } as unknown as Review], PATHS)[0]!.why, /Scout isn't sure: Negative/);
});
test('a command only blocks once Crewline saw it fail', () => {
  const f = (confirmed: boolean | null) => isBlocking({ severity: 'blocking', topic: 'correctness', evidence: { kind: 'failing_command', detail: 'x' }, confirmed } as Finding);
  assert.deepEqual([f(true), f(false), f(null)], [true, false, false]);
});

test('which checks run tests is told from their name and command', () => {
  for (const [name, command] of [['Tests', 'x'], ['Check', 'npm t'], ['Unit', 'vitest run'], ['CI', 'make ci'], ['All', './go'], ['Tests', 'make build-and-test'], ['All', 'npm run lint && npm test'], ['Check', 'eslint . && vitest run --typecheck'], ['CI check', 'npm run build && npm run test:unit'], ['Check', 'dotnet test --no-build'], ['Check', './gradlew build test'], ['Check', 'node --test']]) assert.ok(runsTests({ name: name!, command: command! }), command);
  for (const [name, command] of [['Lint', 'npm run lint'], ['Types', 'tsc --noEmit'], ['Format', 'prettier --check .'], ['Build', 'npm run build'], ['Lint', 'npx eslint@latest .'], ['Lint', 'eslint src test'], ['Types', 'tsc -p tsconfig.test.json'], ['Types', 'npm run test:types'], ['Lint', 'npm run lint -- test'], ['Format', 'prettier --check src test'], ['Vet', 'go vet ./...'], ['Types', 'mypy src tests']]) assert.ok(!runsTests({ name: name!, command: command! }), command);
});
test('tests and what they expect are found in every kind of project', () => {
  for (const p of ['src/a.test.ts', 'spec/models/user_spec.rb', 'test_tax.py', 'shop/test_tax.py', 'pkg/tax_test.go', 'src/test/java/TaxTest.java', 'Shop.Tests/PriceTests.cs', 'Shop.Tests/Data.cs', 'src/__tests__/a.js']) assert.ok(isTest([], p), p);
  for (const p of ['src/tax.ts', 'src/latest.js', 'docs/testing.md', 'src/attest.go']) assert.ok(!isTest([], p), p);
  for (const p of ['src/__snapshots__/page.ambr', 'src/page.snap', 'pkg/testdata/out.txt', 'src/out.golden', 'Price.verified.txt']) assert.ok(isTest(['**/*.test.ts'], p), `${p}, also where the project names its own paths`);
});
test('paths match without regard to case', () => { assert.ok(matches('.github/**', '.GitHub/workflows/ci.yml')); assert.ok(matches('makefile', 'sub/Makefile')); assert.ok(!matches('test/*', 'test/a/b')); });
