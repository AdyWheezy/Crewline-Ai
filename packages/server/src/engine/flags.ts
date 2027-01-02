import { isTest } from '@crewline/protocol';
import type { Ctx } from './context.ts';
import { matchesAny } from './text.ts';
import type { FileDiff } from '@crewline/protocol';
import type { Candidate, Flag, Project } from './types.ts';

/**
 * Files that decide what a check, a tool or CI does. A change here can make a check pass without fixing anything.
 * No list is ever complete, which is why work that isn't proved some other way needs a review besides.
 */
const CONFIG = ['*.config.*', 'vitest.workspace.*', 'tsconfig*.json', 'jsconfig*.json', 'webpack.*', '{deno,turbo,nx,lerna,project,global,workspace,vercel}.json*', 'pnpm-workspace.yaml', 'bunfig.toml',
  '{gnu,bsd,}makefile', '*.mk', 'justfile', '*.just', 'taskfile.*', 'rakefile', 'gulpfile.*', 'gruntfile.*', 'jakefile*', 'procfile*', 'cmakelists.txt', '*.cmake', 'dockerfile*', '*.dockerfile', '{docker-,}compose*.y*ml',
  'setup.{py,cfg}', 'pyproject.toml', '{pytest,tox,mypy}.ini', 'conftest.py', 'noxfile.py', 'sitecustomize.py', 'ruff.toml', 'phpunit.xml*', 'phpstan.neon*',
  'cargo.toml', 'build.rs', 'rust-toolchain*', 'clippy.toml', 'rustfmt.toml', 'pom.xml', '*.gradle*', 'gradle.properties', 'gradlew*', 'mvnw*', 'gradle/wrapper/**', 'build.sbt', 'mix.exs', 'package.swift',
  '*.{csproj,fsproj,vbproj,sln,slnx,props,targets,runsettings}', 'nuget.config', '{module,build,workspace}.bazel', '*.bzl', 'jenkinsfile*', 'azure-pipelines*', 'lefthook.*', 'codeowners', '*.{bat,cmd,com,exe,ps1}', 'node_modules', '**/node_modules/**', '**/__mocks__/**'];
/** In the top folder, a settings file by its looks is one, whatever tool it is for. */
const TOP_CONFIG = /^[^/]+\.(?:toml|ini|cfg|conf|ya?ml|properties)$/i;
const DOTFILE = /(?:^|\/)\.[^/]/;
const MANIFESTS = ['requirements*.txt', 'pyproject.toml', 'pipfile', 'go.mod', 'go.work', 'cargo.toml', 'gemfile', 'composer.json', 'pom.xml', 'build.gradle*', '*.csproj', 'pubspec.yaml', 'mix.exs', 'package.swift'];
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock*', 'deno.lock', 'uv.lock', 'poetry.lock', 'pdm.lock', 'pipfile.lock', 'go.sum', 'go.work.sum', 'cargo.lock', 'gemfile.lock', 'composer.lock', 'pubspec.lock', 'mix.lock', 'package.resolved', 'packages.lock.json', 'gradle.lockfile'];
const LARGE = { lines: 600, files: 40, chars: 60_000 };
/** How much there is to read. A few lines can be as long as a book, and what can't be shown can't be read at all. */
const length = (f: FileDiff | undefined): number => (!f || f.binary ? 0 : f.patch === null ? Infinity : f.patch.split('\n').reduce((n, l) => n + (/^[+-]/.test(l) ? l.length : 0), 0));
/** A submodule: which version of another repository is used. Nothing in it is part of the change. */
const POINTER = /^(?:(?:new|deleted) file mode|index \S+) 160000$/m;

export const isConfig = (path: string): boolean => DOTFILE.test(path) || TOP_CONFIG.test(path) || matchesAny(CONFIG, path);

/** What a person should know before this is merged. Read from the change itself and the project as it is now, never from what the agent says about it. */
export async function flagsFor(ctx: Ctx, project: Project, c: Pick<Candidate, 'baseSha' | 'headSha' | 'files'>): Promise<{ flags: Flag[]; flagged: Partial<Record<Flag, string[]>> }> {
  const out = new Set<Flag>(), flagged: Partial<Record<Flag, string[]>> = {}, { git } = ctx.s, diff = await git.diff(project, c.baseSha, c.headSha);
  const patches = new Map<string, FileDiff>(diff.files.map((f) => [f.path, f])), json = new Map<string, Packages>(), asks = project.checkWith.dependencies;
  for (const f of c.files) if (/(?:^|\/)package\.json$/i.test(f.path)) json.set(f.path, packages(await git.file(project, c.baseSha, patches.get(f.path)?.oldPath ?? f.path), await git.file(project, c.headSha, f.path)));
  const named = await namedByChecks(ctx, project, c.baseSha);
  for (const f of c.files) {
    const flag = (name: Flag): void => { out.add(name); const at = flagged[name] ??= []; if (at.length < 20 && !at.includes(f.path)) at.push(f.path); };
    const patch = patches.get(f.path), both = [f.path, patch?.oldPath ?? f.path], test = both.some((p) => isTest(project.testPaths, p)), lock = matchesAny(LOCKFILES, f.path);
    if (f.change !== 'added' && test) flag('tests-changed');
    if (both.some((p) => matchesAny(project.checkWith.protectedPaths, p))) flag('protected-path');
    if (json.get(f.path)?.other || (!lock && both.some((p) => isConfig(p) || (!test && named(p))))) flag('check-config');
    if (patch?.binary) flag('binary');
    const elsewhere = lock || POINTER.test(patch?.patch ?? '');
    if (asks && (elsewhere || json.get(f.path)?.dependencies || matchesAny(MANIFESTS, f.path))) flag('dependency');
    // It says where the code comes from that the checks run with, so somebody looks at it also where new packages are fine.
    if (elsewhere && !asks) flag('check-config');
  }
  // A lockfile comes with its own thousands of lines, which say nothing about how much there is to read.
  const read = c.files.filter((f) => !matchesAny(LOCKFILES, f.path));
  if (read.reduce((n, f) => n + f.added + f.removed, 0) > LARGE.lines || read.length > LARGE.files || read.reduce((n, f) => n + length(patches.get(f.path)), 0) > LARGE.chars) out.add('large');
  if (!project.checks.some((x) => x.required && x.approvedBy)) out.add('no-checks');
  return { flags: [...out], flagged };
}

