import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roleFor, type Engine, type ProjectSuggestion } from '@crewline/protocol';
import { addFirstCrew } from '../src/cli/firstCrew.ts';
import { keyFor } from '../src/commands/projects.ts';
import { Search } from '../src/commands/search.ts';
import { Store } from '../src/store/store.ts';
import { addAgent, addEngine, addJob, addProject, addTask, open, type Fakes } from './harness.ts';

const found: ProjectSuggestion = { ok: true, problem: null, name: 'shop', kind: 'local', defaultBranch: 'main', setup: null, checks: [], agentConfig: [], dirty: false };
const refused = (p: Promise<unknown>, status: number, words: RegExp) => assert.rejects(p, (err: any) => { assert.equal(err.reply?.status, status, err.message); assert.match(err.reply.body.error, words); return true; });
async function setup(fakes: Fakes = {}, config = {}) {
  const s = await open(config, fakes), { member, cookie } = s.person('owner'), project = addProject(s.store), anna = addAgent(s.store, 'Anna'), ben = addAgent(s.store, 'Ben');
  const job = addJob(s.store, project.id, member.id), task = addTask(s.store, job, anna.id);
  return { s, member, cookie, project, anna, ben, job, task };
}
const addCandidate = (s: Awaited<ReturnType<typeof open>>, task: { id: string; jobId: string }, n = 1) => s.store.commit({ type: 'candidate.submitted', text: '' }, (w) => w.add('candidate', {
  taskId: task.id, jobId: task.jobId, attemptId: 'att_A', n, baseSha: 'base', headSha: `head${n}`, treeSha: `tree${n}`, contractVersion: 1, summary: '', files: [], added: 1, removed: 0, commits: 1, flags: [], claims: [], startHere: [], voided: false }));
const ask = (s: Awaited<ReturnType<typeof open>>, task: { id: string; jobId: string; projectId: string }, more: object) => s.store.commit({ type: 'decision.requested', text: '' }, (w) => w.add('decision', {
  kind: 'land', projectId: task.projectId, jobId: task.jobId, taskId: task.id, runId: null, candidateId: null, title: 'Merge it?', detail: '', options: [{ id: 'merge', label: 'Merge' }, { id: 'changes', label: 'Ask for changes', needsText: true }], suggested: null, allowText: false, payload: null,
  status: 'open', snoozedUntil: null, answer: null, ...more }));

test('every command has a handler', async () => {
  const { COMMANDS } = await import('@crewline/protocol/commands'), { createHandlers } = await import('../src/commands/index.ts');
  const have = Object.keys(createHandlers({} as never));
  assert.deepEqual(Object.keys(COMMANDS).filter((c) => !have.includes(c)), []);
});

test('a merge is approved for exactly the work that was shown, once', async () => {
  const { s, cookie, task, member } = await setup();
  try {
    const c1 = addCandidate(s, task), held = s.store.commit({ type: 't', text: '' }, (w) => w.set('task', task, { phase: 'approving', candidateId: c1.id })), d = ask(s, task, { candidateId: c1.id });
    const say = (more: object) => s.call('decision.answer', { id: d.id, version: d.version, option: 'merge', candidateId: c1.id, ...more }, cookie);
    await refused(say({ version: 9 }), 409, /changed while you were looking/);
    await refused(say({ option: 'force' }), 422, /one of the choices/);
    await refused(say({ candidateId: undefined }), 409, /newer work/);
    await refused(say({ option: 'changes' }), 422, /few words/);
    const c2 = addCandidate(s, task, 2), moved = s.store.commit({ type: 't', text: '' }, (w) => w.set('task', held, { candidateId: c2.id }));
    await refused(say({}), 409, /newer work/);
    await refused(say({ candidateId: c2.id }), 409, /newer work/);
    s.store.commit({ type: 't', text: '' }, (w) => w.set('task', moved, { candidateId: c1.id }));
    const both = await Promise.allSettled([say({}), say({ option: 'changes', text: 'No' })]);
    assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1, 'the first of two answers wins');
    await refused(say({}), 409, /You already answered/);
    assert.equal(s.store.get('decision', d.id)!.answer!.by, member.id);
    assert.ok(s.calls.includes('wake'));
  } finally { await s.close(); }
});

