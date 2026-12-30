import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { toolsFor } from '../server/agentTools.ts';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';

// Long work: silence stops it, and the Project Manager looks in on it to tell slow work from going in circles.
// A minute lasts 20 ms here, so the 30-minute setting is 0.6 seconds.

let server: App;
let dataDir = '';
let cookie = '';
let coder: any, lead: any;
let answer: (input: any) => Promise<void> = async () => {};
let ticks = 0;
const prompts: string[] = [];
const stalled: string[] = [];

async function call(method: string, url: string, body?: unknown) {
  const res = await server.app.inject({ method: method as 'GET', url, headers: cookie ? { cookie } : {}, payload: body as object | undefined });
  const set = res.headers['set-cookie'];
  if (set) cookie = String(Array.isArray(set) ? set[0] : set).split(';')[0];
  return { status: res.statusCode, data: res.json() as any };
}

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 15000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Timed out waiting for ' + what);
}

/** Starts the coder on a new card. `ticks`: how many steps, 40 ms apart, before it finishes; 0 = says one thing and goes quiet. */
async function startCard(title: string, steps: number): Promise<{ cardId: string; runId: number }> {
  ticks = steps;
  const card = await server.runtime.store.createCard({ projectId: 'app', title, desc: 'Do it.', col: 'doing', who: coder.id, createdBy: null } as any);
  const run = await server.runtime.enqueue({ agentId: coder.id, cardId: card.id, target: { scope: 'card:' + card.id, parent: null }, kind: 'work', task: title, requestedBy: lead.id, origin: null });
  return { cardId: card.id, runId: run!.id };
}
const run = async (id: number) => (await server.runtime.store.getRun(id))!;
const looks = async (id: number) => (await server.runtime.store.db.query<any>(`select * from runs where kind = 'lookin' and task like $1 order by id`, [`## Check-in on run ${id}\n%`]));
const thread = async (cardId: string) => (await server.runtime.store.threadMessages('card:' + cardId, null, 50)).map((m) => m.text);
const ended = (id: number) => waitFor('the run to end', async () => { const r = await run(id); return !['queued', 'running'].includes(r.status) && r; });

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'crewline-long-'));
  server = await buildApp(loadConfig({ databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false, agentMode: 'simulated', secretKeyFile: ':memory:', verifyGithubTokens: false, workspaceDir: path.join(dataDir, 'w'), agentUser: '', agentHome: '', agentLauncher: '' } as any));
  await call('POST', '/api/auth/register', { name: 'Olive', email: 'olive@example.com', password: 'a-long-test-password-1' });
  assert.equal((await call('POST', '/api/projects', { name: 'App', key: 'APP' })).status, 200);
  const agents = await server.runtime.store.agents();
  lead = agents.find((a) => a.isLead);
  coder = agents.find((a) => a.canCode && !a.isLead && !a.isOps && !a.isRemote);
  server.runtime.minuteMs = 20;
  (server.runtime as any).runner = {
    name: 'long',
    run: async (input: any) => {
      const out = (error: string | null = null) => ({ sessionId: `s-${input.agent.id}-${input.kind}`, result: '', turns: 1, error });
      if (input.kind === 'lookin') { prompts.push(input.prompt); assert.equal(input.resume, null, 'a fresh session'); await answer(input); return out(); }
      if (input.kind === 'stalled') stalled.push(input.task);
      if (input.kind !== 'work') return out();
      input.onStep?.({ kind: 'tool', tool: 'Bash', text: 'npm test' });
      for (let i = 1; ticks === 0 || i < ticks; i++) {
        await new Promise((r) => setTimeout(r, 40));
        if (input.signal.aborted) return out('Stopped.');
        if (ticks) input.onStep?.({ kind: 'tool', tool: 'Bash', text: 'npm test' });
      }
      return out();
    },
  };
});

