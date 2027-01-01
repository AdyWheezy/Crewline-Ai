import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createDemoProject } from '@crewline/adapters/demo';
import { CHECK_ID, newId, type AgentRole } from '@crewline/protocol';
import { accessFor } from '../commands/crew.ts';
import type { Services } from '../ports.ts';

const CREW: { name: string; role: AgentRole }[] = [{ name: 'Ada', role: 'builder' }, { name: 'Ben', role: 'builder' }, { name: 'Cleo', role: 'reviewer' }, { name: 'Pia', role: 'planner' }];

/** The sample project, its checks and a crew that follows scripts. Everything after that is real, so nothing here pretends that work has happened. */
export async function setUpDemo({ store, git, config }: Services, ownerId: string): Promise<void> {
  if (store.one('select 1 from project')) return;
  const folder = join(config.dataDir, 'demo-project');
  // One that is there already was left half made, when Crewline stopped during its first start.
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  createDemoProject(folder);
  const at = store.now().toISOString(), by = { approvedBy: ownerId };
  const project = {
    id: newId('project'), name: 'Todo app', key: 'TODO', source: { kind: 'local' as const, path: folder }, defaultBranch: 'main', landing: 'merge' as const,
    checkWith: { preset: 'important' as const, protectedPaths: [], dependencies: true }, setup: null,
    checks: [{ id: CHECK_ID(), name: 'Tests', command: 'npm test', required: true, timeoutSec: 120, version: 1, ...by }],
    testPaths: ['test/**'], exclusivePaths: ['package-lock.json'], notes: ['A small todo list with no dependencies. Tests run with npm test.'], instructions: '',
    builderId: null, reviewerId: null, plannerId: null, isDemo: true, frozenReason: null, jobCount: 0, archivedAt: null,
  };
  await git.sync({ ...project, version: 1, createdAt: at, updatedAt: at });
  store.commit({ type: 'demo.ready', text: 'The demo is ready', projectId: project.id }, (w) => {
    w.add('project', project);
    if (!store.one('select 1 from agent')) for (const { name, role } of CREW) w.add('agent', { name, role, engine: 'demo', model: null, effort: null, instructions: '', access: accessFor(role), paused: false, archivedAt: null });
  });
}