test('an answer needs the role that doing it directly needs', async () => {
  const s = await open({ edition: 'team' });
  try {
    const member = s.person('member'), admin = s.person('admin'), project = addProject(s.store, { frozenReason: 'Tests fail' }), on = { id: '', jobId: '', projectId: project.id };
    const frozen = () => ask(s, on, { kind: 'frozen', jobId: null, taskId: null, options: [{ id: 'fix', label: 'Start a fix' }, { id: 'unfreeze', label: 'It works again' }] });
    const more = (payload: object | null) => ask(s, on, { kind: 'budget', jobId: null, taskId: null, options: [{ id: 'more', label: 'Allow as much again' }, { id: 'drop', label: 'Leave it out' }], payload });
    const say = (d: { id: string; version: number }, option: string, who: { cookie: string }) => s.call('decision.answer', { id: d.id, version: d.version, option }, who.cookie);
    await refused(s.call('project.unfreeze', { id: project.id }, member.cookie), 403, /Only an admin/);
    const d = frozen();
    await refused(say(d, 'unfreeze', member), 403, /Only an admin/);
    assert.equal(s.store.get('decision', d.id)!.status, 'open');
    await say(d, 'unfreeze', admin);
    await say(frozen(), 'fix', member);
    await refused(say(more({ daily: true }), 'more', member), 403, /Only an admin/);
    await say(more({ daily: true }), 'drop', member);
    await say(more({ daily: true }), 'more', admin);
    await say(more(null), 'more', member);
  } finally { await s.close(); }
});

test('what an answer needs is what the command behind it needs', async () => {
  const { COMMANDS } = await import('@crewline/protocol/commands');
  const same = (d: Parameters<typeof roleFor>[0], option: string, command: keyof typeof COMMANDS) => assert.equal(roleFor(d, option), COMMANDS[command].role, command);
  same({ kind: 'frozen', payload: null }, 'unfreeze', 'project.unfreeze'); same({ kind: 'frozen', payload: null }, 'revert', 'landing.revert'); same({ kind: 'frozen', payload: null }, 'fix', 'job.create');
  same({ kind: 'check', payload: null }, 'approve', 'project.setCheck'); same({ kind: 'budget', payload: { daily: true } }, 'more', 'settings.save'); same({ kind: 'budget', payload: null }, 'more', 'job.budget');
});

test('comments on lines reach the agent and the talk', async () => {
  const { s, cookie, task, job } = await setup();
  try {
    const d = ask(s, task, {});
    await s.call('decision.answer', { id: d.id, version: d.version, option: 'changes', text: 'Nearly.', comments: [{ path: 'a.ts', line: 4, text: 'Use UTC' }] }, cookie);
    assert.equal(s.store.get('decision', d.id)!.answer!.text, 'Nearly.\n\na.ts, line 4: Use UTC');
    assert.equal(s.store.list('message', 'jobId = ?', job.id).length, 1);
    const q = ask(s, task, { kind: 'question', options: [], allowText: true });
    await refused(s.call('decision.answer', { id: q.id, version: 1, option: 'text' }, cookie), 422, /few words/);
    await s.call('decision.answer', { id: q.id, version: 1, option: 'text', text: 'Blue' }, cookie);
    assert.deepEqual(s.store.get('decision', q.id)!.answer!.option, 'text');
  } finally { await s.close(); }
});

