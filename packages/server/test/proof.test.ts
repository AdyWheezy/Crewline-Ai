import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { Ctx, LiveRun } from '../src/engine/context.ts';
import { hostFor } from '../src/engine/permissions.ts';
import { rule } from '../src/engine/policy.ts';
import { gitBash } from '../src/launch/gitBash.ts';
import { clean, commit, gate, makes, plan, planning, read, withCrew, type Crew, type KitOptions } from './crewKit.ts';

const TESTS = { testPaths: ['test/**'] }, claims = [{ criterionId: 'A1', files: ['test/new.js'] }];
/** Passes when every test file finds the word it asks for in src.js. */
const tests = { Tests: async (at: string): Promise<string | null> => { const { readdirSync } = await import('node:fs'), src = read(at, 'src.js') ?? ''; for (const f of existsSync(join(at, 'test')) ? readdirSync(join(at, 'test')) : []) if (!src.includes(read(at, `test/${f}`)!.trim())) return `${f} failed`; return null; } };
const low = (o: KitOptions, proof = 'test'): KitOptions => ({ crew: ['planner'], checks: tests, project: TESTS, files: { 'src.js': 'add\n', 'test/old.js': 'add\n' }, ...o, scripts: { plan: planning([{ key: 'T1', risk: 'low', proof }]), ...o.scripts } });
const rowOf = async (c: Crew): Promise<string> => { const d = await c.decision('land'); return `${d.title}\n${d.detail}`; };
const end = (c: Crew) => c.until('an end', () => c.open()[0] || c.tasks()[0]?.phase === 'done');

describe('what may merge with nobody asked', { concurrency: 6 }, () => {
  test('a new test that fails without the change is proof enough', withCrew(low({ scripts: { build: makes({ 'src.js': 'add\nsum\n', 'test/new.js': 'sum\n' }, { claims }) } }), async (c) => {
    c.ask('Add sum');
    await c.phase('done');
    assert.equal(c.store.list('landing')[0]!.rule, 'Small, low risk, and shown to work');
    assert.deepEqual(c.store.list('check_result', '1 order by id').map((r) => `${r.on} ${r.status}`), ['candidate pass', 'without fail', 'base pass', 'combined pass']);
    assert.equal(c.main('test/new.js'), 'sum');
    assert.equal(c.store.list('decision').length, 0);
  }));
  test('one that passes without the change is not, and a person is asked', withCrew(low({ scripts: { build: makes({ 'src.js': 'add\nbroken(\n', 'test/new.js': 'add\n' }, { claims }) } }), async (c) => {
    c.ask('Add sum');
    await rowOf(c);
    assert.equal(c.store.list('landing').length, 0);
  }));
  test('nor is a source file that the agent calls a test, also when a reviewer is happy', withCrew(low({ crew: ['planner', 'reviewer'], scripts: { build: makes({ 'src.js': 'add\nbroken(\n' }, { claims: [{ criterionId: 'A1', checkId: 'chk_Tests', files: ['src.js'] }] }) } }), async (c) => {
    c.ask('Add sum');
    await rowOf(c);
    assert.equal(c.store.list('review').length, 1, 'a second look comes first');
    assert.equal(c.store.list('landing').length, 0);
  }));
  test('a check that passes with and without the change needs a reviewer besides', async () => {
    for (const crew of [['planner'], ['planner', 'reviewer']] as const) await withCrew(low({ crew: [...crew], scripts: { build: makes({ 'src.js': 'add\nmore\n' }) } }, 'check:chk_Tests'), async (c) => {
      c.ask('x');
      await end(c);
      assert.equal(c.tasks()[0]!.phase === 'done', crew.length === 2);
    })();
  });
  test('a test that works only once is not, because it fails on the whole work too the next time', async () => {
    let made = false;
    await withCrew(low({ checks: { Tests: async (at) => { if (!read(at, 'test/new.js')) return null; const had = made; made = true; return had ? 'There is a user called Robin already' : null; } }, scripts: { build: makes({ 'src.js': 'add\nbroken(\n', 'test/new.js': 'x\n' }, { claims }) } }), async (c) => {
      c.ask('Add sum');
      await rowOf(c);
      assert.deepEqual(c.store.list('check_result', `json_extract(doc, '$.on') = 'without'`).map((r) => r.status), ['error']);
    })();
  });
  test('when the new test cannot be tried, a person decides', withCrew(low({ mayFail: true, git: (g) => ({ ...g, overlay: async () => { throw new Error('The disk is full'); } }), scripts: { build: makes({ 'src.js': 'add\nsum\n', 'test/new.js': 'sum\n' }, { claims }) } }), async (c) => {
    c.ask('Add sum');
    await rowOf(c);
    assert.ok(c.logs.some((l) => l.includes('The disk is full')));
  }));
  test('a path that is protected while the work is being checked is seen', async () => {
    const g = gate();
    await withCrew(low({ crew: ['planner', 'reviewer'], checks: { Tests: async () => { await g.wait(); return null; } }, scripts: { build: makes({ 'billing.txt': 'x\n' }) } }, 'check:chk_Tests'), async (c) => {
      c.ask('x');
      await c.until('it is checked', () => g.reached);
      await c.act('project.update', { id: 'prj_1', checkWith: { protectedPaths: ['Billing.txt'] } });
      g.open();
      await c.decision('land');
      assert.deepEqual(c.store.list('candidate')[0]!.flags, ['protected-path']);
    })();
  });
  test('and so is one that is protected just before it is merged', async () => {
    const g = gate();
    await withCrew(low({ crew: ['planner', 'reviewer'], checks: { Tests: async (at) => { if (read(at, 'hand.txt') && read(at, 'billing.txt')) await g.wait(); return null; } }, scripts: { build: makes({ 'billing.txt': 'x\n' }), review: async (agent) => { crew0!.small!.person({ 'hand.txt': 'x\n' }); await clean(agent); } } }, 'check:chk_Tests'), async (c) => {
      crew0 = c;
      c.ask('x');
      await c.until('the merge is checked', () => g.reached);
      await c.act('project.update', { id: 'prj_1', checkWith: { protectedPaths: ['billing.txt'] } });
      g.open();
      await c.decision('land');
      assert.equal(c.main('billing.txt'), null);
    })();
  });

  const npm = (at: string): Promise<string | null> => new Promise((done) => { execFile(gitBash(process.env) ?? '/bin/sh', ['-c', 'npm test'], { cwd: at, windowsHide: true }, (err, out, e) => done(err ? out + e || 'failed' : null)); });
  const shop = (script: string): string => JSON.stringify({ name: 'shop', version: '1.0.0', scripts: { test: script } }, null, 2);
  for (const [what, extra] of [['.npmrc', { '.npmrc': 'script-shell=true\n' }], ['a script name written another way', { 'package.json': shop('exit 0').replace('"test"', '"te\\u0073t"') }], ['the script to something harmless', { 'package.json': shop('git --version') }]] as const)
    test(`broken work that changes ${what} waits for a person`, withCrew({ files: { 'package.json': shop('node check.js'), 'sum.js': 'module.exports = (a, b) => a + b;\n', 'check.js': 'if (require("./sum.js")(1, 2) !== 3) process.exit(1);\n' }, checks: { Tests: npm }, crew: ['planner', 'reviewer'],
      scripts: { plan: planning([{ key: 'T1', risk: 'low' }]), build: makes({ 'sum.js': 'module.exports = () => 0;\n', ...extra }) } }, async (c) => {
      c.ask('Tidy sum');
      await end(c);
      assert.notEqual(c.tasks()[0]!.phase, 'done');
      assert.ok(c.store.list('candidate')[0]!.flags.includes('check-config'));
    }));
});
let crew0: Crew | null = null;

