import type { Candidate, CheckDef, CheckResult, Contract, Criterion, Finding, Project, Review, Task } from './domain.ts';

export type Shown = 'shown' | 'not_shown' | 'broken';
export interface EvidenceRow { criterion: Criterion; state: Shown; why: string; checkId: string | null; files: string[] }

/** The results that count for a candidate: same tree, same version of the check. */
export function resultsFor(candidate: Pick<Candidate, 'treeSha'>, checks: CheckDef[], results: CheckResult[]): Map<string, CheckResult> {
  const out = new Map<string, CheckResult>();
  for (const r of results) {
    if (r.treeSha !== candidate.treeSha || checks.find((c) => c.id === r.checkId)?.version !== r.checkVersion) continue;
    const had = out.get(r.checkId);
    if (!had || had.updatedAt < r.updatedAt) out.set(r.checkId, r);
  }
  return out;
}

/** Only Crewline may say "shown", and only from a result it produced itself. An agent's claim alone never counts. */
export function evidence(contract: Contract, candidate: Candidate, checks: CheckDef[], results: CheckResult[], reviews: Review[]): EvidenceRow[] {
  const by = resultsFor(candidate, checks, results);
  const latest = reviews.filter((r) => r.candidateId === candidate.id && r.status === 'done');
  return contract.acceptance.map((criterion): EvidenceRow => {
    const claim = candidate.claims.find((c) => c.criterionId === criterion.id);
    const files = (claim?.files ?? []).filter((f) => candidate.files.some((x) => x.path === f && x.change !== 'deleted'));
    const row = (state: Shown, why: string, checkId: string | null = null): EvidenceRow => ({ criterion, state, why, checkId, files });
    const against = latest.flatMap((r) => r.findings).find((f) =>
      isBlocking(f) && !f.waivedBy && f.evidence.kind === 'criterion' && f.evidence.detail.split(/[\s:]/)[0] === criterion.id);
    if (against) return row('broken', against.claim);
    const id = criterion.proof.startsWith('check:') ? criterion.proof.slice(6) : claim?.checkId ?? null;
    const result = id ? by.get(id) : undefined;
    if (result && (result.status === 'fail' || result.status === 'timeout')) return row('broken', `${result.name} failed`, id);
    const passed = result?.status === 'pass';
    if (criterion.proof.startsWith('check:') && passed) return row('shown', `${result.name} passed`, id);
    if (criterion.proof === 'test' && passed && files.length) return row('shown', `${result.name} passed`, id);
    const seen = latest.flatMap((r) => r.criteria.filter((c) => c.id === criterion.id).map((c) => ({ ...c, by: r.reviewerName })))[0];
    if (seen) return row('not_shown', seen.met ? `${seen.by} thinks so: ${seen.evidence}` : `${seen.by} isn't sure: ${seen.evidence}`);
    if (criterion.proof === 'person') return row('not_shown', 'Only you can judge this');
    return row('not_shown', claim ? 'The agent says so. No test shows it' : 'No test shows this');
  });
}

/** Reasoning alone is advice, except about security or lost data. A command that didn't fail for us is advice too. */
export function isBlocking(f: Finding): boolean {
  if (f.severity !== 'blocking') return false;
  if (f.evidence.kind === 'criterion') return true;
  if (f.evidence.kind === 'failing_command') return f.confirmed !== false;
  return f.topic === 'security' || f.topic === 'data-loss';
}
export const verdict = (findings: Finding[]): 'clear' | 'blocking' => (findings.some((f) => isBlocking(f) && !f.waivedBy) ? 'blocking' : 'clear');

export type ChecksState = { state: 'none' | 'pending' | 'pass' | 'fail' | 'unrunnable'; failed: CheckResult[] };
export function checksState(candidate: Pick<Candidate, 'treeSha'>, checks: CheckDef[], results: CheckResult[]): ChecksState {
  const need = checks.filter((c) => c.required && c.approvedBy);
  if (!need.length) return { state: 'none', failed: [] };
  const by = resultsFor(candidate, checks, results);
  const got = need.map((c) => by.get(c.id));
  const failed = got.filter((r): r is CheckResult => r?.status === 'fail' || r?.status === 'timeout');
  if (failed.length) return { state: 'fail', failed };
  if (got.some((r) => r?.status === 'error')) return { state: 'unrunnable', failed: got.filter((r): r is CheckResult => r?.status === 'error') };
  return { state: got.every((r) => r?.status === 'pass') ? 'pass' : 'pending', failed: [] };
}

/** Whether a task may merge without a person, and the sentence recorded in the history either way. */
export function mayLandAlone(project: Pick<Project, 'checkWith' | 'checks'>, task: Pick<Task, 'contract'>, candidate: Pick<Candidate, 'flags' | 'added' | 'removed'>, rows: EvidenceRow[]): { ok: boolean; why: string } {
  const no = (why: string) => ({ ok: false, why });
  if (project.checkWith.preset === 'everything') return no('You approve every merge');
  if (!project.checks.some((c) => c.required && c.approvedBy)) return no('No check proves this project works');
  if (candidate.flags.length) return no(FLAG_TEXT[candidate.flags[0]!]);
  if (task.contract.risk === 'high') return no('Marked as high risk');
  if (rows.some((r) => r.state !== 'shown')) return no('Not everything you asked for is shown to work');
  if (project.checkWith.preset === 'problems') return { ok: true, why: 'Checks and review passed, and nothing was flagged' };
  if (task.contract.risk !== 'low') return no('Not a small, low-risk change');
  if (candidate.added + candidate.removed > 60) return no('Larger than a small change');
  return { ok: true, why: 'Small, low risk, and shown to work' };
}

export const FLAG_TEXT: Record<Candidate['flags'][number], string> = {
  'tests-changed': 'Existing tests were changed', 'protected-path': 'Touches a protected path', dependency: 'Adds or changes a dependency',
  large: 'A large change', 'check-config': 'Changes how checks or CI run', binary: 'Adds binary files', 'no-checks': 'No automatic proof',
};