test('a project is added only when it can be read, and only once', async () => {
  let ok = false;
  const { s, cookie } = await setup({ git: { inspect: async (source: string) => (source === '/empty' ? { ...found, defaultBranch: null } : found), sync: async () => { if (!ok) throw new Error('fatal: no such repository\nmore'); return 'sha'; } } });
  try {
    const input = { name: 'Web shop', source: '/web', checks: [{ name: 'Tests', command: 'npm test' }], setup: 'npm ci' };
    await refused(s.call('project.create', { ...input, source: '/empty' }, cookie), 422, /no commits/);
    await refused(s.call('project.create', input, cookie), 422, /couldn't copy that repository: fatal: no such repository$/);
    assert.equal(s.store.list('project').length, 1);
    ok = true;
    const p = await s.call('project.create', input, cookie);
    assert.equal(p.key, 'WEBS');
    assert.ok(p.checks[0]!.approvedBy && p.checks[0]!.required && p.setup!.approvedBy);
    await refused(s.call('project.create', input, cookie), 409, /already here as Web shop/);

    const changed = await s.call('project.setCheck', { projectId: p.id, checkId: p.checks[0]!.id, name: 'Tests', command: 'npm run test:all' }, cookie);
    assert.equal(changed.checks[0]!.version, 2, 'results of the old command no longer count');
    const kept = await s.call('project.update', { id: p.id, checkWith: { preset: 'everything' } }, cookie);
    assert.deepEqual(kept.checkWith, { preset: 'everything', protectedPaths: [], dependencies: true });
    assert.equal(kept.setup!.command, 'npm ci');
    assert.equal((await s.call('project.update', { id: p.id, setup: null }, cookie)).setup, null);
  } finally { await s.close(); }
  assert.equal(keyFor('Shop', new Set(['SHOP'])), 'SHOP2');
  assert.equal(keyFor('2024 été', new Set()), 'ETE');
  assert.equal(keyFor('日本', new Set()), 'PROJ');
});

test('jobs are numbered, paused, carried on and stopped', async () => {
  const { s, cookie, project, task, anna, ben } = await setup();
  try {
    const run = s.store.commit({ type: 'r', text: '' }, (w) => w.add('run', { kind: 'build', projectId: project.id, jobId: task.jobId, taskId: task.id, attemptId: null, candidateId: null, agentId: anna.id, agentName: 'Anna', engine: 'claude', model: null, epoch: 1, status: 'running', outcome: null, error: null,
      failure: null, session: null, pid: null, leaseUntil: null, startedAt: null, endedAt: null, lastEventAt: null, steps: 0, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: null, costBasis: null } }));
    const made = await Promise.all([1, 2, 3].map((n) => s.call('job.create', { projectId: project.id, ask: `\n  Add thing ${n}\nmore` }, cookie)));
    assert.deepEqual(made.map((j) => j.num).sort(), [2, 3, 4]);
    assert.ok(made.every((j) => j.state === 'planning' && /^Add thing \d$/.test(j.title)));

    const stopped = await s.call('task.stop', { id: task.id }, cookie);
    assert.equal(stopped.hold!.kind, 'paused');
    assert.ok(s.calls.includes(`stop ${run.id}`));
    const given = await s.call('task.reassign', { id: task.id, builderId: ben.id }, cookie);
    assert.deepEqual([given.builderId, given.hold], [ben.id, null]);
    await refused(s.call('agent.archive', { id: ben.id, archived: true }, cookie), 409, /still has open work/);
    assert.equal((await s.call('job.pause', { id: task.jobId, paused: true }, cookie)).paused, true);
    assert.equal((await s.call('job.pause', { id: task.jobId, paused: false }, cookie)).paused, false);
    const d = ask(s, task, {});
    assert.equal((await s.call('job.drop', { id: task.jobId }, cookie)).state, 'dropped');
    assert.equal(s.store.get('task', task.id)!.phase, 'dropped');
    assert.equal(s.store.get('decision', d.id)!.status, 'expired');
    await refused(s.call('task.reassign', { id: task.id, builderId: anna.id }, cookie), 409, /already left out/);
  } finally { await s.close(); }
});