/** The rules that each work was last looked at with, in this life of the server. */
const looked = new WeakMap<Ctx, Map<string, string>>();
/**
 * A project can protect a path or change its checks while work is on its way, so this is asked again on the exact work
 * before anything is decided about it. Afterwards the row in the store is right.
 */
export async function lookAgain(ctx: Ctx, candidateId: string): Promise<void> {
  const { store } = ctx, rules = (): string => { const p = store.must('project', projectId); return JSON.stringify([p.checkWith, p.testPaths, p.checks, p.setup]); };
  const candidate = store.must('candidate', candidateId), { projectId } = store.must('task', candidate.taskId), seen = looked.get(ctx) ?? new Map<string, string>();
  looked.set(ctx, seen);
  // The work itself never changes, so the same rules say the same about it.
  while (seen.get(candidateId) !== rules()) {
    const before = rules(), { flags, flagged } = await flagsFor(ctx, store.must('project', projectId), candidate), now = store.must('candidate', candidateId);
    if (before !== rules()) continue;
    if ([...flags].sort().join() !== [...now.flags].sort().join()) store.commit({ type: 'candidate.flags', text: 'What stands out about this work has changed', projectId, jobId: now.jobId, taskId: now.taskId }, (w) => w.set('candidate', now, { flags, flagged }));
    if (seen.size > 500) seen.clear();
    seen.set(candidateId, before);
  }
}

interface Packages { dependencies: boolean; /** Scripts, or anything else that tools read from it. */ other: boolean }
const DEPENDENCIES = new Set(['dependencies', 'devDependencies', 'peerDependencies', 'peerDependenciesMeta', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies', 'overrides', 'resolutions']);
const ONLY_WORDS = new Set(['version', 'description', 'keywords', 'author', 'contributors', 'license', 'homepage', 'repository', 'bugs', 'funding', 'private']);
/** Compared as data: the same words can be written in many ways, and only what they mean counts. */
function packages(before: string | null, after: string | null): Packages {
  const was = before === null ? {} : parse(before), now = after === null ? null : parse(after);
  if (!was || !now) return { dependencies: true, other: true };
  const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k]));
  return { dependencies: changed.some((k) => DEPENDENCIES.has(k)), other: changed.some((k) => !DEPENDENCIES.has(k) && !ONLY_WORDS.has(k)) };
}
function parse(text: string): Record<string, unknown> | null {
  try { const v: unknown = JSON.parse(text.replace(/^\uFEFF/, '')); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
}

const INSTALLS = ['preinstall', 'install', 'postinstall', 'prepare'];
/** Whether a file is named by an approved command, or by a package script that one of them runs: what is in it decides what passes. */
async function namedByChecks(ctx: Ctx, project: Project, sha: string): Promise<(path: string) => boolean> {
  if (!project.setup && !project.checks.some((c) => c.approvedBy)) return () => false;
  const scripts = parse(await ctx.s.git.file(project, sha, 'package.json') ?? '{}')?.scripts as Record<string, unknown> | undefined ?? {};
  const left = [project.setup?.command, ...project.checks.filter((c) => c.approvedBy).map((c) => c.command)].filter((c) => c !== undefined), seen = new Set<string>();
  const whole = new Set<string>(), ends = new Set<string>();
  const follow = (name: string): void => { for (const s of [`pre${name}`, name, `post${name}`]) if (Object.hasOwn(scripts, s) && !seen.has(s)) { seen.add(s); left.push(String(scripts[s])); } };
  for (let command = left.pop(); command !== undefined; command = left.pop()) {
    const words = command.toLowerCase().split(/[\s"'`;&|()<>=,]+/).map((w) => w.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')), elsewhere = /(?:^|\s)(?:cd|pushd|--prefix|--cwd|--dir|-c)\s/i.test(command);
    command.split(/[\s"'`;&|()<>=,]+/).forEach((w) => follow(w));
    if (/\b(?:npm|pnpm|yarn|bun)\s+(?:ci|i|install)\b|^\s*yarn\s*$/i.test(command)) INSTALLS.forEach(follow);
    if (/\bnpm\s+(?:t|tst)\b/i.test(command)) follow('test');
    words.forEach((w, i) => {
      if (!w) return;
      whole.add(w);
      // `node check` and `node scripts/check` leave the ending out.
      if (w.includes('/') || /^(?:node|tsx|ts-node|bun|deno|python\d?)$/.test(words[i - 1] ?? '')) whole.add(`${w}.*`);
      if (elsewhere && /\.\w+$/.test(w)) ends.add(`/${w}`);
    });
  }
  // Windows starts `node.bat` in the top folder when a command says `node`, and `python -m pytest` takes a `pytest.py` from there.
  return (path) => { const at = path.toLowerCase(); return whole.has(at) || whole.has(at.replace(/(?:\/__init__)?\.\w+$/, '')) || whole.has(at.replace(/\.\w+$/, '.*')) || [...ends].some((e) => at.endsWith(e)); };
}
