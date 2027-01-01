import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { Decision, Task } from '@crewline/protocol';
import { Refused } from '../src/ports.ts';
import type { Store } from '../src/store/store.ts';
import { commit, crew, plan, read, type CrashAt } from './crewKit.ts';

/** The same numbers every time for the same seed. */
function dice(seed: number) {
  let a = seed;
  const next = (): number => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  return { chance: (p: number): boolean => next() < p, below: (n: number): number => Math.floor(next() * n), pick: <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]! };
}
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const CUTS: CrashAt[] = ['before combine', 'after combine', 'before push', 'after push', 'before check', 'after check', 'before submit', 'after submit', 'before sync', 'after contains'];
const OPEN = `status not in ('landed', 'ejected')`;

/** What has to be true after every single event, whatever happened before it. */
function wrongNow(store: Store): string[] {
  const out: string[] = [];
  for (const { attemptId, n } of store.all<{ attemptId: string; n: number }>(`select json_extract(doc, '$.attemptId') as attemptId, count(*) as n from run where status != 'ended' and json_extract(doc, '$.kind') = 'build' group by 1 having n > 1`)) out.push(`${n} builders work on ${attemptId}`);
  for (const { taskId, n } of store.all<{ taskId: string; n: number }>(`select taskId, count(*) as n from landing where status = 'landed' group by 1 having n > 1`)) out.push(`${taskId} was merged ${n} times`);
  for (const t of store.list('task')) {
    const open = store.list('decision', `taskId = ? and status = 'open'`, t.id), queued = store.list('landing', `taskId = ? and ${OPEN}`, t.id);
    const about = open.filter((d) => d.kind !== 'question' || t.hold?.kind === 'question');
    const closed = t.phase === 'done' || t.phase === 'dropped', say = (what: string): void => { out.push(`${t.title} (${t.phase}${t.hold ? `, held: ${t.hold.kind}` : ''}) ${what}`); };
    if (closed && (open.length || queued.length || t.hold)) say('is over and still waits for something');
    if (open.filter((d) => d.kind !== 'question').length > 1) say(`asks ${open.length} things at once: ${open.map((d) => d.kind).join(', ')}`);
    if (t.hold && t.hold.kind !== 'question' && about.some((d) => d.kind !== t.hold!.kind)) say(`asks about ${about.map((d) => d.kind).join(', ')}`);
    if (!t.hold && open.some((d) => d.kind !== 'question' && !(d.kind === 'land' && t.phase === 'approving'))) say(`isn't held and asks about ${open.map((d) => d.kind).join(', ')}`);
    if (queued.length > 1 || (queued.length && t.phase !== 'landing')) say(`has ${queued.length} places in the queue`);
  }
  return out;
}

