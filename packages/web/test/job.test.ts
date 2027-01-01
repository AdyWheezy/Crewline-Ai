import type { Decision, FileDiff, Finding, Plan, State, Step } from '@crewline/protocol';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstTab, focusOf, tabsOf } from '../src/features/job/focus.ts';
import { carryOnWith, wasMeantForTheLast } from '../src/features/job/bar/answer.ts';
import { groupFiles } from '../src/features/job/changes/groups.ts';
import { bundledLanguages } from '../src/features/job/changes/languages.ts';
import { addNote, draftOf, dropNote, noteLooked, saveDraft } from '../src/features/job/changes/notes.ts';
import { markOf, parsePatch, shorten } from '../src/features/job/changes/patch.ts';
import { addTask, draftFrom, editTask, mayWaitFor, problemOf, removeTask, same, stillWaitsFor, toCommand } from '../src/features/job/plan/draft.ts';
import { clean, linesOf, rollText } from '../src/features/job/work/logLines.ts';
import { caveats, crewLine, decidedLine, mergeState, remarks, standsInTheWay } from '../src/features/job/words.ts';
import { sample, sampleSteps, SAMPLE_PATCH } from '../src/lib/sample.ts';

const NOW = Date.now(), state = (): State => structuredClone(sample('busy', NOW).state);
const tabsFor = (s: State, id: string, wanted: string | null = null) => { const f = focusOf(s, id, wanted, NOW), tabs = tabsOf(s, s.job[id]!, f.tasks); return { f, tabs, first: firstTab(tabs, s.job[id]!, f) }; };

test('a job opens on what matters now', () => {
  const s = state(), first = (id: string) => tabsFor(s, id).first;
  assert.deepEqual(['job_tax', 'job_search', 'job_login', 'job_coupons', 'job_docs', 'job_ai', 'job_dark'].map(first), ['review', 'plan', 'work', 'work', 'review', 'talk', 'work']);
});

test('the page is about the task that needs a person, unless another was asked for', () => {
  const s = state(), open = tabsFor(s, 'job_tax'), merged = tabsFor(s, 'job_tax', 'tsk_tax2');
  assert.equal(open.f.task?.id, 'tsk_tax1');
  assert.equal(open.f.decision?.kind, 'land');
  assert.equal(merged.f.task?.id, 'tsk_tax2');
  assert.equal(merged.f.decision, null, 'a question about another task is never put under this one');
  assert.equal(merged.f.others.length, 1);
});

test('a job with one task hides what has no use', () => {
  const { tabs } = tabsFor(state(), 'job_coupons');
  assert.deepEqual(tabs, ['work', 'talk']);
});

test('reading a patch', () => {
  const [part] = parsePatch(SAMPLE_PATCH);
  assert.ok(part!.lines.some((l) => l.kind === 'add') && part!.lines.some((l) => l.kind === 'del'));
  // Lines that look like the header of a file, and one without a newline at its end.
  const tricky = parsePatch('--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@ top\n--- old\n+++ new\n same\n\\ No newline at end of file\n@@ -10 +10 @@\n-a\n+b\n');
  assert.deepEqual(tricky.map((p) => [p.about, p.start, p.lines.map((l) => `${l.kind}${l.old ?? '-'}${l.now ?? '-'}${l.text}`)]), [['top', 1, ['del1--- old', 'add-1++ new', 'same22same']], ['', 10, ['del10-a', 'add-10b']]]);
  const short = shorten(tricky, 4);
  assert.deepEqual([short.parts.flatMap((p) => p.lines).length, short.more], [4, 1]);
  assert.deepEqual(parsePatch('Binary files differ'), []);
  assert.notEqual(markOf('a'), markOf('b'));
});

test('files are read in a useful order', () => {
  const f = (path: string, more: Partial<FileDiff> = {}): FileDiff => ({ path, oldPath: null, change: 'modified', added: 1, removed: 0, binary: false, generated: false, patch: '', ...more });
  const groups = groupFiles([f('src/b.ts'), f('package-lock.json'), f('src/a.test.ts'), f('src/a.ts'), f('dist/x.js', { generated: true })], ['src/b.ts', 'gone.ts']);
  assert.deepEqual(groups.map((g) => [g.title, g.files.map((x) => x.path), g.folded]), [['Start here', ['src/b.ts'], false], ['The rest', ['src/a.ts'], false], ['Tests', ['src/a.test.ts'], false], ['Written by a tool', ['dist/x.js', 'package-lock.json'], true]]);
});

