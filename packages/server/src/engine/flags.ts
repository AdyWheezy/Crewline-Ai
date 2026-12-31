import type { Ctx } from './context.ts';
import { matchesAny } from './text.ts';
import type { FileDiff } from '@crewline/protocol';
import type { Flag, Project } from './types.ts';
import type { Submission } from '../ports.ts';

const TESTS = ['**/{test,tests,__tests__,spec,specs}/**', '*.test.*', '*.spec.*', '*_test.*', 'test_*.py', '*Test.java', '*Tests.cs'];
/** Files that decide what a check or CI does. A change here can make a check pass without fixing anything. */
const CHECKS = ['.github/**', '.gitlab-ci.yml', '.circleci/**', 'azure-pipelines.yml', 'Jenkinsfile', '.husky/**', 'lefthook.y*ml', '.pre-commit-config.yaml', 'Makefile', 'justfile', 'tox.ini', 'pytest.ini', 'conftest.py',
  '{jest,vitest,playwright,cypress,karma,babel}.config.*', '.mocharc*', 'tsconfig*.json', '{.eslintrc*,eslint.config.*,.oxlintrc.json,ruff.toml,.flake8,.rubocop.yml,phpunit.xml*}'];
const MANIFESTS = ['package.json', 'requirements*.txt', 'pyproject.toml', 'Pipfile', 'go.mod', 'Cargo.toml', 'Gemfile', 'composer.json', 'pom.xml', 'build.gradle*', '*.csproj', 'pubspec.yaml'];
const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock*', 'uv.lock', 'poetry.lock', 'Pipfile.lock', 'go.sum', 'Cargo.lock', 'Gemfile.lock', 'composer.lock'];
const LARGE = { lines: 600, files: 40 };

export const isTest = (project: Pick<Project, 'testPaths'>, path: string): boolean => matchesAny(project.testPaths.length ? project.testPaths : TESTS, path);

/** What a person should know before this is merged. Read from the change itself, never from what the agent says about it. */
export async function flagsFor(ctx: Ctx, project: Project, sub: Submission): Promise<Flag[]> {
  const out = new Set<Flag>(), diff = await ctx.s.git.diff(project, sub.baseSha, sub.headSha).catch(() => null);
  const patches = new Map<string, FileDiff>((diff?.files ?? []).map((f) => [f.path, f]));
  for (const f of sub.files) {
    const patch = patches.get(f.path), old = patch?.oldPath ?? f.path;
    if (f.change !== 'added' && (isTest(project, f.path) || isTest(project, old))) out.add('tests-changed');
    if (matchesAny(project.checkWith.protectedPaths, f.path) || matchesAny(project.checkWith.protectedPaths, old)) out.add('protected-path');
    if (matchesAny(CHECKS, f.path) || matchesAny(CHECKS, old)) out.add('check-config');
    if (patch?.binary) out.add('binary');
    const manifest = matchesAny(MANIFESTS, f.path);
    if (f.path.endsWith('package.json')) {
      const lines = changedLines(patch);
      if (!lines || lines.some((l) => /"[^"]*(?:test|check|lint|build|typecheck|prepare|install|verify|ci)[^"]*"\s*:\s*"/i.test(l) && !isVersion(l))) out.add('check-config');
      if (project.checkWith.dependencies && (!lines || lines.some(isVersion))) out.add('dependency');
    } else if (project.checkWith.dependencies && (manifest || matchesAny(LOCKFILES, f.path))) out.add('dependency');
  }
  // A lockfile comes with its own thousands of lines, which say nothing about how much there is to read.
  const read = sub.files.filter((f) => !matchesAny(LOCKFILES, f.path));
  if (read.reduce((n, f) => n + f.added + f.removed, 0) > LARGE.lines || read.length > LARGE.files) out.add('large');
  if (!project.checks.some((c) => c.required && c.approvedBy)) out.add('no-checks');
  return [...out];
}
const changedLines = (f: FileDiff | undefined): string[] | null => f?.patch?.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l)).map((l) => l.slice(1)) ?? null;
/** `"left-pad": "^1.3.0"`, or anything else a package manager can fetch. */
const isVersion = (line: string): boolean => /"(?!version")[@\w./-]+"\s*:\s*"(?:[\^~<>=v]*\d+\.|\*|latest|next|workspace:|npm:|git|github:|file:|link:|https?:)/.test(line);
