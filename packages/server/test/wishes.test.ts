import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Script } from '@crewline/adapters/demo';
import { gate, makes, planning, waitUntil, withCrew, type Crew } from './crewKit.ts';

const wait = (ms = 80): Promise<void> => new Promise((done) => setTimeout(done, ms));
/** Makes it blue once somebody has said so, in this turn or an earlier one. */
const painter: Script = async (agent) => makes({ 'b.txt': agent.prompt.includes('make it blue') || (await agent.peek('b.txt')) === 'blue\n' ? 'blue\n' : `red ${agent.prompt.length}\n` })(agent);

describe('what a person says', { concurrency: 6 }, () => {
  for (const phase of ['proving', 'reviewing', 'landing'] as const) test(`while the work is ${phase} reaches the agent before anything is merged`, async () => {
    const g = gate();
    let slow = false, at: Crew | undefined;
    const here = (): boolean => slow && at?.tasks()[0]?.phase === phase;
    await withCrew({ crew: ['planner', 'reviewer'], project: { checkWith: { preset: 'problems', protectedPaths: [], dependencies: true } }, checks: { Tests: async () => { if (phase !== 'reviewing' && here()) await g.wait(); return null; } }, scripts: {
      plan: planning([{ key: 'T1', risk: 'normal' }]), build: painter,
      review: async (agent) => { if (phase === 'reviewing' && here()) { g.reached = true; await agent.hang(); } await agent.call('submit_review', { criteria: [], findings: [] }); },
    } }, async (c) => {
      at = c; slow = true;
      if (phase === 'landing') c.store.onEvent((e) => { if (e.type === 'review.clear') c.small!.person({ [`other${e.seq}.txt`]: 'x' }); });
      const job = c.ask('Paint it');
      await c.until(`it is ${phase}`, () => g.reached);
      await c.say(job.id, 'Please make it blue');
      slow = false; g.open();
      await c.until('it is merged', () => c.store.must('job', job.id).state === 'done');
      assert.equal(c.main('b.txt'), 'blue');
      assert.equal(c.merges(), 1);
      assert.equal(c.store.list('candidate').length, 2);
      assert.deepEqual(c.task().feedback, []);
    })();
  });

  test('to a whole job reaches the tasks nobody is working on yet too', async () => {
    let go = false;
    const heard: string[] = [];
    await withCrew({ crew: ['planner', 'reviewer'], scripts: { plan: planning([{ key: 'one', risk: 'low' }, { key: 'two', risk: 'low', dependsOn: ['one'] }]), build: async (agent) => {
      heard.push(agent.prompt);
      await waitUntil(agent, () => go);
      return makes({ [`${heard.length}.txt`]: 'x\n' })(agent);
    } } }, async (c) => {
      const job = c.ask('Both');
      await c.answer('plan', 'start');
      await c.until('one works', () => c.store.list('run', `status = 'running'`).some((r) => r.kind === 'build'));
      await c.say(job.id, 'Use metric units');
      go = true;
      await c.until('both are merged', () => c.store.must('job', job.id).state === 'done');
      assert.ok(!heard[0]!.includes('Use metric units'));
      assert.match(heard.at(-1)!, /Use metric units/);
    })();
  });

  test('in the moment an agent starts is not lost', async () => {
    let open!: (text: string) => void;
    const file = new Promise<string>((done) => { open = done; });
    await withCrew({ attached: { fil_1: file }, scripts: { build: painter } }, async (c) => {
      const job = c.ask('x', { planMode: 'never', attachments: [{ id: 'fil_1', name: 'plan.txt', mime: 'text/plain', size: 3 }] });
      await c.until('its folder is ready', () => c.store.list('attempt')[0]?.worktree);
      await wait(20);
      await c.say(job.id, 'Please make it blue');
      open('The file');
      await c.until('blue is ready', () => c.open('land').some((d) => d.candidateId === c.store.list('candidate', '1 order by id').at(-1)!.id) && c.store.list('candidate').length);
      await c.answer('land', 'merge');
      await c.phase('done');
      assert.equal(c.main('b.txt'), 'blue');
    })();
  });

  test('as a second question while the first is being answered is answered too, also after a crash', async () => {
    const g = gate();
    let slow = true;
    await withCrew({ scripts: { chat: async (agent) => { const q = /The person asks:\n(.+)/.exec(agent.prompt)![1]!; if (slow) { g.reached = true; await agent.hang(); } return `About ${q}`; } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.decision('land');
      await c.say(job.id, 'apples?');
      await c.until('the first is looked at', () => g.reached);
      await c.say(job.id, 'pears?');
      c.cutOff(); slow = false;
      await c.comeBack();
      const said = (t: string): boolean => c.store.list('message', 'jobId = ?', job.id).filter((m) => m.text === t).length === 1;
      await c.until('both are answered', () => said('About apples?') && said('About pears?'));
      assert.ok(c.store.list('message', 'jobId = ?', job.id).filter((m) => m.from.kind === 'person').every((m) => m.delivery === 'delivered'));
    })();
  });

  test('can still be a question about a job that is paused', withCrew({ scripts: { chat: async () => 'It is paused.' } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.decision('land');
    await c.act('job.pause', { id: job.id, paused: true });
    await c.say(job.id, 'What is going on?');
    await c.until('the answer', () => c.store.list('message', 'jobId = ?', job.id).some((m) => m.text === 'It is paused.'));
  }));

  for (const [option, sentBack] of [['a1', false], ['a2', true]] as const) test(`as a late answer ${sentBack ? 'that differs from what was assumed changes the work' : 'that is what was assumed changes nothing'}`, withCrew({ scripts: { build: async (agent) => {
    if (!agent.prompt.includes('The answer')) await agent.call('ask', { question: 'Tabs or spaces?', options: ['Spaces', 'Tabs'], suggested: 'Spaces', why: 'Taste', blocking: false });
    return makes({ 'b.txt': agent.prompt.includes('The answer: Tabs') ? 'tabs\n' : 'spaces\n' })(agent);
  } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const first = await c.decision('land');
    await c.answer('question', option);
    if (sentBack) await c.until('newer work', () => c.open('land').some((d) => d.candidateId !== first.candidateId)); else { await wait(); assert.equal(c.store.list('run').length, 1); }
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('b.txt'), sentBack ? 'tabs' : 'spaces');
  }));

  test('about one question leaves the other one open', withCrew({ scripts: { build: async (agent) => {
    if (agent.prompt.includes('You asked: Red?')) return makes({ 'b.txt': 'x\n' })(agent);
    await agent.call('ask', { question: 'Big?', options: ['Yes', 'No'], suggested: 'Yes', why: 'It matters.', blocking: false });
    await agent.call('ask', { question: 'Red?', options: ['Yes', 'No'], suggested: null, why: 'It matters.' });
  } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.held('question');
    await c.answer('question', 'a1', null, c.open('question').find((d) => d.title === 'Red?')!.id);
    assert.match((await c.decision('land')).detail, /Assumed without an answer:\n- Big\? Yes/);
    assert.equal(c.open('question').length, 1);
  }));

  test('to the planner is known to the builder', async () => {
    let brief = '', prompt = '';
    await withCrew({ crew: ['planner'], scripts: {
      plan: async (agent) => { if (!agent.prompt.includes('Which database')) { await agent.call('ask', { question: 'Which database?', options: ['A', 'B'], suggested: 'A', why: 'It matters.' }); return; } return planning([{ key: 'T1' }])(agent); },
      build: async (agent) => { prompt = agent.prompt; brief = (await agent.call('get_brief')).text; return makes({ 'b.txt': 'x\n' })(agent); },
    } }, async (c) => {
      c.ask('x');
      await c.answer('question', 'a2');
      await c.decision('land');
      assert.match(prompt, /Which database\? B/);
      assert.deepEqual((JSON.parse(brief) as { answers: unknown[] }).answers, [{ question: 'Which database?', answer: 'B' }]);
    })();
  });

  test('with a file is sent along, now or with the next turn, and to the planner', async () => {
    const seen: string[] = [];
    const file = (id: string) => ({ id, name: `${id}.txt`, mime: 'text/plain', size: 3 });
    let go = false;
    await withCrew({ crew: ['planner'], attached: { fil_1: 'FIRST', fil_2: 'SECOND', fil_3: 'THIRD' }, engine: { capabilities: { steer: false } }, scripts: {
      plan: async (agent) => { seen.push(agent.prompt); return planning([{ key: 'T1' }])(agent); },
      build: async (agent) => {
        seen.push(agent.prompt);
        if (seen.length === 2) { await agent.write('b.txt', 'x\n'); await waitUntil(agent, () => go); seen.push((await agent.call('set_checklist', { items: [] })).text); }
        return makes({ 'b.txt': `${seen.length}\n` })(agent);
      },
    } }, async (c) => {
      const job = c.ask('x', { attachments: [file('fil_1')] });
      await c.until('it works', () => seen.length === 2 && c.store.list('run', `status = 'running'`).length);
      await c.say(job.id, 'Like this', null, [file('fil_2')]);
      go = true;
      await c.decision('land');
      await c.act('task.stop', { id: c.task().id }).catch(() => {});
      assert.match(seen[0]!, /FIRST/); assert.match(seen[1]!, /FIRST/); assert.match(seen[2]!, /Like this[^]*SECOND/);
      await c.say(job.id, 'And so', c.task().id, [file('fil_3')]);
      await c.until('it is passed on', () => seen.length === 4 && c.open('land').length);
      assert.match(seen[3]!, /And so/); assert.match(seen[3]!, /THIRD/); assert.ok(!seen[3]!.includes('FIRST'), 'that session has it already');
    })();
  });

  test('and was attached is sent again to a session that starts afresh', async () => {
    const seen: string[] = [];
    await withCrew({ attached: { fil_1: 'FIRST' }, scripts: { build: async (agent) => { seen.push(agent.prompt); if (seen.length === 1) return { status: 'failed', code: 'context-full', message: 'Full' }; return makes({ 'b.txt': 'x\n' })(agent); } } }, async (c) => {
      c.ask('x', { planMode: 'never', attachments: [{ id: 'fil_1', name: 'a.txt', mime: 'text/plain', size: 3 }] });
      await c.decision('land');
      assert.equal(seen.length, 2);
      for (const p of seen) assert.match(p, /FIRST/);
    })();
  });
});
