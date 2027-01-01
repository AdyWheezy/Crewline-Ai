import type { Candidate, CheckDef, CheckResult, Contract, Criterion, Finding, Project, Review, Task } from './domain.ts';
import { isTest } from './paths.ts';

export type Shown = 'shown' | 'not_shown' | 'broken';
export interface EvidenceRow {
  criterion: Criterion; state: Shown; why: string; checkId: string | null; files: string[];
  /** Crewline saw it fail without the change and pass with it. Only this lets work merge with no person and no review. */
  proven?: boolean;
}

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

const NAMED = /(?<!la)test|spec|jest|mocha|\b(?:ava|tap|tox|nox|cypress|playwright|ci|verify)\b/i, LOOKS = /lint|prettier|biome|format|\bfmt\b|style|typecheck|\btypes?\b|\btsc\b|mypy|pyright|clippy|ruff|flake8|audit|build|compile|bundle|\bvet\b|phpstan|rubocop/i;
const RUNNER = /(?:^|[\s/\\])(?:(?:jest|vitest|mocha|ava|tap|tox|nox|cypress|playwright|r?spec|pytest|phpunit|ctest)(?=\s|$)|node\s(?:.*\s)?--test(?=\s|$)|(?:npm|pnpm|yarn|bun|deno|go|cargo|dotnet|mix|composer|rails)\s+(?:-\S+\s+)*(?:run\s+)?(?:t|tst|test)(?=\s|$)|(?:mvnw?|gradlew?(?:\.bat)?|make|rake)\s(?:.*\s)?(?:test|check|verify)(?=\s|$))/i;
/** Whether a check can run tests at all. One that only looks at the code says nothing about what the code does, also when it looks at the tests. */
export const runsTests = (c: Pick<CheckDef, 'name' | 'command'>): boolean =>
  (NAMED.test(c.name) && !LOOKS.test(c.name)) || c.command.split(/&&|\|\||[;|\n]/).some((part) => part.trim() && (RUNNER.test(part) || !LOOKS.test(`${c.name} ${part}`)));
/** A test that couldn't even be loaded tried nothing. An empty one that only names a new file would fail like this too. */
const NOT_STARTED = /ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|does not provide an export named|No matching export|Failed to (?:resolve import|load url)|Could not resolve|Module not found|ModuleNotFoundError|ImportError|cannot load such file|NoClassDefFoundError|\b(?:Syntax|Indentation|Compile)Error\b|\berror(?:\[E\d+\]|:? (?:TS|CS)\d+)|could not compile|\[build failed\]|COMPILATION ERROR|Compilation failed/;

/** The test files that work really adds or changes, by the project's own idea of a test and not the agent's. */
export const testsIn = (candidate: Pick<Candidate, 'files'>, testPaths: readonly string[]): string[] =>
  candidate.files.filter((f) => f.change !== 'deleted' && isTest(testPaths, f.path)).map((f) => f.path);
/** What the new tests are filed under when they run without the rest of the work. Never the name of a real tree, so it can't count as anything else. */
export const withoutTree = (candidate: Pick<Candidate, 'baseSha' | 'treeSha'>, testPaths: readonly string[]): string => `without:${candidate.baseSha}:${candidate.treeSha}:${testPaths.join(',')}`;

/**
 * Only Crewline may say "shown", and only from results it produced itself. What an agent says proves nothing. It can only
 * point at a test, and that has to be a test the work adds, that a required check ran, and that fails without the work.
 */
