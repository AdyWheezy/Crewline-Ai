import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Script } from '@crewline/adapters/demo';
import { clean, makes, withCrew, type KitOptions } from './crewKit.ts';

const finds = (evidence: { kind: string; detail: string }, claim = 'It breaks', severity = 'blocking'): Script => async (agent) => {
  await agent.call('submit_review', { criteria: [], findings: [{ severity, topic: 'correctness', file: 'b.txt', line: 1, claim, evidence }] });
};
const reviewed = (o: KitOptions, fn: Parameters<typeof withCrew>[1]) => withCrew({ crew: ['reviewer'], ...o }, fn);

describe('reviews', { concurrency: 6 }, () => {
  test('a reviewer sees the task and the change in a clean copy, never what the builder said about it', reviewed({ scripts: {
    build: async (agent) => { await agent.write('secret-plan.log', 'x'); return makes({ 'b.txt': 'new\n' }, { summary: 'Trust me, this is perfect.', claims: [{ criterionId: 'A1', note: 'I tested it a lot' }] })(agent); },
    review: async (agent) => {
      const all = `${agent.prompt}\n${agent.spec.instructions}\n${(await agent.call('get_brief')).text}`;
      assert.doesNotMatch(all, /Trust me|tested it a lot/);
      assert.match(all, /# Review: Add the file/); assert.match(all, /Tests: passed/); assert.match(all, /added b\.txt/);
      assert.equal(agent.spec.access, 'read-only');
      await assert.rejects(agent.write('b.txt', 'changed'));
      assert.ok((await agent.call('submit', { summary: 'x' })).isError, 'handing in work is not for reviewers');
      await clean(agent);
    } } }, async (c) => {
    c.ask('Add the file', { planMode: 'never' });
    await c.decision('land');
    const [r] = c.store.list('review');
    assert.equal(r!.status, 'done'); assert.equal(r!.verdict, 'clear');
    assert.equal(r!.engine, 'codex', 'on another engine than the builder');
    assert.equal(c.store.list('run', `json_extract(doc, '$.kind') = 'review'`)[0]!.outcome, 'completed');
  }));

  test('another engine is preferred, and the one a person chose comes before that', async () => {
    const add = (id: string, engine: 'claude' | 'codex') => ({ id, name: id, role: 'reviewer' as const, engine, model: null, effort: null, instructions: '', access: 'read-only' as const, paused: false, archivedAt: null });
    for (const chosen of [null, 'agt_0']) await withCrew({ project: { reviewerId: chosen } }, async (c) => {
      c.store.commit({ type: 'test', text: '' }, (w) => { w.add('agent', add('agt_0', 'claude')); w.add('agent', add('agt_9', 'codex')); });
      c.ask('x', { planMode: 'never' });
      await c.decision('land');
      assert.equal(c.store.list('review')[0]!.reviewerId, chosen ?? 'agt_9');
    })();
  });

  test('what a reviewer shows to be broken goes back, has to be answered, and is looked at again', async () => {
    let round = 0;
    await reviewed({ checks: { Tests: () => null, 'node bad.js': () => null }, scripts: {
      build: async (agent) => {
        if (!agent.prompt.includes('must change')) return makes({ 'b.txt': 'first\n' })(agent);
        assert.match(agent.prompt, /R1-1 b\.txt:1: It breaks/);
        const { findings } = JSON.parse((await agent.call('get_brief')).text) as { findings: { id: string }[] };
        assert.deepEqual(findings.map((f) => f.id), ['R1-1']);
        await agent.write('b.txt', 'second\n');
        const no = await agent.call('submit', { summary: 'Better.' });
        assert.ok(no.isError); assert.match(no.text, /Say what you did about every blocking finding.*R1-1/s);
        await agent.call('submit', { summary: 'Better.', answers: [{ findingId: 'R1-1', answer: 'fixed', why: 'It says second now' }] });
      },
      review: async (agent) => {
        if (++round === 1) return finds({ kind: 'criterion', detail: 'A1 it says first' })(agent);
        assert.match(agent.prompt, /This is the second look[\s\S]*R1-1: It breaks\n  The builder says it is fixed: It says second now/);
        await clean(agent);
      },
    } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.answer('land', 'merge');
      const t = await c.phase('done');
      assert.equal(t.counters.reviews, 1);
      assert.equal(c.main('b.txt'), 'second');
    })();
  });

  test('a failing command only counts when it fails for Crewline too', async () => {
    for (const fails of [false, true]) await reviewed({ checks: { Tests: () => null, 'node --test': () => (fails ? 'it fails' : null) }, project: { checks: ['Tests', 'node --test'].map((command, i) => ({ id: `chk_${command}`, name: command, command, required: i === 0, timeoutSec: 60, version: 1, approvedBy: 'mem_1' })) }, scripts: { review: finds({ kind: 'failing_command', detail: 'node --test' }) } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      const f = (await c.until('the review', () => c.store.list('review', `json_extract(doc, '$.status') = 'done'`)[0])).findings[0]!;
      assert.equal(f.confirmed, fails);
      assert.ok(c.ran.some((r) => r.startsWith('node --test')), 'Crewline ran it itself');
      if (fails) await c.until('it goes back', () => c.task().counters.reviews > 0); else await c.decision('land');
    })();
  });

  test('a command that could do harm is never run', reviewed({ scripts: { review: finds({ kind: 'failing_command', detail: 'git push --force origin main' }) } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    await c.decision('land');
    assert.ok(!c.ran.some((r) => r.includes('push')));
  }));

  test('an opinion never sends work back, nor does a criterion nobody agreed on', async () => {
    for (const e of [{ kind: 'reasoning', detail: 'I would name it differently' }, { kind: 'criterion', detail: 'Z9 must be faster' }]) await reviewed({ scripts: { review: finds(e) } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.decision('land');
      assert.equal(c.task().counters.reviews, 0);
      assert.equal(c.store.list('review')[0]!.findings.length, 1, 'but a person can read it');
    })();
  });

  test('a builder and a reviewer who keep disagreeing end with a person', reviewed({ scripts: {
    build: async (agent) => { const ids = [...agent.prompt.matchAll(/- (R\d+-\d+)/g)].map((m) => m[1]!); return makes({ 'b.txt': `${Math.random()}\n` }, { answers: ids.map((findingId) => ({ findingId, answer: 'disputed', why: 'It is right as it is' })) })(agent); },
    review: finds({ kind: 'criterion', detail: 'A1 not met' }) } }, async (c) => {
    c.ask('x', { planMode: 'never' });
    const d = await c.decision('dispute');
    assert.match(d.detail, /It breaks/); assert.match(d.detail, /It is right as it is/);
    await c.answer('dispute', 'builder');
    await c.answer('land', 'merge');
    await c.phase('done');
    assert.ok(c.store.list('review', '1 order by id').at(-1)!.findings.every((f) => f.waivedBy === 'mem_1'));
  }));

  test('without a reviewer, or with one who never finishes, a person decides', async () => {
    await withCrew({}, async (c) => { c.ask('x', { planMode: 'never' }); await c.decision('land'); assert.equal(c.store.list('review').length, 0); })();
    await reviewed({ scripts: { review: async () => { throw new Error('boom'); } } }, async (c) => {
      c.ask('x', { planMode: 'never' });
      await c.decision('land');
      assert.equal(c.store.list('review').filter((r) => r.status === 'failed').length, 2);
      assert.ok(c.events.some((e) => e.type === 'review.skipped' && /couldn't finish/.test(e.text)));
    })();
  });
});
