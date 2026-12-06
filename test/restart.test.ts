import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';

test('accounts, sessions and projects survive a restart', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'crewline-'));
  const cfg = loadConfig({ databaseUrl: '', dataDir, agentSpeed: 0.01, log: false, agentMode: 'simulated', secretKeyFile: path.join(dataDir, 'secret.key'), verifyGithubTokens: false, workspaceDir: path.join(dataDir, 'ws') });
  try {
    let server = await buildApp(cfg);
    const register = await server.app.inject({
      method: 'POST', url: '/api/auth/register',
      payload: { name: 'Ada', email: 'ada@example.com', password: 'correct horse' },
    });
    assert.equal(register.statusCode, 200);
    const cookie = String(register.headers['set-cookie']).split(';')[0];
    const project = await server.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: { name: 'Billing', key: 'BIL' } });
    assert.equal(project.statusCode, 200);
    const token = 'github_pat_' + 'Qq7'.repeat(14);
    assert.equal((await server.app.inject({ method: 'PUT', url: '/api/settings/github-token', headers: { cookie }, payload: { token } })).statusCode, 200);
    await server.close();

    server = await buildApp(cfg);
    const status = await server.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie } });
    assert.equal(status.json().setup, false);
    assert.equal(status.json().user.name, 'Ada');
    const state = await server.app.inject({ method: 'GET', url: '/api/state', headers: { cookie } });
    assert.deepEqual(state.json().projects.map((p: any) => p.id), ['bil']);
    assert.equal(state.json().agents.length, 6, 'agents are not seeded twice');
    assert.equal(await server.runtime.secrets.githubTokenFor(null), 'github_pat_' + 'Qq7'.repeat(14), 'saved tokens can be read after a restart');
    await server.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
