import { CHECK_ID, newId, type Project } from '@crewline/protocol';
import { Refused, type Caller, type Handlers, type Services } from '../ports.ts';
import { actor, given } from './shared.ts';

const TEST_PATHS = ['**/*.test.*', '**/*.spec.*', '**/*_test.*', '**/test/**', '**/tests/**', '**/__tests__/**'];
const EXCLUSIVE = ['**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', '**/bun.lock', '**/Cargo.lock', '**/go.sum', '**/poetry.lock', '**/uv.lock', '**/composer.lock', '**/Gemfile.lock', '**/migrations/**'];
const SETUP_SEC = 600;

/** SHOP from "Shop front", or SHOP2 when that is taken. */
export function keyFor(name: string, taken: ReadonlySet<string>): string {
  const base = name.normalize('NFKD').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^\d+/, '').slice(0, 4) || 'PROJ';
  for (let n = 1; ; n++) { const key = n === 1 ? base : `${base}${n}`; if (!taken.has(key)) return key; }
}

const change = (s: Services, by: Caller, id: string, text: (p: Project) => string, patch: (p: Project) => Partial<Project>): Project => {
  const was = s.store.must('project', id);
  const now = s.store.commit({ type: 'project.changed', text: text(was), actor: actor(by), projectId: id }, (w) => w.set('project', was, patch(was)));
  s.supervisor.wake();
  return now;
};
function agentFor(s: Services, id: string | null | undefined, role: 'builder' | 'reviewer' | 'planner'): void {
  if (!id) return;
  const agent = s.store.must('agent', id);
  if (agent.role !== role || agent.archivedAt) throw new Refused(422, `${agent.name} can't be the ${role} here.`);
}

export const projects: Handlers = {
  'folders.list': ({ git }, { path }) => git.folders(path),
  'project.inspect': ({ git }, { source }) => git.inspect(source),

  async 'project.create'(s, input, by) {
    const found = await s.git.inspect(input.source);
    if (!found.ok) throw new Refused(422, found.problem ?? "Crewline can't use that repository.");
    const defaultBranch = input.defaultBranch ?? found.defaultBranch;
    if (!defaultBranch) throw new Refused(422, 'That repository has no commits yet. Make a first commit, then add it.');
    const source: Project['source'] = found.kind === 'local' ? { kind: 'local', path: input.source } : { kind: 'remote', url: input.source };
    const same = () => s.store.list('project').find((p) => JSON.stringify(p.source) === JSON.stringify(source));
    const refuseSame = () => { const p = same(); if (p) throw new Refused(409, p.archivedAt ? `That is already here as ${p.name}, put away. Bring it back instead.` : `That is already here as ${p.name}.`); };
    refuseSame();
    const draft = {
      id: newId('project'), name: input.name, key: '', source, defaultBranch, landing: 'merge' as const,
      checkWith: { preset: 'important' as const, protectedPaths: [], dependencies: true },
      setup: input.setup ? { command: input.setup, approvedBy: by.member.id, timeoutSec: SETUP_SEC } : null,
      checks: input.checks.map((c) => ({ id: CHECK_ID(), ...c, timeoutSec: 600, version: 1, approvedBy: by.member.id })),
      testPaths: TEST_PATHS, exclusivePaths: EXCLUSIVE, notes: [], instructions: '', builderId: null, reviewerId: null, plannerId: null,
      isDemo: false, frozenReason: null, jobCount: 0, archivedAt: null,
    };
    // Copied first: a project that can't be read is never added.
    const at = s.store.now().toISOString();
    try { await s.git.sync({ ...draft, version: 1, createdAt: at, updatedAt: at }); }
    catch (err) { throw new Refused(422, `Crewline couldn't copy that repository: ${s.vault.redact(err instanceof Error ? err.message : String(err)).split('\n')[0]}`); }
    return s.store.tx(() => {
      refuseSame();
      const key = keyFor(input.name, new Set(s.store.list('project').map((p) => p.key)));
      return s.store.commit({ type: 'project.added', text: `Added ${input.name}`, actor: actor(by), projectId: draft.id }, (w) => w.add('project', { ...draft, key }));
    });
  },

  'project.update'(s, { id, checkWith, setup, ...rest }, by) {
    agentFor(s, rest.builderId, 'builder'); agentFor(s, rest.reviewerId, 'reviewer'); agentFor(s, rest.plannerId, 'planner');
    return change(s, by, id, (p) => `Changed the settings of ${p.name}`, (p) => ({
      ...given(rest),
      ...(checkWith ? { checkWith: { ...p.checkWith, ...given(checkWith) } } : {}),
      ...(setup === undefined ? {} : { setup: setup?.command ? { ...setup, approvedBy: by.member.id } : null }),
      // What runs before the checks decides what they find, so what they found before no longer counts.
      ...(setup === undefined || (setup?.command || null) === (p.setup?.command ?? null) ? {} : { checks: p.checks.map((c) => ({ ...c, version: c.version + 1 })) }),
    }));
  },

  'project.setCheck': (s, { projectId, checkId, ...input }, by) =>
    change(s, by, projectId, () => `${checkId ? 'Changed' : 'Added'} the check "${input.name}"`, ({ checks }) => {
      const had = checks.find((c) => c.id === checkId);
      if (checkId && !had) throw new Refused(404, 'That check no longer exists.');
      if (checks.some((c) => c !== had && c.name.toLowerCase() === input.name.toLowerCase())) throw new Refused(409, `There is already a check called "${input.name}".`);
      const next = { ...input, id: had?.id ?? CHECK_ID(), version: had ? had.version + (had.command === input.command && had.timeoutSec === input.timeoutSec ? 0 : 1) : 1, approvedBy: by.member.id };
      return { checks: had ? checks.map((c) => (c === had ? next : c)) : [...checks, next] };
    }),

  'project.removeCheck': (s, { projectId, checkId }, by) =>
    change(s, by, projectId, (p) => `Removed the check "${p.checks.find((c) => c.id === checkId)?.name ?? 'unknown'}"`, ({ checks }) => {
      if (!checks.some((c) => c.id === checkId)) throw new Refused(404, 'That check no longer exists.');
      return { checks: checks.filter((c) => c.id !== checkId) };
    }),

  'project.unfreeze'(s, { id }, by) {
    const project = change(s, by, id, (p) => `${p.name} can merge again`, () => ({ frozenReason: null }));
    for (const d of s.store.list('decision', `status = 'open' and json_extract(doc, '$.kind') = 'frozen' and json_extract(doc, '$.projectId') = ?`, id))
      s.store.commit({ type: 'decision.expired', text: '', projectId: id }, (w) => w.set('decision', d, { status: 'expired' }));
    return project;
  },

  'project.archive'(s, { id, archived }, by) {
    if (archived && s.store.one(`select 1 from job where projectId = ? and state not in ('done', 'dropped')`, id)) throw new Refused(409, 'Finish or stop its open jobs first.');
    return change(s, by, id, (p) => (archived ? `Put ${p.name} away` : `Brought ${p.name} back`), () => ({ archivedAt: archived ? s.store.now().toISOString() : null }));
  },
};