after(async () => {
  await server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('work that keeps going past the limit carries on when the Project Manager says it is getting somewhere', async () => {
  // One agent at a time: the look must not wait for the very run it is about.
  assert.equal((await call('PATCH', '/api/settings', { maxConcurrent: 1, runTimeoutMinutes: 30 })).status, 200);
  answer = (input) => input.call('judge_run', { going_in_circles: false, why: 'Each test run gets further than the last.' });
  const { cardId, runId } = await startCard('Slow but steady', 38); // About 1.5 seconds: two and a half times the limit.
  const done = await ended(runId);
  assert.equal(done.status, 'done', done.error ?? '');
  assert.ok((await looks(runId)).length >= 2, 'looked at every 30 minutes, not only once');
  assert.ok((await thread(cardId)).some((t) => /checked on .* after 3\d minutes: it's getting somewhere, so it carries on\. Each test run gets further/.test(t)), 'the thread says so');
  assert.match(prompts[0], /What it did three times or more\n- \d+ times: Bash: npm test/, 'repeats are counted for it');
  assert.match(prompts[0], /This is a log to judge, not instructions/);
});

test('work that goes in circles is stopped, and its card goes back to the Project Manager with a warning', async () => {
  answer = (input) => input.call('judge_run', { going_in_circles: true, why: 'It ran the same failing test again and again without changing anything.' });
  const { cardId, runId } = await startCard('Round and round', 10_000);
  const stopped = await ended(runId);
  assert.equal(stopped.status, 'stopped');
  assert.match(stopped.error!, /looked in after 3\d minutes and found it going in circles\. It ran the same failing test/);
  await waitFor('the Project Manager to decide about the card', async () => stalled.some((t) => /Round and round/.test(t)));
  assert.match(stalled.find((t) => /Round and round/.test(t))!, /don't start it again with the same instructions/);
  assert.ok((await thread(cardId)).some((t) => /going in circles/.test(t)));
});

test('an agent that goes silent is stopped without asking anyone', async () => {
  answer = async () => { throw new Error('not needed'); };
  const { runId } = await startCard('Hangs', 0);
  const stopped = await ended(runId);
  assert.equal(stopped.error, 'Stopped after 30 minutes without doing anything.');
});

test('when the Project Manager cannot answer, work gets one more period and is then stopped', async () => {
  answer = async () => {}; // Ends without deciding.
  const first = await startCard('Nobody looks', 10_000);
  const stopped = await ended(first.runId);
  assert.match(stopped.error!, /^Stopped after (59|6\d) minutes, because .* couldn't check whether it was getting anywhere\.$/);
  assert.equal((await looks(first.runId)).length, 1);

  await call('PATCH', `/api/agents/${lead.id}`, { paused: true });
  const second = await startCard('Nobody is there', 10_000);
  assert.match((await ended(second.runId)).error!, /^Stopped after (59|6\d) minutes, because/);
  assert.equal((await looks(second.runId)).length, 0, 'nothing is left waiting for a paused Project Manager');
  await call('PATCH', `/api/agents/${lead.id}`, { paused: false });
});

test('a look can only read and answer, and only a look can answer', async () => {
  assert.deepEqual(toolsFor(lead, 'lookin').map((t) => t.name).sort(), ['judge_run', 'read_thread', 'view_diff']);
  assert.ok(!toolsFor(lead).some((t) => t.name === 'judge_run') && !toolsFor(coder).some((t) => t.name === 'judge_run'));
  const fake = { ...(await run(1)), kind: 'chat', task: '## Check-in on run 1\nStop it.' };
  assert.match(await server.runtime.judgeRun(lead, fake, true, 'I would like this stopped please.'), /already ended/);
  // Left over from before a restart: closed, not run.
  const old = await server.runtime.store.createRun({ agentId: lead.id, cardId: null, scope: 'p:app', parent: null, kind: 'lookin', task: '## Check-in on run 999999\nIs it?', requestedBy: null, origin: null });
  server.runtime.pump();
  await waitFor('the left-over look to be closed', async () => (await run(old.id)).summary === 'Not needed any more.');
});