test('a plan can be changed before it starts, but not into one that never ends', async () => {
  const { s, cookie, job } = await setup();
  try {
    const contract = { goal: 'g', acceptance: [], outOfScope: [], expectedPaths: ['src/a.ts'], provides: [], consumes: [], risk: 'normal' as const };
    s.store.commit({ type: 'j', text: '' }, (w) => w.set('job', job, { state: 'plan_ready', plan: { version: 1, goal: 'g', acceptance: [], tasks: [{ key: 'a', title: 'A', contract, dependsOn: [] }], decisions: [], notDoing: [], approvedBy: null } }));
    const d = ask(s, { id: '', jobId: job.id, projectId: job.projectId }, { kind: 'plan', taskId: null, payload: { planVersion: 1 } });
    const t = (key: string, dependsOn: string[]) => ({ key, title: key, goal: 'do it', acceptance: [{ id: 'A1', text: 'works', proof: 'test' }], dependsOn, risk: 'low' });
    const edit = (tasks: object[], planVersion = 1) => s.call('job.editPlan', { id: job.id, planVersion, tasks }, cookie);
    await refused(edit([t('a', ['b']), t('b', ['a'])]), 422, /wait for each other/);
    await refused(edit([t('a', ['z'])]), 422, /isn't in the plan/);
    await refused(edit([t('a', []), t('a', [])]), 422, /same key/);
    await refused(edit([t('a', [])], 4), 409, /changed while/);
    const now = await edit([t('a', []), t('b', ['a'])]);
    assert.equal(now.plan!.version, 2);
    assert.deepEqual(now.plan!.tasks[0]!.contract.expectedPaths, ['src/a.ts']);
    assert.equal(s.store.get('decision', d.id)!.payload!.planVersion, 2);
  } finally { await s.close(); }
});

test('keys are kept secret, tested without a model, and never follow a redirect', async () => {
  const asked: { url: string; init: RequestInit }[] = [];
  const s = await open({}, {}, { fetch: (async (url: string, init: RequestInit) => { asked.push({ url, init }); return new Response('{}', { status: asked.length > 1 ? 401 : 200 }); }) as unknown as typeof fetch });
  try {
    const { cookie } = s.person('owner'), secret = 'sk-test-0123456789abcdef';
    const c = await s.call('connection.save', { kind: 'anthropic', secret }, cookie);
    assert.equal(c.hint, '…cdef');
    assert.equal((await s.call('connection.test', { id: c.id }, cookie)).ok, true);
    assert.equal(asked[0]!.init.redirect, 'error');
    assert.match((await s.call('connection.test', { id: c.id }, cookie)).problem!, /didn't accept/);
    assert.equal((await s.call('connection.save', { kind: 'anthropic', secret: `${secret}2` }, cookie)).id, c.id, 'a new key replaces the old one');
    assert.ok(!JSON.stringify(s.store.eventsSince(0)).includes(secret));
    await s.call('connection.remove', { id: c.id }, cookie);
    assert.equal(s.secrets.size, 0);
  } finally { await s.close(); }
});

test('search finds words anywhere, follows changes, and survives a restart', () => {
  const store = new Store(':memory:'), project = addProject(store);
  let index = new Search(store);
  const job = addJob(store, project.id, 'mem_A'), task = addTask(store, job, 'agt_A');
  const m = store.commit({ type: 'm', text: '' }, (w) => w.add('message', { jobId: job.id, taskId: null, from: { kind: 'person', id: 'x', name: 'Sam' }, text: 'Kalender mit Übersicht', attachments: [], delivery: null }));
  const kinds = (q: string) => index.find(q).map((h) => h.kind).sort();
  assert.deepEqual(kinds('ubersicht kal'), ['message']);
  assert.equal(index.find('kalender')[0]!.title, 'Due dates');
  assert.ok(kinds('SHOP-1').includes('job'));
  assert.ok(kinds('due').includes('task'));
  for (const odd of ['"', 'a OR', 'NEAR(', '* ^', 'title:x', "'); drop table job; --", '-', '']) assert.doesNotThrow(() => index.find(odd), odd);
  store.commit({ type: 'm', text: '' }, (w) => { w.set('task', task, { title: 'Zebra' }); w.remove('message', m.id); });
  assert.deepEqual(kinds('kalender'), []);
  assert.deepEqual(kinds('zebra'), ['task']);
  index.close();
  store.commit({ type: 'j', text: '' }, (w) => w.set('job', job, { title: 'Giraffe' }));
  index = new Search(store);
  assert.deepEqual(kinds('giraffe'), ['job'], 'what changed while nobody was indexing is found too');
  assert.equal(index.find('giraffe', 'prj_OTHER').length, 0);
  index.close(); store.close();
});

test('the report never calls an unknown cost zero', async () => {
  const { s, cookie, project, anna, job } = await setup();
  try {
    const day = new Date().toISOString().slice(0, 10), add = (engine: string, cost: number | null) => s.store.run('insert into usage_day (day, projectId, jobId, agentId, engine, model, input, output, costUsd, runs) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', day, project.id, job.id, anna.id, engine, 'm', 100, 10, cost, 1);
    add('codex', null);
    let r = await s.call('usage.report', { days: 3 }, cookie);
    assert.deepEqual([r.days.length, r.days[2]!.costUsd, r.days[0]!.costUsd, r.byEngine[0]!.costUsd], [3, null, null, null]);
    add('claude', 0.5);
    r = await s.call('usage.report', { days: 3, projectId: project.id }, cookie);
    assert.deepEqual([r.days[2]!.input, r.days[2]!.costUsd, r.byAgent[0]!.label, r.byProject[0]!.label, r.costPerLandedUsd], [200, 0.5, 'Anna', 'Shop', null]);
  } finally { await s.close(); }
});

test('history leaves out what nobody needs to read, and pages', async () => {
  const { s, cookie, job } = await setup();
  try {
    const all = await s.call('history.list', {}, cookie);
    assert.ok(all.entries.every((e) => e.text && !('changes' in e)));
    const one = await s.call('history.list', { limit: 1 }, cookie);
    assert.equal(one.more, true);
    assert.equal((await s.call('history.list', { limit: 1, before: one.entries[0]!.seq }, cookie)).entries[0]!.seq, all.entries[1]!.seq);
    assert.equal((await s.call('job.load', { id: job.id }, cookie)).changes.length, 2);
    assert.equal((await s.call('jobs.list', {}, cookie)).tasks.length, 1);
  } finally { await s.close(); }
});

test('a project gives back what was said in it, a page at a time', async () => {
  const { s, cookie, project, job, member } = await setup();
  try {
    const elsewhere = addProject(s.store, { name: 'Other', key: 'OTH' }), there = addJob(s.store, elsewhere.id, member.id);
    const say = (jobId: string, text: string) => s.store.commit({ type: 'job.message', text: '' }, (w) => w.add('message', { jobId, taskId: null, from: { kind: 'person', id: member.id, name: 'Owner' }, text, attachments: [], delivery: null }));
    const first = say(job.id, 'one'); say(there.id, 'not here'); say(job.id, 'two'); say(job.id, 'three');
    const words = (r: { changes: any[] }) => r.changes.filter((c) => c.table === 'message').map((c) => c.row.text);
    const page = await s.call('project.feed', { projectId: project.id, limit: 2 }, cookie);
    assert.deepEqual([words(page), page.more], [['three', 'two'], true]);
    assert.ok(page.changes.some((c: any) => c.table === 'job' && c.row.id === job.id) && page.changes.some((c: any) => c.table === 'task'), 'with the job and its tasks, which may be too old for the snapshot');
    const rest = await s.call('project.feed', { projectId: project.id, limit: 2, before: (page.changes.at(-1) as any).row.id }, cookie);
    assert.deepEqual([words(rest), rest.more, (rest.changes.at(-1) as any).row.id], [['one'], false, first.id]);
    await refused(s.call('project.feed', { projectId: 'prj_NOTHERE' }, cookie), 404, /./);
  } finally { await s.close(); }
});

test('the demo keeps to itself', async () => {
  const s = await open({ demo: true });
  try {
    const { cookie } = s.person('owner');
    addEngine(s.store, 'claude'); addEngine(s.store, 'demo');
    for (const [name, input] of [['project.create', { name: 'x', source: '/' }], ['project.inspect', { source: '/' }], ['folders.list', {}], ['connection.save', { kind: 'openai', secret: 'x' }], ['engine.save', { engine: 'acp:x', enabled: true, command: 'x' }]] as const) await refused(s.call(name, input, cookie), 403, /demo/);
    await refused(s.call('agent.save', { name: 'Real', role: 'builder', engine: 'claude' }, cookie), 422, /demo/);
    assert.equal((await s.call('agent.save', { name: 'Script', role: 'reviewer', engine: 'demo' }, cookie)).access, 'read-only');
  } finally { await s.close(); }
});

test('a new workspace gets a crew from what is ready, with a second engine to review', () => {
  const ready: Partial<Engine> = { probe: { installed: true, auth: 'subscription', capabilities: {} as never, models: [], problems: [] } };
  const store = new Store(':memory:');
  addEngine(store, 'claude', { probe: { ...ready.probe!, auth: 'signed-out' } }); addEngine(store, 'demo', ready);
  assert.equal(addFirstCrew({ store }), false, 'nobody yet, rather than somebody who cannot work');
  addEngine(store, 'acp:x', ready); addEngine(store, 'codex', ready);
  assert.equal(addFirstCrew({ store }), true);
  assert.deepEqual(store.list('agent').map((a) => [a.role, a.engine, a.access]), [['builder', 'codex', 'workspace-write'], ['reviewer', 'acp:x', 'read-only'], ['planner', 'codex', 'read-only']]);
  assert.equal(addFirstCrew({ store }), false);
  store.close();
});