export function evidence(contract: Contract, candidate: Candidate, checks: CheckDef[], results: CheckResult[], reviews: Review[], testPaths: readonly string[] = []): EvidenceRow[] {
  const by = resultsFor(candidate, checks, results), base = resultsFor({ treeSha: candidate.baseSha }, checks, results), without = resultsFor({ treeSha: withoutTree(candidate, testPaths) }, checks, results);
  const latest = reviews.filter((r) => r.candidateId === candidate.id && r.status === 'done'), tests = testsIn(candidate, testPaths);
  const runners = checks.filter((c) => c.required && c.approvedBy && runsTests(c)).map((c) => c.id);
  /** The new tests fail on the code as it was, and nothing else was failing there. */
  const needsChange = (id: string): boolean => runners.includes(id) && without.get(id)?.status === 'fail' && base.get(id)?.status === 'pass';
  const started = (id: string): boolean => !NOT_STARTED.test(without.get(id)?.tail ?? ''), steady = (id: string): boolean => !by.get(id)?.flaky && !base.get(id)?.flaky;
  // All new tests run together, so with several things to show nobody knows which of them a failure belongs to.
  const several = contract.acceptance.filter((c) => c.proof === 'test').length > 1;

  return contract.acceptance.map((criterion): EvidenceRow => {
    const claim = candidate.claims.find((c) => c.criterionId === criterion.id), named = claim?.files ?? [], test = criterion.proof === 'test';
    const files = test && claim ? (named.length ? tests.filter((f) => named.includes(f)) : tests) : [];
    const against = latest.flatMap((r) => r.findings).find((f) =>
      isBlocking(f) && !f.waivedBy && f.evidence.kind === 'criterion' && f.evidence.detail.split(/[\s:]/)[0] === criterion.id);
    const seen = latest.flatMap((r) => r.criteria.filter((c) => c.id === criterion.id).map((c) => ({ ...c, by: r.reviewerName })))[0];
    const opinion = seen && `${seen.by} ${seen.met ? 'thinks so' : "isn't sure"}: ${seen.evidence}`;
    const row = (state: Shown, why: string, checkId: string | null = null, proven = false): EvidenceRow => ({ criterion, state, why: state === 'shown' && seen && !seen.met ? `${why}. ${opinion}` : why, checkId, files, proven });
    if (against) return row('broken', against.claim);
    const open = (why: string, id: string | null = null): EvidenceRow => row('not_shown', opinion ? `${why}. ${opinion}` : why, id);
    if (criterion.proof === 'person') return row('not_shown', opinion ?? 'Only you can judge this');

    const ran = (test ? runners : [criterion.proof.slice(6)]).flatMap((id) => by.get(id) ?? []), passed = ran.filter((r) => r.status === 'pass');
    const bad = ran.find((r) => r.status === 'fail' || r.status === 'timeout');
    if (bad) return row('broken', `${bad.name} failed`, bad.checkId);
    if (!test) {
      const r = passed[0];
      if (!r) return open('This check has not passed yet');
      const proven = steady(r.checkId) && (base.get(r.checkId)?.status === 'fail' || (needsChange(r.checkId) && started(r.checkId)));
      return row('shown', proven ? `${r.name} passed, and failed without this change` : `${r.name} passed`, r.checkId, proven);
    }
    if (!tests.length) return open(claim ? 'The agent says so, but added no test' : 'No test was added for this');
    if (!files.length) return open(claim ? "What the agent names isn't a test it added" : 'The agent names no test for this');
    if (!runners.length) return open('No required check runs the tests');
    const proof = passed.find((r) => needsChange(r.checkId)), r = proof ?? passed[0];
    if (!r) return open("The tests haven't passed yet");
    if (proof) {
      const but = !steady(r.checkId) ? `${r.name} passed only on the second try, so that can be luck` : !started(r.checkId) ? `${r.name} passed. Without this change the new test can't even start, which says little by itself`
        : several ? `${r.name} passed, and new tests fail without this change. Crewline can't tell which of them shows this` : null;
      return row('shown', but ?? `${r.name} passed, and the new test fails without this change`, r.checkId, !but);
    }
    if (without.get(r.checkId)?.status === 'pass') return open(candidate.files.length === tests.length ? 'Only tests were added, and they pass on the code as it was' : 'The new test passes without this change too, so it shows nothing', r.checkId);
    return open(base.get(r.checkId)?.status === 'fail' ? `${r.name} already failed before this change, so nobody can tell what the new test shows` : `${r.name} passed, but Crewline hasn't seen the new test fail without this change`, r.checkId);
  });
}

/** Reasoning alone is advice, except about security or lost data. So is a command that Crewline didn't see fail itself. */
export function isBlocking(f: Finding): boolean {
  if (f.severity !== 'blocking') return false;
  if (f.evidence.kind === 'criterion') return true;
  if (f.evidence.kind === 'failing_command') return f.confirmed === true;
  return f.topic === 'security' || f.topic === 'data-loss';
}
export const verdict = (findings: Finding[]): 'clear' | 'blocking' => (findings.some((f) => isBlocking(f) && !f.waivedBy) ? 'blocking' : 'clear');
/** Something a reviewer wants changed that Crewline could neither confirm nor rule out. It sends nothing back, and it isn't passed over either. */
export const isDoubt = (f: Finding): boolean => f.severity === 'blocking' && !isBlocking(f) && f.confirmed !== false && !f.waivedBy;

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
export function mayLandAlone(project: Pick<Project, 'checkWith' | 'checks'>, task: Pick<Task, 'contract'>, candidate: Pick<Candidate, 'flags' | 'added' | 'removed'>, rows: EvidenceRow[], review: Pick<Review, 'findings'> & Partial<Pick<Review, 'criteria'>> | null = null): { ok: boolean; why: string } {
  const no = (why: string) => ({ ok: false, why });
  if (project.checkWith.preset === 'everything') return no('You approve every merge');
  if (!project.checks.some((c) => c.required && c.approvedBy)) return no('No check proves this project works');
  if (candidate.flags.length) return no(FLAG_TEXT[candidate.flags[0]!]);
  if (task.contract.risk === 'high') return no('Marked as high risk');
  if (!rows.length || rows.some((r) => r.state !== 'shown')) return no('Not everything you asked for is shown to work');
  if (review?.findings.some(isDoubt)) return no("The reviewer found something that Crewline couldn't check itself");
  if (review?.criteria?.some((c) => !c.met && rows.some((r) => r.criterion.id === c.id))) return no("The reviewer isn't sure that everything you asked for is met");
  if (!review && !rows.every((r) => r.proven)) return no('Nobody reviewed it, and what Crewline saw by itself is too little');
  if (project.checkWith.preset === 'problems') return { ok: true, why: 'Checks and review passed, and nothing was flagged' };
  if (task.contract.risk !== 'low') return no('Not a small, low-risk change');
  if (candidate.added + candidate.removed > 60) return no('Larger than a small change');
  return { ok: true, why: 'Small, low risk, and shown to work' };
}

export const FLAG_TEXT: Record<Candidate['flags'][number], string> = {
  'tests-changed': 'Existing tests were changed', 'protected-path': 'Touches a protected path', dependency: 'Adds or changes a dependency',
  large: 'A large change', 'check-config': 'Changes settings or scripts that checks or CI may use', binary: 'Adds binary files', 'no-checks': 'No automatic proof',
};
