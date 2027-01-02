import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { createDemoProvider, createDemoProject, DEMO_REQUESTS } from '../src/demo/index.ts';
import { back, cleanEnv, Crew, git, launch, runOnce, tempFolder, testsPass, toolEndpoint } from './demo-kit.ts';

const provider = createDemoProvider(0);
const headline = DEMO_REQUESTS[0]!.ask;
const crew = async (fn: (c: Crew) => Promise<void>): Promise<void> => { const c = new Crew(provider); try { await fn(c); } finally { await c.close(); } };

describe('the demo', { concurrency: 6 }, () => {

test('the sample project is a repository with a history and exactly one failing test', async () => {
  const folder = tempFolder();
  try {
    const dir = createDemoProject(join(folder.path, 'todo app'));
    assert.equal(await git(dir, 'rev-list', '--count', 'main'), '5');
    assert.deepEqual([...new Set((await git(dir, 'log', '--format=%an')).split('\n'))], ['Demo']);
    assert.equal(await git(dir, 'status', '--porcelain'), '');
    const { ok, output } = await testsPass(dir);
    assert.equal(ok, false);
    assert.match(output, /fail 1\b/);
    assert.match(output, /32/);
    assert.throws(() => createDemoProject(dir), /already has files/);
  } finally { folder.remove(); }
});

test('the headline request: three tasks, a question, a repair, a finding, and passing tests at the end', () => crew(async (c) => {
  const plan = await c.plan(headline);
  assert.deepEqual(plan.tasks.map((t) => t.key), ['fix', 'store', 'page']);
  assert.deepEqual(plan.tasks.map((t) => t.dependsOn), [[], ['fix'], ['fix']]);
  assert.equal(plan.tasks[0]!.acceptance[0]!.proof, 'check:chk_1');
  const [, store, page] = plan.tasks;
  assert.equal(store!.expectedPaths.some((p) => page!.expectedPaths.includes(p)), false);

  const fixed = await c.task(plan.tasks[0]!);
  assert.equal(fixed.submissions.length, 1);
  // Both start from the same commit and are merged in whatever order they finish.
  const [shown, kept] = await Promise.all([c.task(page!, 'As a date, like "12 Mar"'), c.task(store!)]);
  assert.equal(shown.questions.length, 1);
  assert.equal(shown.submissions.length, 2);
  assert.equal(shown.reviews[0]!.findings[0]!.severity, 'blocking');
  assert.match(shown.reviews[0]!.findings[0]!.evidence.detail, /^A3 /);
  assert.ok(shown.reviews[0]!.findings[0]!.line);
  assert.equal(shown.reviews[0]!.criteria.find((x) => x.id === 'A3')!.met, false);
  assert.deepEqual(shown.submissions[1]!.answers.map((a) => [a.findingId, a.answer]), [['R1-1', 'fixed']]);
  assert.deepEqual(shown.reviews[1]!.findings, []);
  assert.match(readFileSync(join(c.main, 'src/due.js'), 'utf8'), /describeDue = \(due\) => SHORT/);

  assert.equal(kept.failedChecks, 1);
  assert.equal(kept.submissions.length, 2);
  assert.deepEqual(kept.submissions[1]!.claims[0], { criterionId: 'A1', checkId: 'chk_1', files: ['test/due.test.js'], note: '' });
  assert.equal((await testsPass(c.main)).ok, true);
}));

test('every other request is built, reviewed and merged, before and after the headline', () => crew(async (c) => {
  for (const ask of [DEMO_REQUESTS[1]!.ask, headline, DEMO_REQUESTS[2]!.ask, DEMO_REQUESTS[3]!.ask]) {
    const { tasks } = await c.plan(ask);
    // The first of them has already repaired the failing test, so nobody plans that again.
    if (ask === headline) assert.deepEqual(tasks.map((t) => [t.key, t.dependsOn]), [['store', []], ['page', []]]);
    else assert.equal(tasks.length, 1);
    const stories = await Promise.all(tasks.map((t) => c.task(t, undefined, { review: ask !== headline })));
    if (ask !== headline) assert.equal(stories[0]!.submissions.length, 1);
  }
  assert.equal((await testsPass(c.main)).ok, true);
  const list = readFileSync(join(c.main, 'src/view.js'), 'utf8');
  assert.match(list, /dueLabel\(task, today\)/);
  assert.match(list, /data-do="up"/);
  // Asking twice ends in a note, not in a broken script.
  assert.equal((await c.plan(DEMO_REQUESTS[2]!.ask)).tasks[0]!.key, 'note');
}));

test('without a plan, one agent does all of it in one go', () => crew(async (c) => {
  const story = await c.task({ key: 'all', title: headline, goal: headline, acceptance: [{ id: 'A1', text: headline, proof: 'test' }] });
  assert.equal(story.submissions.length, 1);
  assert.equal(story.questions.length, 0);
  assert.equal((await testsPass(c.main)).ok, true);
}));

test('any other request ends in an honest note', () => crew(async (c) => {
  const ask = 'Rewrite everything in Rust & add "sync"\nplease; rm -rf /';
  const plan = await c.plan(ask);
  const story = await c.task(plan.tasks[0]!);
  const [path] = plan.tasks[0]!.expectedPaths;
  const note = readFileSync(join(c.main, path!), 'utf8');
  assert.match(note, /Not built yet/);
  assert.match(note, /Rewrite everything in Rust/);
  assert.match(story.submissions[0]!.summary, /only follow scripts/);
  assert.equal((await testsPass(c.main)).ok, true);
}));

test('a wish it has no script for is written down and handed in again', () => crew(async (c) => {
  const cwd = join(c.folder.path, 'wish');
  await git(c.main, 'worktree', 'add', '-q', '-b', 'wish', cwd, 'main');
  const task = { title: DEMO_REQUESTS[2]!.parts[0]!.title, goal: DEMO_REQUESTS[2]!.parts[0]!.goal, acceptance: [] };
  await runOnce(provider, cwd, { kind: 'build', task });
  const ran = await runOnce(provider, cwd, { kind: 'build', task, ...back('person', 'Make it purple') });
  assert.ok(ran.calls.some((x) => x.tool === 'submit'));
  assert.ok(existsSync(join(cwd, 'docs/requests/make-it-purple.md')));
  const stuck = await runOnce(provider, cwd, { kind: 'build', task, ...back('landing', 'Conflict in styles.css') });
  assert.deepEqual(stuck.calls.at(-1)!.tool, 'report_blocked');
}));

/** One agent on its own branch, working on one part of a request. */
const alone = async (c: Crew, name: string, part: (typeof DEMO_REQUESTS)[number]['parts'][number], from = 'main') => {
  const cwd = join(c.folder.path, name);
  await git(c.main, 'worktree', 'add', '-q', '-b', name, cwd, from);
  const brief = { kind: 'build', task: { title: part.title, goal: part.goal, acceptance: [] } };
  return { cwd, tree: () => git(cwd, 'rev-parse', 'HEAD^{tree}'), run: (more: object = {}, stopAt: (e: { type: string; kind?: string }) => boolean = () => false) => {
    const stop = new AbortController();
    return runOnce(provider, cwd, { ...brief, ...more }, {}, (e) => { if (stopAt(e as { type: string })) stop.abort(); }, stop.signal);
  } };
};

test('cut off after any change to a file, it ends with the same work as without that', () => crew(async (c) => {
  const part = DEMO_REQUESTS[2]!.parts[0]!, whole = await alone(c, 'whole', part);
  const wrote = (e: { type: string }): boolean => e.type === 'tool.completed' && 'files' in e;
  let changes = 0;
  await whole.run({}, (e) => { if (wrote(e)) changes++; return false; });
  const wanted = await whole.tree(), ones: Awaited<ReturnType<typeof alone>>[] = [];
  assert.ok(changes > 3);
  for (let at = 1; at <= changes; at++) ones.push(await alone(c, `cut-${at}`, part));
  await Promise.all(ones.map(async (one, i) => {
    const at = i + 1;
    let seen = 0;
    await one.run({}, (e) => wrote(e) && ++seen === at);
    const ran = await one.run();
    assert.equal(ran.calls.at(-1)!.tool, 'submit', `cut off after change ${at}`);
    assert.equal(await git(one.cwd, 'status', '--porcelain'), '', `cut off after change ${at}`);
    assert.equal(await one.tree(), wanted, `cut off after change ${at}`);
  }));
}));

test('cut off after a repair, it hands the repair in', () => crew(async (c) => {
  const one = await alone(c, 'repair', DEMO_REQUESTS[0]!.parts[1]!), sent = back('check', 'Tests failed.');
  await one.run();
  const before = await one.tree();
  await one.run(sent, (e) => e.type === 'tool.started' && (e as { name?: string }).name === 'submit');
  assert.notEqual(await one.tree(), before, 'the repair is committed');
  assert.equal((await one.run(sent)).calls.at(-1)!.tool, 'submit');
}));

test('work that clashes with a newer version is made again on top of it', () => crew(async (c) => {
  const one = await alone(c, 'mine', DEMO_REQUESTS[2]!.parts[0]!);
  await one.run();
  const other = await alone(c, 'other', DEMO_REQUESTS[3]!.parts[0]!);
  await other.run();
  await git(c.main, 'merge', '-q', '--no-ff', '-m', 'Other', 'other');
  const ran = await one.run(back('landing', 'It clashes.\n\nThe newest version is in this folder as the branch main. Run: git merge main\nMake both sides work together.'));
  assert.equal(ran.calls.at(-1)!.tool, 'submit');
  await git(one.cwd, 'merge-base', '--is-ancestor', 'main', 'HEAD');
  assert.equal((await testsPass(one.cwd)).ok, true);
}));

test('it says what it does, and never makes up what it used', () => crew(async (c) => {
  const cwd = join(c.folder.path, 'events');
  await git(c.main, 'worktree', 'add', '-q', '-b', 'events', cwd, 'main');
  const part = DEMO_REQUESTS[0]!.parts[0]!;
  const { events, outcome } = await runOnce(provider, cwd, { kind: 'build', task: { title: part.title, goal: part.goal } });
  assert.equal(outcome.status, 'done');
  assert.equal(events[0]!.type, 'session.started');
  assert.equal(events.filter((e) => e.type === 'turn.completed').length, 1);
  assert.equal(events.some((e) => e.type === 'usage' || e.type === 'context'), false);
  assert.equal(provider.tier, 'demo');
  const started = events.filter((e) => e.type === 'tool.started').map((e) => e.id), ended = events.filter((e) => e.type === 'tool.completed').map((e) => e.id);
  assert.deepEqual(started, ended);
  assert.ok(events.some((e) => e.type === 'tool.completed' && e.exitCode === 1), 'the first test run really fails');
}));

test('it stops at once, in the middle of a sentence', async () => {
  const slow = createDemoProvider(1), folder = tempFolder(), endpoint = await toolEndpoint();
  try {
    writeFileSync(join(folder.path, 'README.md'), '# Hello\n');
    endpoint.answer = () => ({ text: JSON.stringify({ kind: 'plan', request: headline }) });
    const session = await slow.open({ runId: 'r', cwd: folder.path, instructions: '', access: 'read-only', mcpServers: [endpoint.spec], env: cleanEnv(), launch }, { decide: async () => ({ allow: true }) }, new AbortController().signal);
    const stop = new AbortController();
    let last: unknown, at = 0;
    for await (const event of session.prompt([{ type: 'text', text: 'Go' }], stop.signal)) { last = event; if (event.type === 'message.delta' && !at) { at = Date.now(); stop.abort(); } }
    assert.deepEqual(last, { type: 'turn.completed', outcome: { status: 'stopped' } });
    assert.ok(Date.now() - at < 500);
    await session.close();
  } finally { folder.remove(); await endpoint.close(); }
});

});