test('the log at three levels', () => {
  const steps = sampleSteps('run_carts'), none = new Set<string>();
  const summary = linesOf(steps, 'summary', none), all = linesOf(steps, 'everything', none);
  assert.ok(summary.length < all.length);
  assert.equal(all.length, steps.length);
  const roll = summary.find((l) => l.roll)!, opened = linesOf(steps, 'summary', new Set([roll.key]));
  assert.equal(opened.length, summary.length + roll.roll!.length);
  assert.equal(new Set(opened.map((l) => l.key)).size, opened.length, 'every row has its own key');
  const tool = (kind: Step['tool'], title: string, status: Step['status'] = 'ok'): Step => ({ runId: 'r', n: 1, at: '', kind: 'tool', tool: kind, name: null, title, body: null, status, exitCode: null, ms: null });
  assert.equal(rollText([tool('read', 'a'), tool('read', 'a'), tool('search', 'x'), tool('execute', 'npm test', 'failed')]), 'Read 1 file, searched once and ran 1 command. One failed');
  // A progress line that was written over ends as what was last seen of it.
  assert.equal(clean('\u001b[31mred\u001b[0m 10%\r100%\r\nnext'), '100%\r\nnext');
});

test('changing a plan', () => {
  const plan = state().job.job_search!.plan as Plan, d = draftFrom(plan), [one, two] = d.tasks;
  assert.ok(same(d, draftFrom(plan)));
  assert.ok(!mayWaitFor(d, one!.key).some((t) => t.key === two!.key), 'nobody waits in a circle');
  const less = removeTask(d, one!.key);
  assert.ok(less.tasks.every((t) => !t.dependsOn.includes(one!.key)));
  const more = addTask(d), added = more.tasks.at(-1)!;
  assert.ok(!d.tasks.some((t) => t.key === added.key));
  assert.equal(problemOf(more), `Task ${more.tasks.length} needs a name.`);
  const named = editTask(more, added.key, { title: ' Tell people ' });
  assert.equal(problemOf(named), 'Say how you will know that “Tell people” works.');
  const ready = editTask(named, added.key, { acceptance: [{ id: 'n1', text: 'A note is shown', proof: 'person' }, { id: 'n2', text: ' ', proof: 'test' }] });
  assert.equal(problemOf(ready), null);
  const sent = toCommand('job_search', ready).tasks!.at(-1)!;
  assert.deepEqual([sent.title, sent.goal, sent.acceptance.length], ['Tell people', 'Tell people', 1]);
});

test('notes wait until they are sent', () => {
  addNote('c1', { path: 'a.ts', line: 3, text: 'one' }); addNote('c1', { path: 'a.ts', line: null, text: 'two' });
  saveDraft('c1', { text: 'and this' });
  dropNote('c1', 1);
  addNote('c1', { path: 'b.ts', line: 1, text: 'three' });
  assert.deepEqual(draftOf('c1').comments.map((c) => c.text), ['two', 'three']);
  assert.equal(new Set(draftOf('c1').comments.map((c) => c.id)).size, 2);
  assert.equal(draftOf('c2').text, '');
  noteLooked('t', 'c1');
});

test('what a person is told before and after a merge', () => {
  const s = state(), t = s.task.tsk_tax1!, c = s.candidate.cnd_tax1!, p = s.project.prj_shop!;
  assert.equal(crewLine(s, s.job.job_tax!, [t]), 'Built by Atlas (Claude), reviewed by Quill (Codex)');
  assert.deepEqual(caveats([{ criterion: t.contract.acceptance[0]!, state: 'not_shown', why: '', files: [], checkId: null }] as never, c, p, s), ["What you asked for isn't shown to work", "Lint failed, but isn't required"]);
  assert.deepEqual(standsInTheWay(s, { ...t, phase: 'reviewing' }, c, p), ['Quill is still reviewing it']);
  assert.equal(mergeState(s, s.task.tsk_tax2!, NOW, 'mem_robin')!.title, 'Merged into main');
  assert.equal(mergeState(s, { ...t, phase: 'landing' }, NOW, 'mem_robin')!.about, 'Waiting for its turn. One thing merges at a time.');
  const d: Decision = { ...s.decision.dec_tax!, status: 'answered', answer: { option: 'merge', text: null, by: 'mem_robin', at: '' } };
  assert.equal(decidedLine(s, d, 'mem_robin'), 'You approved merging “Round tax once, on the total”');
});

