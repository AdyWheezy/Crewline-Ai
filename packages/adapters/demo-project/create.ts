import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';

const DAY = 86_400_000;
/** Each step takes its files from `earlier/<n>` when they looked different then, and from `app` otherwise. */
const HISTORY: { daysAgo: number; message: string; files: string[] }[] = [
  { daysAgo: 12, message: 'Start a small todo list',
    files: ['.gitattributes', '.gitignore', 'package.json', 'README.md', 'index.html', 'styles.css', 'serve.js', 'src/app.js', 'src/tasks.js', 'src/view.js', 'test/tasks.test.js', 'test/view.test.js'] },
  { daysAgo: 11, message: 'Keep the list between visits', files: ['src/app.js', 'src/storage.js', 'test/storage.test.js'] },
  { daysAgo: 8, message: 'Move finished tasks to the end', files: ['src/app.js', 'src/tasks.js', 'test/tasks.test.js'] },
  { daysAgo: 5, message: "Show today's date, and read dates written in words", files: ['index.html', 'src/app.js', 'src/dates.js', 'test/dates.test.js'] },
  { daysAgo: 1, message: 'Add a test for the last day of a month\n\nIt fails for now: the day after 31 March comes out as 32 March.', files: ['README.md', 'test/dates.test.js'] },
];

/**
 * Makes the sample project in a new or empty folder: a real git repository with a short history and one failing test.
 * `from` is the folder that holds `app` and `earlier`, for when this code runs from a bundle.
 */
export function createDemoProject(folder: string, from = import.meta.dirname, now = Date.now()): string {
  const dir = resolve(folder);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} already has files in it. Choose an empty folder for the sample project.`);
  mkdirSync(dir, { recursive: true });
  const git = (args: string[], env: Record<string, string> = {}): void => {
    execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'init.templateDir=', ...args], { cwd: dir, env: { ...withoutGit(process.env), ...env }, stdio: 'pipe', windowsHide: true });
  };
  git(['init', '-q', '-b', 'main']);
  HISTORY.forEach(({ daysAgo, message, files }, i) => {
    for (const file of files) {
      const old = join(from, 'earlier', String(i + 1), file);
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      // npm leaves .gitignore out of a package, so there it is called gitignore.
      cpSync([old, join(from, 'app', file)].find((f) => existsSync(f)) ?? join(from, 'app', file.replace(/^\./, '')), join(dir, file));
    }
    const date = new Date(now - daysAgo * DAY).toISOString();
    git(['add', '--', ...files]);
    git(['commit', '-q', '--no-verify', '-m', message], {
      GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.com', GIT_COMMITTER_DATE: date,
    });
  });
  return dir;
}

/** Started from inside a git hook, these would point git at somebody else's repository. */
function withoutGit(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)$/i.test(name)));
}
