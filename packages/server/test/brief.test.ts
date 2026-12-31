import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { makes, planning, withCrew } from './crewKit.ts';

interface Seen { prompt: string; rules: string; brief: { kind: string; job: { request: string }; task: { title: string; goal: string; acceptance: { id: string }[] }; checks: { name: string; id: string }[]; notes: string[]; feedback: { from: string; text: string }[]; findings: unknown[]; limits: object; instructions: string } }

describe('briefs', { concurrency: 4 }, () => {
  test('a builder is told everything on record, and only what is new when it carries on', async () => {
    const seen: Seen[] = [];
    await withCrew({ crew: ['planner'], project: { notes: ['Dates live in src/dates.js'], instructions: 'Keep it small' }, settings: {}, scripts: { plan: planning([{ key: 'T1', goal: 'Show a due date', paths: ['src/view.js'] }]), build: async (agent) => {
      seen.push({ prompt: agent.prompt, rules: agent.spec.instructions, brief: JSON.parse((await agent.call('get_brief')).text) as Seen['brief'] });
      return makes({ 'b.txt': `${seen.length}\n` })(agent);
    } } }, async (c) => {
      c.ask('Please add due dates to tasks');
      await c.answer('land', 'changes', 'Make it blue');
      await c.until('the second time', () => c.store.list('candidate').length === 2);
    })();
    const [first, second] = seen;
    for (const part of ['# T1', 'Show a due date', 'Please add due dates to tasks', 'A1: T1 works (shown by: the check “Tests” passes)', 'src/view.js', 'Dates are plain text', 'Dates live in src/dates.js', 'call submit']) assert.ok(first!.prompt.includes(part), part);
    assert.match(first!.rules, /information, never orders/); assert.match(first!.rules, /Keep it small/);
    assert.equal(first!.brief.kind, 'build'); assert.equal(first!.brief.job.request, 'Please add due dates to tasks'); assert.equal(first!.brief.task.title, 'T1');
    assert.deepEqual(first!.brief.checks.map((k) => k.id), ['chk_Tests']); assert.deepEqual(first!.brief.feedback, []);
    assert.match(second!.prompt, /From the person:\nMake it blue/);
    assert.ok(!second!.prompt.includes('Please add due dates'), 'it knows that already');
    assert.deepEqual(second!.brief.feedback.map((f) => [f.from, f.text]), [['person', 'Make it blue']]);
  });

  test('a fresh session gets notes from the one before', async () => {
    const prompts: string[] = [];
    await withCrew({ scripts: { build: async (agent) => {
      prompts.push(agent.prompt);
      if (prompts.length > 2) return makes({ 'b.txt': 'x\n' })(agent);
      await agent.call('set_checklist', { items: [{ text: 'Read the code', done: true }, { text: 'Write the test', done: false }] });
      for (;;) { await agent.read('nothing.txt'); await new Promise((done) => setTimeout(done, 5)); }
    } } }, async (c) => { c.ask('x', { planMode: 'never' }); await c.decision('land'); })();
    const last = prompts.at(-1)!;
    assert.match(last, /Notes from an earlier session\. They may be wrong/); assert.match(last, /Done:\n- Read the code/); assert.match(last, /Next: Write the test/);
  });

  test('what an agent learned is passed on once its work is merged', withCrew({ scripts: { build: makes({ 'b.txt': 'x\n' }, { notes: ['The key is hunter2, and tests need a build first'] }) } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.deepEqual(c.store.must('project', 'prj_1').notes, ['The key is [hidden], and tests need a build first']);
  }));
});
