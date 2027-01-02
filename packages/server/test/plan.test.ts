import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { submitPlan } from '@crewline/protocol/agent-tools';
import { planProblems, toPlan } from '../src/engine/planRules.ts';
import { makes, plan, planning, withCrew } from './crewKit.ts';

const project = { checks: [{ id: 'chk_Tests', name: 'Tests', command: 'x', required: true, timeoutSec: 1, version: 1, approvedBy: 'mem_1' }], exclusivePaths: ['db/**'], checkWith: { preset: 'important' as const, protectedPaths: ['auth/**'], dependencies: true } };
const problems = (tasks: Parameters<typeof plan>[0], p = project): string => planProblems(submitPlan.parse(plan(tasks)), p).join('\n');

describe('plans', { concurrency: 6 }, () => {
  test('code finds what is wrong with a plan', () => {
    assert.equal(problems([{ key: 'a' }, { key: 'b', dependsOn: ['a'] }]), '');
    assert.match(problems([{ key: 'a', dependsOn: ['b'] }, { key: 'b', dependsOn: ['a'] }]), /circle/);
    assert.match(problems([{ key: 'a', dependsOn: ['zz'] }]), /zz, which isn't another task/);
    assert.match(problems([{ key: 'a' }, { key: 'a' }]), /Two tasks have the key a/);
    assert.match(problems([{ key: 'a', proof: 'check:nope' }]), /no check called nope.*check:chk_Tests/);
    assert.match(problems([{ key: 'a', proof: 'test' }], { ...project, checks: [] }), /a test proves nothing here/);
    const api = { name: 'save()', shape: '(x: string) => void' };
    assert.match(problems([{ key: 'a' }, { key: 'b', dependsOn: ['a'], consumes: [{ name: 'save()', from: 'a' }] }]), /a doesn't say it provides that/);
    assert.match(problems([{ key: 'a', provides: [api] }, { key: 'b', consumes: [{ name: 'save()', from: 'a' }] }]), /has to depend on a/);
    assert.equal(problems([{ key: 'a', provides: [api] }, { key: 'b', dependsOn: ['a'], consumes: [{ name: 'save()', from: 'a' }] }]), '');
    assert.match(problems([{ key: 'a', paths: ['db/one.sql'] }, { key: 'b', paths: ['db/two.sql'] }]), /both change db\/\*\*/);
    assert.equal(problems([{ key: 'a', paths: ['db/one.sql'] }, { key: 'b', paths: ['db/two.sql'], dependsOn: ['a'] }]), '');
    assert.equal(submitPlan.safeParse(plan(Array.from({ length: 8 }, (_, i) => ({ key: `t${i}` })))).success, false);
  });

  test('a plan cannot talk down a protected path', () => {
    assert.equal(toPlan(submitPlan.parse(plan([{ key: 'a', risk: 'low', paths: ['auth/login.ts'] }])), project, 1).tasks[0]!.contract.risk, 'high');
  });

  test('a plan with several tasks waits for a person, then runs in order', withCrew({ crew: ['planner', 'reviewer'], scripts: { plan: planning([{ key: 'one', risk: 'low' }, { key: 'two', risk: 'low', dependsOn: ['one'] }]), build: async (agent) => makes({ [`${/Do (\w+)/.exec(agent.prompt)![1]}.txt`]: 'x\n' })(agent) } }, async (c) => {
    const job = c.ask('Both');
    const d = await c.decision('plan');
    assert.equal(c.tasks().length, 0);
    assert.match(d.detail, /1\. one\n2\. two/);
    await c.answer('plan', 'start');
    await c.until('all is done', () => c.store.must('job', job.id).state === 'done');
    const landed = c.store.list('landing', '1 order by id').map((l) => c.store.must('task', l.taskId).title);
    assert.deepEqual(landed, ['one', 'two']);
    const two = c.tasks().find((t) => t.title === 'two')!, start = c.events.findIndex((e) => e.type === 'attempt.started' && e.taskId === two.id);
    assert.ok(start > c.events.findIndex((e) => e.type === 'landing.landed'), 'two starts from a main that has one in it');
    assert.match(c.store.must('job', job.id).summary!, /Merged 2 tasks into main/);
  }));

  test('a high-risk task, or a person who wants to see every plan, always waits', async () => {
    for (const [risk, planMode] of [['high', 'auto'], ['low', 'always']] as const) await withCrew({ crew: ['planner'], scripts: { plan: planning([{ key: 'one', risk }]) } }, async (c) => { c.ask('x', { planMode }); await c.decision('plan'); assert.equal(c.tasks().length, 0); })();
  });

  test('a bad plan gets one chance to be put right, and a planner who fails is not in the way', async () => {
    const said: string[] = [];
    await withCrew({ crew: ['planner'], scripts: { plan: async (agent) => {
      const bad = await agent.call('submit_plan', plan([{ key: 'a', proof: 'check:nope' }]));
      said.push(bad.text);
      await agent.call('submit_plan', plan([{ key: 'a' }]));
    } } }, async (c) => { c.ask('x'); await c.decision('land'); assert.match(said[0]!, /no check called nope/); assert.equal(c.task().title, 'a'); })();
    await withCrew({ crew: ['planner'], scripts: { plan: async () => { throw new Error('boom'); } } }, async (c) => {
      c.ask('Do the thing');
      const d = await c.decision('plan');
      assert.match(d.detail, /The planner couldn't make a plan, so this is the whole request as one task/);
      await c.answer('plan', 'start');
      await c.decision('land');
      assert.equal(c.task().contract.goal, 'Do the thing');
    })();
  });

  test('a plan can be sent back with words, and a planner can ask first', withCrew({ crew: ['planner'], scripts: { plan: async (agent) => {
    if (!agent.prompt.includes('Which database')) { await agent.call('ask', { question: 'Which database?', options: ['A', 'B'], suggested: 'A', why: 'It matters' }); return; }
    assert.match(agent.prompt, /Which database\?: B/);
    await agent.call('submit_plan', plan(agent.prompt.includes('make it one task') ? [{ key: 'all' }] : [{ key: 'one' }, { key: 'two' }]));
  } } }, async (c) => {
    c.ask('x');
    await c.answer('question', 'a2');
    await c.answer('plan', 'changes', 'make it one task');
    await c.until('one task', () => c.tasks().length === 1);
    assert.equal(c.task().title, 'all');
  }));

  test('without anyone to build, the job says so and starts when there is', withCrew({}, async (c) => {
    const agent = c.store.must('agent', 'agt_1');
    c.store.commit({ type: 'test', text: '' }, (w) => w.set('agent', agent, { archivedAt: new Date().toISOString() }));
    c.ask('x', { planMode: 'never' });
    assert.match((await c.decision('environment')).title, /no builder/);
    c.store.commit({ type: 'test', text: '', actor: { kind: 'person', id: 'mem_1', name: 'Robin' } }, (w) => w.set('agent', c.store.must('agent', 'agt_1'), { archivedAt: null }));
    await c.decision('land');
  }));
});