async function storm(seed: number, turns: number): Promise<void> {
  const d = dice(seed), wrong = new Set<string>(), writing = new Map<string, number>();
  let calm = false, life = 0, down = false, cuts = 0, hands = 0;
  const c = await crew({
    crew: ['planner', 'reviewer'], mayFail: true, settings: { maxRunning: 3 },
    watch: (e, store) => { for (const w of wrongNow(store)) wrong.add(`after ${e.type}: ${w}`); },
    checks: { Tests: (at) => (readdirSync(at).some((f) => f.startsWith('bad')) ? 'A bad file is there' : null) },
    scripts: {
      plan: async (agent) => { await agent.call('submit_plan', plan(Array.from({ length: 1 + d.below(3) }, (_, i) => ({ key: `t${i}`, risk: d.chance(0.5) ? 'low' : 'normal', dependsOn: i && d.chance(0.3) ? ['t0'] : [] })))); },
      build: async (agent) => {
        const mine = life, at = agent.cwd, name = at.slice(-8);
        if (writing.get(at) === mine) wrong.add(`two agents write in ${name}`);
        writing.set(at, mine);
        try {
          await agent.pause(0);
          if (!calm && d.chance(0.08)) throw new Error('The engine fell over');
          if (!calm && d.chance(0.08)) return 'I am done, I think.';
          if (!calm && d.chance(0.1)) { const r = await agent.call('ask', { question: `Which one, ${d.below(1000)}?`, options: ['A', 'B'], suggested: 'A', why: 'It matters.', blocking: d.chance(0.6) }); if (/Stop here/i.test(r.text)) return; }
          await agent.write(`${name}.txt`, `${name}\n`);
          for (const f of readdirSync(at)) if (f.startsWith('bad')) rmSync(join(at, f));
          if (!calm && d.chance(0.15)) await agent.write(`bad-${name}`, 'x');
          // Everybody adds to the same file, so they clash.
          if (d.chance(0.4)) { const had = read(at, 'shared.txt') ?? ''; if (!had.includes(name)) await agent.write('shared.txt', `${had}${name}\n`); }
          await commit(agent);
          await wait(d.below(10));
          for (let i = 0; i < 3; i++) { const r = await agent.call('submit', { summary: 'It does what was asked.' }); if (!r.isError) return; }
          return 'It would not take it.';
        } finally { if (writing.get(at) === mine) writing.delete(at); }
      },
    },
  });
  const tryTo = async (what: () => unknown): Promise<void> => { try { await what(); } catch (err) { if (!(err instanceof Refused)) throw err; } };
  const answer = (x: Decision, option: string, text?: string) => tryTo(() => c.act('decision.answer', { id: x.id, version: x.version, option, text, candidateId: x.candidateId ?? undefined, comments: [] }));
  const kindly = (x: Decision): Promise<void> => {
    const has = (id: string): boolean => x.options.some((o) => o.id === id), first = x.options.find((o) => !o.needsText && o.id !== 'drop');
    return has('merge') ? answer(x, 'merge') : has('start') ? answer(x, 'start') : has('unfreeze') ? answer(x, 'unfreeze') : first ? answer(x, first.id) : answer(x, 'text', 'Go on');
  };
  const back = async (): Promise<void> => { life++; cuts++; down = true; await wait(d.below(15)); await c.comeBack(); down = false; };
  const openTasks = (): Task[] => c.tasks().filter((t) => t.phase !== 'done' && t.phase !== 'dropped');

  try {
    await c.start();
    for (let i = 0; i < 3; i++) c.ask(`Job ${i}`);
    for (let turn = 0; turn < turns; turn++) {
      await wait(d.below(40));
      const jobs = c.store.list('job', `state not in ('done', 'dropped')`), job = jobs.length ? d.pick(jobs) : null, tasks = openTasks(), task = tasks.length ? d.pick(tasks) : null, open = c.open();
      switch (d.below(12)) {
        case 0: case 1: c.cutOff(); await back(); break;
        case 2: case 3: if (await c.crashSoon(d.pick(CUTS), 150)) await back(); break;
        case 4: await c.restart(); life++; break;
        case 5: if (job) await tryTo(() => c.act('job.pause', { id: job.id, paused: !job.paused })); break;
        case 6: if (job) await c.say(job.id, `Also think of ${turn}`, task && task.jobId === job.id && d.chance(0.5) ? task.id : null); break;
        case 7: c.small!.person({ [`hand-${hands++}.txt`]: 'by hand' }); break;
        case 8: if (task) await tryTo(() => (task.hold?.kind === 'paused' ? c.act('task.resume', { id: task.id }) : c.act('task.stop', { id: task.id }))); break;
        case 9: if (task && d.chance(0.2)) await tryTo(() => c.act('task.drop', { id: task.id })); break;
        default: for (const x of open) await (d.chance(0.15) && x.options.some((o) => o.needsText) ? answer(x, x.options.find((o) => o.needsText)!.id, 'Please do it differently') : kindly(x));
      }
      assert.deepEqual([...wrong], [], `seed ${seed}, turn ${turn}`);
    }
    // Then the weather clears, and everything that was asked for has to get there.
    calm = true;
    const end = Date.now() + 60_000;
    for (;;) {
      for (const j of c.store.list('job', `state not in ('done', 'dropped')`)) if (j.paused) await tryTo(() => c.act('job.pause', { id: j.id, paused: false }));
      for (const t of openTasks()) if (t.hold?.kind === 'paused') await tryTo(() => c.act('task.resume', { id: t.id }));
      for (const x of c.open()) await kindly(x);
      if (c.store.list('job').every((j) => j.state === 'done' || j.state === 'dropped')) break;
      if (Date.now() > end) throw new Error(`seed ${seed} never came to an end:\n${c.store.list('job').map((j) => `${j.title}: ${j.state}`).join('\n')}\n${c.state()}\n${c.events.slice(-20).map((e) => `${e.type}: ${e.text}`).join('\n')}\n${c.logs.slice(-5).join('\n')}`);
      await wait(10);
    }
    assert.deepEqual([...wrong], [], `seed ${seed}, at the end`);

    const landed = c.store.list('landing', `status = 'landed'`), done = c.tasks().filter((t) => t.phase === 'done');
    assert.deepEqual(landed.map((l) => l.taskId).sort(), done.map((t) => t.id).sort(), 'what is done was merged, and what was merged is done');
    assert.equal(c.merges(), landed.length, `seed ${seed}: as many merges on main as Crewline says`);
    for (const l of landed) {
      const t = c.store.must('task', l.taskId), candidate = c.store.must('candidate', l.candidateId), passed = c.store.list('check_result', 'taskId = ?', t.id).filter((r) => r.status === 'pass').map((r) => r.treeSha);
      assert.ok(passed.includes(candidate.treeSha), `${t.title} passed by itself`);
      assert.ok(passed.includes(c.small!.tree(l.combinedSha!)), `${t.title} passed exactly as it was merged`);
      if (l.approvedBy) assert.ok(c.store.list('decision', 'taskId = ?', t.id).some((x) => x.kind === 'land' && x.candidateId === l.candidateId && x.answer?.option === 'merge'), `${t.title} was approved as it is`);
      else assert.equal(t.contract.risk, 'low', `${t.title} may merge by itself`);
      const file = `${c.store.must('attempt', candidate.attemptId).id.slice(-8)}.txt`;
      assert.ok(c.main(file), `${t.title} is in main`);
    }
    for (let i = 0; i < hands; i++) assert.equal(c.main(`hand-${i}.txt`), 'by hand', 'nothing a person did was lost');
    assert.equal(c.open().length, 0);
    assert.ok(cuts > 0, 'it was cut off at least once');
  } catch (err) {
    if (err instanceof Error) err.message = `[seed ${seed}] ${err.message}`;
    throw err;
  } finally { if (down) await c.comeBack().catch(() => {}); await c.close(); }
}

const seeds = process.env.CHAOS_SEEDS ? process.env.CHAOS_SEEDS.split(',').map(Number) : [1, 2, 3, 4];
describe('killed at random moments, with people doing what they like meanwhile', { concurrency: 4 }, () => {
  for (const seed of seeds) test(`everything still ends well, and exactly once (${seed})`, () => storm(seed, 40));
});
