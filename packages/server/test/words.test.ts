import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Message } from '@crewline/protocol';
import { commit, gate, makes, plan, planning, read, waitUntil, withCrew, type Crew } from './crewKit.ts';

/** Says it the way the browser does, so that what it is meant as goes along. */
const tell = (c: Crew, jobId: string, text: string, intent?: 'note' | 'change', taskId?: string) => c.act('job.say', { jobId, taskId, text, intent, attachments: [] });
const said = (c: Crew, text: string): Message => c.store.list('message').find((m) => m.text === text)!;
const times = (text: string, part: string): number => text.split(part).length - 1;

describe('words that have to arrive', { concurrency: 6 }, () => {
  for (const when of ['before', 'after'] as const) test(`said while it is planned, ${when} the plan is handed in, they reach the builder once`, async () => {
    const g = gate();
    let heard = '', refused = '', planned = '';
    await withCrew({ crew: ['planner', 'reviewer'], engine: { capabilities: { steer: false } }, scripts: {
      plan: async (agent) => {
        planned += agent.prompt;
        if (when === 'after') { await agent.call('submit_plan', plan([{ key: 'T1' }])); await g.wait(); return; }
        await g.wait();
        refused = (await agent.call('submit_plan', plan([{ key: 'T1' }]))).text;
        await agent.call('submit_plan', plan([{ key: 'T1' }]));
      },
      build: async (agent) => { heard = agent.prompt; return makes({ 'b.txt': 'x\n' })(agent); },
    } }, async (c) => {
      const job = c.ask('Add a button');
      await c.until('it is planned', () => g.reached);
      await tell(c, job.id, 'It must be purple');
      g.open();
      await c.phase('approving');
      if (when === 'before') assert.match(refused, /It must be purple/, 'the planner reads it before its plan is taken');
      else assert.ok(!planned.includes('purple'));
      assert.equal(times(heard, 'It must be purple'), 1);
      assert.equal(said(c, 'It must be purple').delivery, 'delivered');
    })();
  });

  test('said to a planner that waits for an answer, they are the answer', async () => {
    let second = '';
    await withCrew({ crew: ['planner'], scripts: { plan: async (agent) => {
      if (!agent.prompt.includes('The blue one')) { await agent.call('ask', { question: 'Which one?', options: [], suggested: null, why: 'It matters.' }); return; }
      second = agent.prompt;
      await agent.call('submit_plan', plan([{ key: 'T1' }]));
    } } }, async (c) => {
      const job = c.ask('Use the right one');
      await c.decision('question');
      await tell(c, job.id, 'The blue one');
      await c.phase('approving');
      assert.equal(times(second, 'The blue one'), 1);
    })();
  });

  test('as a change to a plan that waits for a yes, they send it back to the planner', async () => {
    await withCrew({ crew: ['planner'], scripts: { plan: async (agent) => { await agent.call('submit_plan', plan(agent.prompt.includes('One task, please') ? [{ key: 'all' }] : [{ key: 'one' }, { key: 'two' }])); } } }, async (c) => {
      const job = c.ask('Both');
      await c.decision('plan');
      await tell(c, job.id, 'One task, please', 'change');
      await c.until('one task', () => c.tasks().length === 1);
    })();
  });

  test('said to the whole job, they reach every open task and start nothing that a person stopped', async () => {
    const g = gate();
    const heard: string[] = [];
    await withCrew({ crew: ['planner'], checks: { Tests: async () => { if (!g.reached) await g.wait(); return null; } }, scripts: {
      plan: planning([{ key: 'one', risk: 'low' }, { key: 'two', risk: 'low', dependsOn: ['one'] }]),
      build: async (agent) => { heard.push(agent.prompt); return makes({ [`${agent.cwd.slice(-6)}.txt`]: `${heard.length}\n` })(agent); },
    } }, async (c) => {
      const job = c.ask('Two things');
      await c.answer('plan', 'start');
      await c.until('one is checked', () => g.reached);
      const [one, two] = ['one', 'two'].map((t) => c.tasks().find((x) => x.title === t)!) as [ReturnType<Crew['task']>, ReturnType<Crew['task']>];
      await c.act('task.stop', { id: two.id });
      await tell(c, job.id, 'Leave the header alone');
      assert.equal(c.task(two.id).hold?.kind, 'paused');
      g.open();
      await c.phase('approving', one.id);
      await c.answer('land', 'merge');
      await c.phase('done', one.id);
      assert.equal(times(heard[1]!, 'Leave the header alone'), 1);
      assert.equal(c.task(two.id).hold?.kind, 'paused', 'still stopped');
      await c.act('task.resume', { id: two.id });
      await c.phase('approving', two.id);
      assert.equal(heard.length, 3);
      assert.equal(times(heard[2]!, 'Leave the header alone'), 1);
    })();
  });

  test('a later attempt with a fresh mind still knows what was said', async () => {
    const heard: string[] = [];
    await withCrew({ checks: { Tests: (at) => (read(at, 'b.txt') === 'x\n' ? 'Red' : null) }, scripts: { build: async (agent) => {
      heard.push(agent.prompt);
      if (heard.length === 1) { await waitUntil(agent, () => agent.notes.length); await makes({ 'b.txt': 'x\n' })(agent); return; }
      if (heard.length === 2) return { status: 'failed', code: 'context-full', message: 'Full' };
      return makes({ 'b.txt': 'y\n' })(agent);
    } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.until('it works', () => c.store.list('run').some((r) => r.status === 'running'));
      await tell(c, job.id, 'Keep it short');
      await c.phase('approving');
      assert.ok(!heard[1]!.includes('Keep it short'), 'the same session knows');
      assert.equal(times(heard[2]!, 'Keep it short'), 1);
    })();
  });

  test('that could not be handed over go with the next turn, all of them', async () => {
    const heard: string[] = [];
    await withCrew({ scripts: { build: async (agent) => { heard.push(agent.prompt); if (heard.length === 1) { await agent.write('b.txt', 'x\n'); await agent.hang(); } return makes({ 'b.txt': 'y\n' })(agent); } } }, async (c) => {
      const provider = c.services.engines.get('claude')!, open = provider.open.bind(provider);
      provider.open = async (...a) => { const s = await open(...a); if (!heard.length) s.steer = async () => { await new Promise((done) => setTimeout(done, 5)); throw new Error('Too late'); }; return s; };
      const job = c.ask('x', { planMode: 'never' });
      await c.until('it works', () => c.store.list('run')[0]?.status === 'running' && heard.length);
      await Promise.all([tell(c, job.id, 'First thing'), tell(c, job.id, 'Second thing')]);
      assert.deepEqual(['First thing', 'Second thing'].map((t) => said(c, t).delivery), ['next-turn', 'next-turn']);
      c.cutOff();
      await c.comeBack();
      await c.phase('approving');
      for (const t of ['First thing', 'Second thing']) { assert.equal(times(heard[1]!, t), 1); assert.equal(said(c, t).delivery, 'delivered'); }
    })();
  });
});

describe('words that change nothing', { concurrency: 6 }, () => {
  test('a thank-you neither sends finished work back nor costs a run', async () => {
    const g = gate();
    await withCrew({ checks: { Tests: async () => { await g.wait(); return null; } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.until('it is checked', () => g.reached);
      await tell(c, job.id, 'Thanks, great work!');
      g.open();
      await c.decision('land');
      await tell(c, job.id, 'Thank you 👍');
      await c.supervisor.stop();
      assert.equal(c.store.list('run').length, 1);
      assert.equal(c.store.list('candidate').length, 1);
      assert.equal(said(c, 'Thank you 👍').delivery, null);
    })();
  });

  test('a note is kept for the next turn, and a change to finished work makes one', async () => {
    const g = gate();
    const heard: string[] = [];
    await withCrew({ checks: { Tests: async () => { await g.wait(); return null; } }, scripts: { build: async (agent) => { heard.push(agent.prompt); return makes({ 'b.txt': `${heard.length}\n` })(agent); } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.until('it is checked', () => g.reached);
      await tell(c, job.id, 'The shop is called Anvil', 'note');
      g.open();
      await c.decision('land');
      assert.equal(heard.length, 1);
      await tell(c, job.id, 'Make it blue', 'change');
      await c.until('newer work', () => c.store.list('candidate').length === 2);
      assert.equal(times(heard[1]!, 'The shop is called Anvil'), 1);
      assert.equal(times(heard[1]!, 'Make it blue'), 1);
      await c.answer('land', 'merge');
      await c.phase('done');
      assert.equal(c.main('b.txt'), '2');
    })();
  });

  test('going with the builder goes with the builder, whatever else was said', async () => {
    let n = 0;
    await withCrew({ crew: ['reviewer'], scripts: {
      build: async (agent) => makes({ 'b.txt': `v${++n}\n` }, { answers: ['R1-1', 'R2-1'].map((findingId) => ({ findingId, answer: 'disputed', why: 'No' })) })(agent),
      review: async (agent) => { await agent.call('submit_review', { criteria: [], findings: [{ severity: 'blocking', claim: 'I do not like it', evidence: { kind: 'criterion', detail: 'A1 no' } }] }); },
    } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      const d = await c.decision('dispute'), before = c.store.list('run').length;
      await c.act('decision.answer', { id: d.id, version: d.version, option: 'builder', text: 'The reviewer is wrong here', comments: [] });
      await c.decision('land');
      assert.equal(c.store.list('run').length, before);
    })();
  });

  test('with a stopped task, a thank-you leaves it and “go on” starts it without more', async () => {
    const g = gate();
    await withCrew({ checks: { Tests: async () => { if (!g.reached) await g.wait(); return null; } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.until('it is checked', () => g.reached);
      await c.act('task.stop', { id: c.task().id });
      g.open();
      await tell(c, job.id, 'thanks');
      assert.equal(c.task().hold?.kind, 'paused');
      await tell(c, job.id, 'Ok, go on');
      await c.decision('land');
      assert.equal(c.store.list('run').length, 1);
    })();
  });
});

test('words that arrive while the work is being handed in are read first', async () => {
  const g = gate();
  const replies: string[] = [];
  await withCrew({ git: (git) => new Proxy(git, { get: (t, k: keyof typeof git) => (k !== 'submit' ? (t[k] as (...a: unknown[]) => unknown).bind(t) : async (...a: Parameters<typeof git.submit>) => { if (!g.reached) await g.wait(); return t.submit(...a); }) }), scripts: { build: async (agent) => {
    await agent.write('b.txt', 'red\n');
    await commit(agent);
    replies.push((await agent.call('submit', { summary: 'Red.' })).text);
    await agent.write('b.txt', 'blue\n');
    await agent.call('submit', { summary: 'Blue.' });
  } } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.until('it is handed in', () => g.reached);
    await tell(c, job.id, 'Make it blue');
    g.open();
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.match(replies[0]!, /Make it blue/);
    assert.equal(c.main('b.txt'), 'blue');
    assert.equal(c.store.list('candidate').length, 1);
  })();
});