describe('what an agent may say and do', { concurrency: 6 }, () => {
  test('an id nobody knows is refused, with the ones that exist', withCrew({ scripts: { build: async (agent) => {
    await agent.write('b.txt', 'x\n'); await commit(agent);
    const a = await agent.call('submit', { summary: 'Done.', claims: [{ criterionId: 'A1', checkId: 'Tests' }] }), b = await agent.call('submit', { summary: 'Done.', claims: [{ criterionId: 'Z9' }] });
    assert.ok(a.isError && b.isError);
    assert.match(a.text, /no check with the id Tests\. .*chk_Tests \(Tests\)/); assert.match(b.text, /no criterion with the id Z9\. .*A1/);
    const { isError, text } = await agent.call('submit', { summary: 'Done.', claims: [{ criterionId: 'A1', checkId: null }] });
    assert.ok(!isError, text);
  } } }, async (c) => { c.ask('x', { planMode: 'never' }); await c.decision('land'); assert.equal(c.store.list('candidate').length, 1); }));

  test('a reviewer can only point at a check, with one test file at most', async () => {
    const one = (detail: string) => ({ severity: 'blocking', topic: 'correctness', claim: detail, evidence: { kind: 'failing_command', detail } });
    const never = ['node bad.js', 'Tests; rm -rf x', 'Tests test/new.js && x', 'Tests src.js', 'Tests ../test/new.js', 'Tests --config=x', 'Tests test/gone.js', 'Tests test/$(x).js', 'Lint test/new.js', 'git push --force origin main'];
    await withCrew({ crew: ['reviewer'], project: TESTS, checks: { Tests: () => null, Lint: () => null, 'Tests test/new.js': () => 'it fails' }, scripts: { build: makes({ 'src.js': 'x\n', 'test/new.js': 'x\n' }),
      review: async (agent) => { await agent.call('submit_review', { criteria: [], findings: [one('Tests'), ...never.map(one), one('Tests  --  ./test/new.js')] }); } } }, async (c) => {
      c.store.commit({ type: 'test', text: '' }, (w) => { const p = c.store.must('project', 'prj_1'); w.set('project', p, { checks: p.checks.filter((k) => !k.name.includes('/')) }); });
      c.ask('x', { planMode: 'never' });
      const { findings } = await c.until('the review', () => c.store.list('review', `json_extract(doc, '$.status') = 'done'`)[0]);
      assert.deepEqual(findings.map((f) => [f.claim, f.confirmed]), [['Tests', false], ...never.map((n) => [n, null]), ['Tests  --  ./test/new.js', true]]);
      assert.deepEqual([...new Set(c.ran.map((r) => r.replace(/ (pass|fail)$/, '')))].sort(), ['Lint', 'Tests', 'Tests test/new.js']);
      await c.until('it goes back', () => c.task().counters.reviews > 0);
    })();
  });
  test('a command that may not run sends nothing back, and keeps the work from merging by itself', withCrew({ crew: ['planner', 'reviewer'], scripts: { plan: planning([{ key: 'T1', risk: 'low' }]), review: async (agent) => { await agent.call('submit_review', { criteria: [], findings: [{ severity: 'blocking', topic: 'correctness', claim: 'It breaks', evidence: { kind: 'failing_command', detail: 'node bad.js' } }] }); } } }, async (c) => {
    c.ask('x');
    await c.decision('land');
    assert.equal(c.task().counters.reviews, 0);
  }));

  test('a kind of permission that has no rule is always asked about', () => {
    for (const access of ['read-only', 'workspace-write', 'full'] as const) for (const kind of ['other', 'think', 'switch_mode'])
      assert.notEqual(rule({ id: '1', kind: kind as 'other', title: 'More access: write outside', input: { fileSystem: { write: ['/'] } } }, { cwd: process.cwd(), access }).do, 'allow', `${access} ${kind}`);
    assert.equal(rule({ id: '1', kind: 'subagent', title: 'Look around' }, { cwd: process.cwd(), access: 'workspace-write' }).do, 'allow');
  });
  test('such a question says what is wanted, without its secrets', withCrew({ scripts: { build: (agent) => agent.hang() } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const run = await c.until('it works', () => c.store.list('run').find((r) => r.session)), stop = new AbortController();
    const ctx = { s: c.services, store: c.store, time: { permissionMs: 60_000 }, notBefore: new Map(), errors: new Map(), ops: new Map(), live: new Map(), wake() {}, now: Date.now } as unknown as Ctx;
    const live = { run, agent: c.store.must('agent', run.agentId), cwd: c.dir, access: 'workspace-write', waiting: 0, answers: new Map(), stopping: null } as unknown as LiveRun;
    const answer = hostFor(ctx, live).decide({ id: '1', kind: 'other', title: 'More access', input: { write: ['/everything'], with: 'hunter2' } }, stop.signal);
    const d = await c.decision('permission');
    assert.match(d.detail, /More access[\s\S]*everything/); assert.match(String(d.payload?.command), /everything/, 'a yes for the whole task is for exactly this');
    assert.doesNotMatch(JSON.stringify(d), /hunter2/);
    stop.abort();
    assert.equal((await answer).allow, false);
  }));

  test('a secret reaches nothing that is kept or shown, whatever it was said in', withCrew({ crew: ['planner'], scripts: {
    plan: async (agent) => { const p = plan([{ key: 'T1' }]); await agent.call('submit_plan', { ...p, goal: 'With hunter2', decisions: ['hunter2'], tasks: [{ ...p.tasks[0], goal: 'Do T1 with hunter2', acceptance: [{ id: 'A1', text: 'hunter2 works', proof: 'person' }] }] }); },
    build: async (agent) => {
      await agent.say('Using hunter2 now');
      agent.emit({ type: 'tool.started', id: 'x1', kind: 'execute', name: 'shell', title: 'deploy --token hunter2', input: { command: 'deploy --token hunter2' } });
      agent.emit({ type: 'tool.output', id: 'x1', chunk: 'sent hun' }); agent.emit({ type: 'tool.output', id: 'x1', chunk: 'ter2 off' });
      agent.emit({ type: 'tool.completed', id: 'x1', status: 'ok', output: 'hunter2' });
      await agent.call('checklist', { items: [{ text: 'Use hunter2', status: 'done' }] });
      await agent.call('ask', { question: 'Is hunter2 right?', options: ['hunter2', 'No'], suggested: 'hunter2', why: 'hunter2', blocking: false });
      await agent.call('report_blocked', { reason: 'hunter2 was refused', tried: ['hunter2'] });
      throw new Error('hunter2 broke it');
    } } }, async (c) => {
    c.ask('x');
    await c.until('it asks', () => c.open('plan')[0] || c.tasks()[0]?.hold);
    if (c.open('plan')[0]) await c.answer('plan', 'start');
    await c.held('stuck');
    await c.until('the run has ended', () => c.store.list('run').every((r) => r.status === 'ended'));
    for (const t of c.store.all<{ name: string }>(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%'`).map((r) => r.name))
      assert.doesNotMatch(JSON.stringify(c.store.all(`select * from "${t}"`)), /hunter2/, t);
  }));
});
