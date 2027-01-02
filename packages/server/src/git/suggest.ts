import type { ProjectSuggestion } from '@crewline/protocol';

type Suggested = Pick<ProjectSuggestion, 'setup' | 'checks'>;
/** The files at the top of the repository worth reading before suggesting anything. */
export const TELLING = ['package.json', 'pyproject.toml', 'pytest.ini', 'tox.ini', 'requirements.txt', 'Makefile', 'makefile', 'composer.json', 'deno.json', 'deno.jsonc', 'Gemfile'];

const SCRIPTS: [name: string, scripts: string[]][] = [['Tests', ['test', 'test:unit', 'unit']], ['Types', ['typecheck', 'type-check', 'check-types', 'types', 'tsc']], ['Lint', ['lint']], ['Build', ['build']]];

/**
 * Guesses how to install and check a project from the files it has. Script names come from a fixed list, never from the
 * repository, and nothing here runs before a person approves it.
 */
export function suggest(files: Set<string>, read: (path: string) => string | null): Suggested {
  const checks: ProjectSuggestion['checks'] = [], setups: string[] = [];
  const add = (name: string, command: string, why: string): void => { if (!checks.some((c) => c.name === name)) checks.push({ name, command, why }); };

  const pkg = parse(read('package.json'));
  if (pkg) {
    const [tool, setup] = files.has('pnpm-lock.yaml') ? ['pnpm', 'pnpm install --frozen-lockfile'] : files.has('yarn.lock') ? ['yarn', files.has('.yarnrc.yml') ? 'yarn install --immutable' : 'yarn install --frozen-lockfile']
      : files.has('bun.lock') || files.has('bun.lockb') ? ['bun', 'bun install --frozen-lockfile'] : ['npm', files.has('package-lock.json') || files.has('npm-shrinkwrap.json') ? 'npm ci' : 'npm install'];
    if (setup !== 'npm install' || pkg.dependencies || pkg.devDependencies || pkg.workspaces) setups.push(setup);
    const scripts = (typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {}) as Record<string, unknown>;
    for (const [name, options] of SCRIPTS) {
      const script = options.find((o) => typeof scripts[o] === 'string' && !/no test specified/.test(scripts[o]));
      if (script) add(name, script === 'test' && tool !== 'bun' ? `${tool} test` : `${tool} run ${script}`, `package.json has a "${script}" script`);
    }
  }

  const py = read('pyproject.toml') ?? '', needs = read('requirements.txt') ?? '';
  if (py || needs || files.has('setup.py') || files.has('pytest.ini') || files.has('tox.ini')) {
    const run = files.has('uv.lock') ? 'uv run ' : files.has('poetry.lock') ? 'poetry run ' : 'python -m ';
    setups.push(files.has('uv.lock') ? 'uv sync --frozen' : files.has('poetry.lock') ? 'poetry install' : needs ? 'python -m pip install -r requirements.txt' : 'python -m pip install -e .');
    if (/pytest/.test(py + needs) || files.has('pytest.ini') || files.has('conftest.py') || [...files].some((f) => /^tests?\/(.*\/)?test_[^/]+\.py$/.test(f))) add('Tests', `${run}pytest`, 'The project uses pytest');
    if (/\[tool\.ruff/.test(py) || files.has('ruff.toml')) add('Lint', `${run}ruff check .`, 'The project sets up ruff');
    if (/\[tool\.mypy/.test(py) || files.has('mypy.ini')) add('Types', `${run}mypy .`, 'The project sets up mypy');
  }
  if (files.has('go.mod')) { setups.push('go mod download'); add('Tests', 'go test ./...', 'go.mod is a Go module'); add('Vet', 'go vet ./...', 'go.mod is a Go module'); }
  if (files.has('Cargo.toml')) { setups.push('cargo fetch'); add('Tests', 'cargo test', 'Cargo.toml is a Rust project'); add('Lint', 'cargo clippy -- -D warnings', 'Cargo.toml is a Rust project'); }
  if (files.has('deno.json') || files.has('deno.jsonc')) add('Tests', 'deno test', 'The project uses Deno');
  if (files.has('Gemfile')) { setups.push('bundle install'); if ([...files].some((f) => f.startsWith('spec/'))) add('Tests', 'bundle exec rspec', 'There is a spec folder'); }
  const php = parse(read('composer.json'));
  if (php) { setups.push('composer install'); if ((php.scripts as Record<string, unknown> | undefined)?.test) add('Tests', 'composer test', 'composer.json has a "test" script'); }
  if (files.has('mix.exs')) { setups.push('mix deps.get'); add('Tests', 'mix test', 'mix.exs is an Elixir project'); }
  if (files.has('pom.xml')) add('Tests', 'mvn -q test', 'pom.xml is a Maven project');
  if (files.has('gradlew')) add('Tests', process.platform === 'win32' ? 'gradlew.bat test' : './gradlew test', 'The project has a Gradle wrapper');
  if ([...files].some((f) => /^[^/]+\.(sln|slnx|csproj|fsproj)$/.test(f))) { setups.push('dotnet restore'); add('Tests', 'dotnet test', 'The project uses .NET'); }
  const make = read('Makefile') ?? read('makefile') ?? '';
  for (const [name, targets] of [['Tests', ['test', 'tests']], ['Lint', ['lint']], ['Checks', ['check']]] as const) {
    const target = targets.find((t) => new RegExp(`^${t}\\s*:(?!=)`, 'm').test(make));
    if (target) add(name, `make ${target}`, `The Makefile has a "${target}" target`);
  }
  return { setup: setups.length ? setups.join(' && ') : null, checks };
}
function parse(text: string | null): Record<string, unknown> | null {
  try { const v: unknown = JSON.parse((text ?? '').replace(/^\uFEFF/, '')); return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
}

const NAMED = /(^|\/)(AGENTS(\.override)?\.md|CLAUDE(\.local)?\.md|\.mcp\.json|opencode\.jsonc?)$/;
const KNOWN = /^((?:.*\/)?\.(?:claude|codex|opencode|agents))\/([^/]+)(\/)?/;
/** Any other dot folder with these in it belongs to some coding agent as well. */
const ALIKE = /^((?:.*\/)?\.(?!git|github|vscode|idea|husky|devcontainer)[\w-]+)\/(mcp\.json|hooks\.json|hooks|skills|rules|agents|commands)(\/|$)/;

/** Settings, hooks and tool servers a repository brings along for coding agents. Folders are named once, not file by file. */
export function agentConfig(files: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const f of files) {
    if (NAMED.test(f)) { out.add(f); continue; }
    const m = KNOWN.exec(f) ?? ALIKE.exec(f);
    if (m) out.add(`${m[1]}/${m[2]}${m[3] === '/' ? '/' : ''}`);
  }
  return [...out].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)).slice(0, 50);
}
