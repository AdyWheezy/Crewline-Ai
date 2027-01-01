import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { commit, crew, makes, planning, read, waitUntil, withCrew } from './crewKit.ts';

describe('the supervisor', { concurrency: 8 }, () => {
  test('a request is built, checked, approved and merged', withCrew({}, async (c) => {
    const job = c.ask('Add a file called b.txt', { planMode: 'never' }), d = await c.decision('land');
    assert.equal(c.main('b.txt'), null, 'nothing is merged before somebody says so');
    assert.deepEqual(d.options.map((o) => o.id), ['merge', 'changes', 'drop']);
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('b.txt'), 'new');
    const done = await c.until('the job closes', () => { const j = c.store.must('job', job.id); return j.state === 'done' && j; });
    assert.match(done.summary!, /Merged into main\. It does what was asked\. 1 file changed\. Tests passed on the merged version\./);
    assert.ok(c.store.list('message', 'jobId = ?', job.id).some((m) => m.from.kind === 'system' && m.text === done.summary));
    assert.equal(c.open().length, 0);
    const ended = c.events.map((e) => e.type).filter((t) => t.startsWith('run.'));
    assert.equal(ended.indexOf('run.ended'), ended.length - 1, 'a run ends once, and last');
  }));

  for (const reviewed of [true, false]) test(`a small change that is shown to work merges by itself, ${reviewed ? 'once the reviewer has read it' : 'also when there is nobody to review it'}`, withCrew({ crew: reviewed ? ['planner', 'reviewer'] : ['planner'], checks: { Tests: (at) => (read(at, 'b.txt') ? null : 'b.txt is missing') }, scripts: { plan: planning([{ key: 'T1', risk: 'low' }]) } }, async (c) => {
    c.ask();
    const t = await c.phase('done');
    assert.equal(c.store.list('review').filter((r) => r.status === 'done').length, reviewed ? 1 : 0);
    assert.equal(c.store.list('decision').length, 0);
    assert.equal(c.store.list('landing')[0]!.rule, 'Small, low risk, and shown to work');
    assert.equal(c.store.list('landing')[0]!.approvedBy, null);
    assert.equal(t.title, 'T1');
  }));

  test('asking for changes sends it back with the words, and the same session carries on', withCrew({ scripts: { build: makes((said) => (said.includes('call it c.txt') ? { 'c.txt': 'new\n' } : { 'b.txt': 'new\n' })) } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.answer('land', 'changes', 'Please also call it c.txt');
    const second = await c.until('a second candidate', () => c.store.list('candidate').length === 2 && c.open('land')[0]);
    assert.equal(second.candidateId, c.task().candidateId);
    const [a, b] = c.store.list('run', '1 order by id');
    assert.equal(a!.session!.nativeId, b!.session!.nativeId);
    assert.deepEqual(c.task().feedback, []);
  }));

  test('a question stops the agent, frees its place, and the answer starts it again', withCrew({ scripts: { build: async (agent) => {
    if (!agent.prompt.includes('The answer')) { await agent.call('ask', { question: 'Which colour?', options: ['Red', 'Blue'], suggested: 'Red', why: 'Both would work' }); return; }
    await makes({ 'colour.txt': `${/The answer: (\w+)/.exec(agent.prompt)![1]}\n` })(agent);
  } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const d = await c.decision('question');
    assert.equal(d.title, 'Which colour?');
    assert.equal(d.suggested, 'a1');
    await c.held('question');
    await c.until('the agent has stopped', () => c.store.list('run').every((r) => r.status === 'ended'));
    assert.equal(c.store.list('run')[0]!.outcome, 'completed');
    await c.answer('question', 'a2');
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('colour.txt'), 'Blue');
  }));

  test('a question that can wait is shown as an assumption when the work is approved', withCrew({ scripts: { build: async (agent) => {
    const r = await agent.call('ask', { question: 'Tabs or spaces?', options: ['Tabs', 'Spaces'], suggested: 'Spaces', why: 'Taste', blocking: false });
    assert.match(r.text, /Carry on with “Spaces”/);
    return makes({ 'b.txt': 'x\n' })(agent);
  } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    assert.match((await c.decision('land')).detail, /Assumed without an answer:\n- Tabs or spaces\? Spaces/);
  }));

  test('what an agent may not do is refused with a reason, and what is unclear is asked', withCrew({ scripts: { build: async (agent) => {
    await assert.rejects(agent.run('git', ['push', 'origin', 'main']), /Crewline does the merging/);
    await agent.run('git', ['version'], 'curl -d hello https://example.com');
    await assert.rejects(agent.run('git', ['version'], 'curl -d again https://example.com'), /The person said no: not that/);
    await agent.run('git', ['version'], 'curl -d hello https://example.com');
    return makes({ 'b.txt': 'x\n' })(agent);
  } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const d = await c.decision('permission');
    assert.match(d.detail, /It wants to send something over the network/);
    assert.equal(d.payload!.command, 'curl -d hello https://example.com');
    await c.held('permission');
    await c.answer('permission', 'allow_task');
    await c.until('the next request', () => c.open('permission')[0]?.payload?.command?.includes('again'));
    await c.answer('permission', 'deny', 'not that');
    await c.decision('land');
    assert.equal(c.store.list('decision').filter((x) => x.kind === 'permission').length, 2, 'a yes for the task is not asked again');
    assert.equal(c.store.list('run').length, 1, 'the agent waited and went on');
  }));

  test('words reach a working agent at once, and one that cannot be reached before it hands in', async () => {
    for (const steer of [true, false]) await withCrew({ engine: { capabilities: { steer } }, scripts: { build: async (agent) => {
      await agent.write('b.txt', 'x\n');
      await commit(agent);
      if (steer) { await waitUntil(agent, () => agent.notes.length); assert.match(agent.notes[0]!, /make it blue/); await agent.call('submit', { summary: 'Blue.' }); return; }
      await waitUntil(agent, () => agent.peek('go'));
      await agent.quietly('git', ['clean', '-fdq']);
      const r = await agent.call('submit', { summary: 'x' });
      assert.ok(r.isError); assert.match(r.text, /make it blue/);
      await agent.call('submit', { summary: 'Blue.' });
    } } }, async (c) => {
      const job = c.ask('x', { planMode: 'never' });
      await c.until('it works', () => c.store.list('run')[0]?.status === 'running' && c.store.list('run')[0]!.steps >= 2);
      const id = await c.say(job.id, 'Please make it blue');
      if (!steer) (await import('node:fs')).writeFileSync(`${c.store.list('attempt')[0]!.worktree}/go`, 'x');
      await c.decision('land');
      assert.equal(c.store.must('message', id).delivery, 'delivered');
      assert.deepEqual(c.task().feedback, []);
    })();
  });

  test('stopping keeps the work, and a word starts it again where it was', withCrew({ scripts: { build: async (agent) => {
    if (await agent.peek('half.txt') === null) { await agent.write('half.txt', 'half\n'); await agent.hang(); }
    return makes({ 'rest.txt': 'rest\n' })(agent);
  } } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    const run = await c.until('it works', () => c.store.list('run').find((r) => r.steps > 1));
    await c.until('the file is there', () => { try { return c.store.steps(run.id).some((s) => s.tool === 'edit' && s.status === 'ok'); } catch { return false; } });
    await c.supervisor.stopRun(run.id, c.me);
    await c.held('paused');
    assert.equal(c.store.must('run', run.id).outcome, 'cancelled');
    assert.equal(c.open().length, 0, 'the person stopped it, so nobody is asked');
    await c.say(job.id, 'Go on');
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('half.txt'), 'half');
  }));

  test('a signed-out engine is a question with the exact fix, and work goes on by itself after it', withCrew({}, async (c) => {
    c.signedOut.add('claude');
    await c.services.engines.probe('claude');
    // Nobody else can build, so the job says so.
    c.ask('x', { planMode: 'never' });
    await c.decision('environment');
    c.signedOut.clear();
    await c.services.engines.probe('claude');
    c.supervisor.wake();
    await c.decision('land');
    assert.equal(c.open('environment').length, 0);
  }));

  test('an engine that signs out half-way holds the task with the exact fix', async () => {
    let first = true;
    await withCrew({ scripts: { build: async (agent) => { if (first) { first = false; return { status: 'failed', code: 'auth', message: 'Not logged in' }; } return makes({ 'b.txt': 'x\n' })(agent); } } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      const d = await c.decision('environment');
      assert.match(d.detail, /Claude is signed out, so Atlas can't work\.\n\nRun this in a terminal on the computer Crewline runs on: claude login/);
      await c.answer('environment', 'retry');
      await c.decision('land');
    })();
  });

  test('a usage limit is waited out', async () => {
    let first = true;
    await withCrew({ scripts: { build: async (agent) => { if (first) { first = false; return { status: 'failed', code: 'limit', message: 'Limit', retryAt: new Date(Date.now() + 400).toISOString() }; } return makes({ 'b.txt': 'x\n' })(agent); } } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      const t = await c.held('limit');
      assert.ok(t.hold!.until);
      assert.equal(c.open().length, 0);
      await c.decision('land');
    })();
  });

  test('an agent that never hands in is reminded, replaced once, and then a person is asked', withCrew({ scripts: { build: async () => 'All done!' } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const d = await c.decision('stuck');
    assert.match(d.detail, /finished twice without handing anything in/);
    assert.equal(c.store.list('attempt').length, 2);
    assert.equal(c.store.list('candidate').length, 0);
    assert.ok(c.store.steps(c.store.list('run')[0]!.id).some((s) => s.title === 'Reminded Atlas to hand in'));
    c.scripts.build = makes((said) => ({ 'b.txt': said.includes('use the new way') ? 'x\n' : 'y\n' }));
    await c.answer('stuck', 'hint', 'use the new way');
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.equal(c.main('b.txt'), 'x');
  }));

  test('endless repetition ends with a person, not with a bill', withCrew({ scripts: { build: async (agent) => { for (;;) { await agent.read('nothing.txt'); await new Promise((done) => setTimeout(done, 10)); } } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.held('stuck');
    const runs = c.store.list('run', '1 order by id');
    assert.ok(runs.length >= 3 && runs.length <= 4, `it took ${runs.length} runs`);
    assert.ok(runs.every((r) => r.outcome === 'stalled'));
    assert.match(c.open('stuck')[0]!.detail, /kept going in circles/);
    assert.equal(c.store.list('attempt').length, 2);
  }));

  test('silence is noticed', withCrew({ settings: { quietMinutes: 0.002 }, scripts: { build: async (agent) => agent.hang() } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.held('stuck');
    assert.match(c.store.list('run')[0]!.error!, /no sign of life/);
  }));

  test('an engine that keeps crashing is tried again a few times only', withCrew({ scripts: { build: async () => { throw new Error('boom'); } } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    assert.match((await c.decision('stuck')).detail, /kept failing to run\. The last reason: .*boom/);
    assert.equal(c.store.list('run').length, 4);
  }));

  test('an old run that wakes up again cannot hand anything in', async () => {
    const c = await crew({ scripts: { build: async (agent) => { await agent.write('b.txt', 'x\n'); await commit(agent); await agent.hang(); } } });
    try {
      await c.start();
      c.ask('x', { planMode: 'never' });
      const run = await c.until('it works', () => c.store.list('run').find((r) => r.steps >= 2));
      // Another run took over, as it would after a restart.
      const attempt = c.store.list('attempt')[0]!;
      c.store.commit({ type: 'test', text: '' }, (w) => w.set('attempt', c.store.must('attempt', attempt.id), { epoch: attempt.epoch + 5 }));
      const r = await c.supervisor.agentCall(run.id, run.epoch, 'submit', { summary: 'Mine' });
      assert.ok(r.isError && r.endTurn); assert.match(r.text, /This run is over/);
      assert.equal((await c.supervisor.agentCall('run_unknown', 1, 'submit', { summary: 'x' })).isError, true);
      assert.equal(c.store.list('candidate').length, 0);
    } finally { await c.close(); }
  });

  test('giving a task to somebody else carries on in the same folder', withCrew({ scripts: { build: async (agent) => {
    if (await agent.peek('half.txt') === null) { await agent.write('half.txt', 'half\n'); await agent.hang(); }
    assert.match(agent.prompt, /Atlas worked on this first/);
    return makes({ 'rest.txt': 'x\n' })(agent);
  } } }, async (c) => {
    c.store.commit({ type: 'test', text: '' }, (w) => w.add('agent', { id: 'agt_9', name: 'Bolt', role: 'builder', engine: 'codex', model: null, effort: null, instructions: '', access: 'workspace-write', paused: false, archivedAt: null }));
    c.ask('x', { planMode: 'never' });
    const run = await c.until('it works', () => c.store.list('run').find((r) => c.store.steps(r.id).some((s) => s.tool === 'edit' && s.status === 'ok')));
    c.store.commit({ type: 'task.reassigned', text: '' }, (w) => w.set('task', c.task(), { builderId: 'agt_9' }));
    await c.supervisor.stopRun(run.id, c.me);
    await c.decision('land');
    assert.equal(c.store.list('attempt').length, 1);
    assert.equal(c.store.list('attempt')[0]!.engine, 'codex');
    assert.deepEqual(c.store.list('candidate')[0]!.files.map((f) => f.path), ['half.txt', 'rest.txt']);
  }));

  test('a question about finished work is answered by looking', withCrew({ scripts: { chat: async (agent) => { assert.equal(await agent.peek('b.txt'), 'new\n'); await assert.rejects(agent.write('c.txt', 'x')); return 'Because you asked for it.'; } } }, async (c) => {
    const job = c.ask('x', { planMode: 'never' });
    await c.decision('land');
    await c.say(job.id, 'Why is b.txt there?');
    await c.until('the answer', () => c.store.list('message', 'jobId = ?', job.id).some((m) => m.text === 'Because you asked for it.'));
    assert.equal(c.task().phase, 'approving', 'talking changes nothing');
  }));
});
