import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildApp } from '../server/app.ts';
import type { App } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { MAX_RESTARTS } from '../server/store.ts';

// Work that carries on (after a restart, and past a model's usage limit), and rules that are set once:
// which agents work in a project, instructions for every agent, and skills for every agent.

type C = { cookie: string };

function client(server: () => App) {
  return async (who: C, method: string, url: string, body?: unknown) => {
    const res = await server().app.inject({ method: method as 'GET', url, headers: who.cookie ? { cookie: who.cookie } : {}, payload: body as object | undefined });
    const set = res.headers['set-cookie'];
    if (set) who.cookie = String(Array.isArray(set) ? set[0] : set).split(';')[0];
    return { status: res.statusCode, data: res.json() as any };
  };
}

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 15000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for ' + what);
}

test('a run cut off by a restart goes back in the queue and carries on', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'crewline-continue-'));
  const cfg = loadConfig({ databaseUrl: '', dataDir, agentSpeed: 0.01, log: false, agentMode: 'simulated', secretKeyFile: path.join(dataDir, 'secret.key'), verifyGithubTokens: false, workspaceDir: path.join(dataDir, 'ws') });
  let server = await buildApp(cfg);
  const owner: C = { cookie: '' };
  const call = client(() => server);
  const runs = async () => (await call(owner, 'GET', '/api/state')).data.runs as any[];
  try {
    await call(owner, 'POST', '/api/auth/register', { name: 'Olive', email: 'olive@example.com', password: 'a-long-test-password-1' });
    await call(owner, 'POST', '/api/projects', { name: 'App', key: 'APP' });

    // An agent that starts, says one thing, and is still working when the server stops.
    (server.runtime as any).runner = {
      name: 'slow',
      run: (input: any) => new Promise((resolve) => {
        input.onSession?.('session-one');
        input.onStep?.({ kind: 'text', text: 'Looking at it.' });
        input.signal.addEventListener('abort', () => resolve({ sessionId: 'session-one', result: '', turns: 1, error: 'Stopped.' }), { once: true });
      }),
    };
    await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: 'Where are we with the launch?' });
    const running = await waitFor('the run to save its session', async () => (await runs()).find((r) => r.sessionId === 'session-one'));
    assert.equal(running.status, 'running', 'the session is saved while the run is still going');
    assert.equal(running.restarts, 0);
    await server.close();

    server = await buildApp(cfg);
    const done = await waitFor('the run to finish after the restart', async () => (await runs()).find((r) => r.id === running.id && r.status === 'done'));
    assert.equal(done.restarts, 1);
    assert.equal(done.error, null);
    const s = (await call(owner, 'GET', '/api/state')).data;
    assert.ok(s.messages.some((m: any) => /Crewline restarted while .* was working on this\. .* is picking up where it left off\./.test(m.text)), 'the thread says what happened');
    assert.equal(s.messages.filter((m: any) => /picking up where it left off/.test(m.text)).length, 1, 'once');
    const steps = await server.runtime.store.runSteps(running.id);
    const before = steps.find((x) => x.text === 'Looking at it.');
    const note = steps.find((x) => /Crewline restarted while this was running/.test(x.text));
    assert.ok(before && note, 'the steps from before the restart are kept, with a note where it was cut off');
    assert.ok(note!.seq > before!.seq, 'and the run numbers on from them');

    // A run that keeps being cut off is not started again: it may be what brings the server down.
    await server.db.query(`update runs set status = 'running', ended_at = null, restarts = ${MAX_RESTARTS} where id = $1`, [running.id]);
    const [given] = await server.runtime.store.requeueInterrupted(true, running.id);
    assert.equal(given.status, 'failed');
    assert.match(given.error!, /restarted during this run 4 times, so it was not started again/);

    // With the setting off, a run in flight fails as it used to.
    assert.equal((await call(owner, 'PATCH', '/api/settings', { resumeAfterRestart: false })).data.settings.resumeAfterRestart, false);
    await server.db.query(`update runs set status = 'running', ended_at = null, restarts = 0 where id = $1`, [running.id]);
    await server.close();
    server = await buildApp(cfg);
    const failed = (await runs()).find((r) => r.id === running.id);
    assert.deepEqual([failed.status, failed.error], ['failed', 'Crewline restarted during this run.']);
  } finally {
    await server.close().catch(() => {});
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('agents per project, instructions and skills set once, and a fallback model', async (t) => {
  const work = mkdtempSync(path.join(tmpdir(), 'crewline-rules-'));
  const server = await buildApp(loadConfig({
    databaseUrl: '', dataDir: ':memory:', agentSpeed: 0.01, log: false, agentMode: 'simulated', claudeToken: '', githubToken: '',
    workspaceDir: path.join(work, 'ws'), agentUser: '', agentHome: '', agentLauncher: '', allowLocalRepos: true, secretKeyFile: ':memory:', verifyGithubTokens: false,
  }));
  t.after(async () => {
    await server.close().catch(() => {});
    rmSync(work, { recursive: true, force: true });
  });
  const call = client(() => server);
  const owner: C = { cookie: '' };
  const state = async () => (await call(owner, 'GET', '/api/state')).data;
  const rt = server.runtime as any;
  await call(owner, 'POST', '/api/auth/register', { name: 'Olive', email: 'olive@example.com', password: 'a-long-test-password-1' });
  await call(owner, 'POST', '/api/projects', { name: 'App', key: 'APP' });
  await call(owner, 'POST', '/api/projects', { name: 'Site', key: 'SITE' });

  await t.test('an agent works in a project, only reads there, or has no access', async () => {
    assert.equal((await call(owner, 'PUT', '/api/projects/app/rules', { agentRoles: { pm: 'none' } })).status, 400, 'the lead is never limited');
    assert.equal((await call(owner, 'PUT', '/api/projects/app/rules', { agentRoles: { atlas: 'sometimes' } })).status, 400);
    assert.equal((await call(owner, 'PUT', '/api/projects/app/rules', { agentRoles: { nobody: 'read' } })).status, 400);
    const set = await call(owner, 'PUT', '/api/projects/app/rules', { agentRoles: { atlas: 'none', pixel: 'read', scout: 'work' } });
    assert.equal(set.status, 200);
    assert.deepEqual(set.data.project.agentRoles, { atlas: 'none', pixel: 'read' }, 'working there is the default, so it is not stored');
    assert.deepEqual((await state()).projects.find((p: any) => p.id === 'site').agentRoles, {}, 'other projects are untouched');

    // People can't hand them cards there.
    const card = (await call(owner, 'POST', '/api/cards', { project: 'app', title: 'Tidy the settings page' })).data.card;
    const none = await call(owner, 'PATCH', `/api/cards/${card.id}`, { who: 'atlas' });
    assert.equal(none.status, 400);
    assert.match(none.data.error, /Atlas has no access to App/);
    const read = await call(owner, 'PATCH', `/api/cards/${card.id}`, { who: 'pixel' });
    assert.equal(read.status, 400);
    assert.match(read.data.error, /Pixel can only read in App/);
    assert.equal((await state()).cards.find((c: any) => c.id === card.id).who, null, 'the card is still unassigned');

    // Neither can the Project Manager, and the board it reads says so.
    const app = await rt.store.getProject('app');
    const pm = await rt.store.getAgent('pm');
    await assert.rejects(rt.assignAndStart(pm, card, 'atlas', 'Do it.', null), /Atlas has no access to this project/);
    await assert.rejects(rt.assignAndStart(pm, card, 'pixel', 'Do it.', null), /Pixel only reads in this project/);
    const board = await rt.describeBoard(app);
    assert.match(board, /- atlas: .*, no access to this project/);
    assert.match(board, /- pixel: .*, only reads in this project/);
    assert.doesNotMatch(board, /- scout: .*this project/);

    // An agent with no access isn't started by a mention, and can't reach the project's cards with its tools.
    await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: '@Atlas can you look at this?' });
    await waitFor('the refusal', async () => (await state()).messages.find((m: any) => /Atlas has no access to App, so it won't pick this up/.test(m.text)));
    assert.ok(!(await state()).runs.some((r: any) => r.agentId === 'atlas'), 'no run was queued');
    const atlas = await rt.store.getAgent('atlas');
    const { toolsFor } = await import('../server/agentTools.ts');
    const tool = (agent: any, name: string) => toolsFor(agent).find((x: any) => x.name === name)!;
    const ctx = (agent: any): any => ({ runtime: rt, agent, posted: { value: false }, run: { id: 0, agentId: agent.id, cardId: null, scope: 'p:site', parent: null, kind: 'chat', origin: null, hops: 0 } });
    await assert.rejects(tool(atlas, 'read_thread').handler(ctx(atlas), { card_id: card.id }), /You don't have access to that project/);
    await assert.rejects(tool(atlas, 'read_board').handler(ctx(atlas), { project_key: 'APP' }), /You don't have access to that project/);
    assert.match(await tool(atlas, 'read_board').handler(ctx(atlas), { project_key: 'SITE' }), /Board: Site/, 'its other projects are as before');

    // An agent that only reads still answers there, without a copy of the code it could change.
    const pixel = await rt.store.getAgent('pixel');
    assert.match(await tool(pixel, 'read_board').handler(ctx(pixel), { project_key: 'APP' }), /Board: App/);
    await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: '@Pixel what do you think of the layout?' });
    await waitFor('Pixel to answer', async () => (await state()).runs.find((r: any) => r.agentId === 'pixel' && r.status === 'done'));

    // New work in the project goes to an agent who works there.
    await call(owner, 'POST', '/api/messages', { scope: 'p:app', text: 'Add a backend health check' });
    const built = await waitFor('the new card to be taken', async () => (await state()).cards.find((c: any) => /health check/i.test(c.title) && c.who));
    assert.ok(!['atlas', 'pixel'].includes(built.who), `it went to ${built.who}`);

    await call(owner, 'PUT', '/api/projects/app/rules', { agentRoles: {} });
    assert.equal((await call(owner, 'PATCH', `/api/cards/${card.id}`, { who: 'atlas' })).status, 200, 'and back to working there');
  });

  await t.test('instructions for every agent, and for one project', async () => {
    const pixel = await rt.store.getAgent('pixel');
    const ws = { cwd: '.', canWrite: false, note: '' };
    assert.equal((await call(owner, 'PATCH', '/api/settings', { teamInstructions: '  Write commit messages as commands.  ' })).data.settings.teamInstructions, 'Write commit messages as commands.');
    const set = await call(owner, 'PUT', '/api/projects/app/rules', { instructions: 'Use pnpm, never npm.' });
    assert.deepEqual([set.data.project.instructions, set.data.project.ownInstructions], ['Use pnpm, never npm.', false]);

    const inApp = await rt.systemPrompt(pixel, ws, [], await rt.store.getProject('app'));
    assert.match(inApp, /# Instructions for every agent\nWrite commit messages as commands\./);
    assert.match(inApp, /# Instructions for the App project\nUse pnpm, never npm\.\nWhere these differ from the instructions for every agent, follow these\./);
    assert.ok(inApp.indexOf('# Instructions for every agent') < inApp.indexOf('# Instructions for the App project'));
    assert.ok(inApp.indexOf('# Instructions for the App project') < inApp.indexOf('# Your instructions'), "the agent's own come last");

    const inSite = await rt.systemPrompt(pixel, ws, [], await rt.store.getProject('site'));
    assert.match(inSite, /Write commit messages as commands\./);
    assert.doesNotMatch(inSite, /pnpm/, "one project's instructions stay in it");
    assert.match(await rt.systemPrompt(pixel, ws), /Write commit messages as commands\./, 'outside any project too');

    // A project can use its own in place of the workspace's.
    await call(owner, 'PUT', '/api/projects/app/rules', { ownInstructions: true });
    const own = await rt.systemPrompt(pixel, ws, [], await rt.store.getProject('app'));
    assert.doesNotMatch(own, /Write commit messages as commands|Where these differ/);
    assert.match(own, /Use pnpm, never npm\./);
  });

  await t.test('a skill for every agent, turned off in one project', async () => {
    await rt.store.putSkill({ name: 'tidy', description: 'Tidies things.', sourceUrl: 'https://example.com/skills', path: '', commit: 'a'.repeat(40), files: 1, bytes: 10, license: 'MIT', dir: path.join(work, 'tidy'), note: '', installedBy: null });
    const scout = await rt.store.getAgent('scout');
    const names = async (project?: string) => (await rt.skills.forAgent(scout, project ? await rt.store.getProject(project) : null)).map((k: any) => k.name);
    assert.deepEqual(await names(), [], 'installed, but on for nobody');
    assert.equal((await call(owner, 'PUT', '/api/skills/missing/everyone', { everyone: true })).status, 404);
    const on = await call(owner, 'PUT', '/api/skills/tidy/everyone', { everyone: true });
    assert.equal(on.data.skills.find((k: any) => k.name === 'tidy').everyone, true);
    assert.deepEqual(await names(), ['tidy']);
    assert.deepEqual(await names('app'), ['tidy']);

    const off = await call(owner, 'PUT', '/api/projects/app/rules', { skillsOff: ['tidy', 'not-installed'] });
    assert.deepEqual(off.data.project.skillsOff, ['tidy'], 'only installed skills are kept');
    assert.deepEqual(await names('app'), [], 'off in this project');
    assert.deepEqual(await names('site'), ['tidy'], 'still on in the others');
    await call(owner, 'PUT', '/api/skills/tidy/everyone', { everyone: false });
    assert.deepEqual(await names('site'), []);
  });

  await t.test('a run that reaches its usage limit carries on with the fallback model', async () => {
    assert.equal((await call(owner, 'PATCH', '/api/settings', { fallbackModel: 'not a model' })).status, 400);
    assert.equal((await call(owner, 'PATCH', '/api/settings', { fallbackModel: 'claude-haiku-5-5' })).data.settings.fallbackModel, 'claude-haiku-5-5');
    // Work left from earlier steps would be counted as this one's.
    await waitFor('earlier work to finish', async () => !(await state()).runs.some((r: any) => r.status === 'queued' || r.status === 'running'));
    const calls: any[] = [];
    const simulated = rt.runner;
    rt.runner = {
      name: 'limited',
      run: async (input: any) => {
        calls.push({ model: input.model, resume: input.resume, prompt: input.prompt });
        if (calls.length === 1) {
          input.onSession?.('session-limit');
          return { sessionId: 'session-limit', result: '', turns: 1, error: "You've hit your limit. It resets at 3pm." };
        }
        return { sessionId: 'session-limit', result: 'Finished on the other model.', turns: 1, error: null };
      },
    };
    try {
      await call(owner, 'POST', '/api/messages', { scope: 'p:site', text: 'Summarise the open work' });
      const run = await waitFor('the run to finish', async () => (await state()).runs.find((r: any) => r.scope === 'p:site' && r.status === 'done'));
      assert.equal(calls.length, 2);
      assert.notEqual(calls[0].model, 'claude-haiku-5-5');
      assert.deepEqual([calls[1].model, calls[1].resume], ['claude-haiku-5-5', 'session-limit'], 'the same session, on the fallback model');
      assert.match(calls[1].prompt, /cut off by a usage limit/);
      assert.equal(run.model, 'claude-haiku-5-5');
      const texts = (await state()).messages.filter((m: any) => m.scope === 'p:site').map((m: any) => m.text);
      assert.ok(texts.some((x: string) => /reached the usage limit for .* and is carrying on with Haiku 5\.5\./.test(x)));
      assert.ok(texts.includes('Finished on the other model.'));

      // Any other failure is left alone, and so is a limit when no fallback is set.
      calls.length = 0;
      rt.runner.run = async (input: any) => { calls.push(input.model); return { sessionId: null, result: '', turns: 1, error: 'The repository could not be read.' }; };
      await call(owner, 'POST', '/api/messages', { scope: 'p:site', text: 'And again' });
      await waitFor('the failed run', async () => (await state()).runs.find((r: any) => r.scope === 'p:site' && r.status === 'failed'));
      assert.equal(calls.length, 1);
    } finally {
      rt.runner = simulated;
    }
  });
});