test('the summary leaves out an agent talking to Crewline, unless it went wrong', () => {
  const step = (n: number, more: Partial<Step>): Step => ({ runId: 'run_1', n, at: new Date(NOW).toISOString(), kind: 'tool', tool: 'mcp', name: null, title: '', body: null, status: 'ok', exitCode: null, ms: null, ...more });
  const steps = [step(1, { name: 'get_brief', title: 'Read the brief' }), step(2, { tool: 'read', title: 'a.ts' }), step(3, { title: 'crewline: submit' }), step(4, { tool: 'read', title: 'b.ts' })];
  const said = linesOf(steps, 'summary', new Set());
  assert.deepEqual(said.map((l) => l.roll && rollText(l.roll)), ['Read 2 files']);
  assert.equal(linesOf(steps, 'steps', new Set()).length, 4, 'nothing is hidden from who wants to see the steps');
  assert.equal(linesOf([step(1, { title: 'crewline: submit', status: 'failed' })], 'summary', new Set()).length, 1);
});

test('every language on the list is there, under the name the viewer asks for', async () => {
  for (const [name, load] of Object.entries(bundledLanguages)) {
    const all = (await load()).default as { name: string; aliases?: string[] }[];
    assert.ok(all.some((g) => g.name === name || g.aliases?.includes(name) || name.startsWith('tf')), name);
  }
});

test('a double click never decides twice, and a quick first click is never lost', () => {
  const late = (e: { detail: number; pointerType?: string }, ms: number): boolean => wasMeantForTheLast(e, 1000, 1000 + ms);
  assert.equal(late({ detail: 1, pointerType: 'mouse' }, 5), false);
  assert.equal(late({ detail: 2, pointerType: 'mouse' }, 5000), true);
  assert.deepEqual([100, 400].map((ms) => late({ detail: 1, pointerType: 'touch' }, ms)), [true, false]);
  assert.deepEqual([400, 800].map((ms) => late({ detail: 0 }, ms)), [true, false], 'a key that is held down');
});

test('a plan stops saying what a task waits for once that has merged', () => {
  const s = state(), plan = draftFrom(s.job.job_search!.plan as Plan), last = plan.tasks[4]!;
  const phases = (...done: number[]) => plan.tasks.map((t, i) => ({ title: t.title, phase: done.includes(i) ? 'done' as const : 'building' as const }));
  assert.deepEqual(stillWaitsFor(plan, last, []), last.dependsOn, 'before the start it waits for all of them');
  assert.deepEqual(stillWaitsFor(plan, last, phases(1)), ['t3']);
  assert.deepEqual(stillWaitsFor(plan, last, phases(1, 2)), []);
});

test('carrying on starts the one task somebody stopped, or the whole job when that is paused', () => {
  const s = state(), job = s.job.job_carts!, task = s.task.tsk_cartsc!;
  assert.deepEqual(carryOnWith({ ...job, paused: false }, task), ['task.resume', { id: task.id }]);
  assert.deepEqual(carryOnWith({ ...job, paused: true }, task), ['job.pause', { id: job.id, paused: false }]);
});

test('the summary of a review says so when Crewline left something for a person to judge', () => {
  const f = (severity: 'blocking' | 'advice', confirmed: boolean | null): Finding => ({ id: 'f', severity, topic: 'correctness', file: null, line: null, claim: 'x', evidence: { kind: 'failing_command', detail: 'x' }, confirmed, answer: null, waivedBy: null }) as unknown as Finding;
  assert.equal(remarks([]), 'Nothing to remark on.');
  assert.equal(remarks([f('advice', null), f('blocking', false)]), '2 remarks, none in the way of merging.');
  assert.equal(remarks([f('blocking', true), f('advice', null)]), '2 remarks, 1 in the way of merging.');
  assert.equal(remarks([f('blocking', null)]), '1 remark, for you to judge.');
  assert.equal(remarks([f('blocking', true), f('blocking', null)]), '2 remarks, 1 in the way of merging, 1 for you to judge.');
});
