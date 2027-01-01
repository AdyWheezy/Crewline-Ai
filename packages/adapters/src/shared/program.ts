import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

/** What to start: a real program, and any arguments that must come before the engine's own. */
export interface Program { file: string; args: string[] }

const WINDOWS = process.platform === 'win32';

/** Environment names ignore case on Windows, but a plain object does not. */
export function envValue(env: Record<string, string>, name: string): string | undefined {
  if (env[name] !== undefined || !WINDOWS) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/**
 * Finds a program the way a shell would, but without one. On Windows, npm installs a .cmd file that Node refuses to
 * start directly, so this reads it and returns what it would have run.
 */
export function findProgram(name: string, env: Record<string, string>, extraDirs: string[] = []): Program | null {
  if (isAbsolute(name) || /[\\/]/.test(name)) return asProgram(resolve(name), env);
  const dirs = [...(envValue(env, 'PATH') ?? '').split(delimiter), ...extraDirs].map((d) => d.replace(/^"(.*)"$/, '$1')).filter((d) => d && isAbsolute(d));
  for (const dir of dirs) {
    const found = asProgram(join(dir, name), env);
    if (found) return found;
  }
  return null;
}

/** Where winget puts a program. It adds that to PATH, but a Crewline that is already running keeps the PATH it started with. */
export function wingetDirs(id: string, env: Record<string, string>): string[] {
  const local = envValue(env, 'LOCALAPPDATA');
  if (!WINDOWS || !local) return [];
  const at = join(local, 'Microsoft', 'WinGet'), all = join(at, 'Packages');
  let own: string[] = [];
  try { own = readdirSync(all).filter((d) => d.startsWith(`${id}_`)).map((d) => join(all, d)); } catch { /* Nothing was installed this way. */ }
  return [join(at, 'Links'), ...own];
}

function asProgram(path: string, env: Record<string, string>): Program | null {
  if (!WINDOWS) return isFile(path) && canRun(path) ? { file: path, args: [] } : null;
  if (/\.(exe|com)$/i.test(path)) return isFile(path) ? { file: path, args: [] } : null;
  if (/\.(cmd|bat)$/i.test(path)) return isFile(path) ? readShim(path, env) : null;
  if (/\.[cm]?js$/i.test(path)) return isFile(path) ? { file: node(dirname(path), env), args: [path] } : null;
  return asProgram(`${path}.exe`, env) ?? asProgram(`${path}.cmd`, env);
}

/** Null for a batch file that is not an npm one: running it would need a shell. npm's own (npm, npx) name a helper first. */
function readShim(path: string, env: Record<string, string>): Program | null {
  const targets = [...readFileSync(path, 'utf8').matchAll(/"(?:\w+=)?%(?:~dp0|dp0%)\\?([^"%]+\.(?:[cm]?js|exe))"/gi)].map((m) => resolve(dirname(path), m[1]!));
  const target = targets.find((t) => !/[\\/](node\.exe|npm-prefix\.js)$/i.test(t) && isFile(t));
  if (!target) return null;
  return /\.exe$/i.test(target) ? { file: target, args: [] } : { file: node(dirname(path), env), args: [target] };
}

function node(beside: string, env: Record<string, string>): string {
  const dirs = [beside, ...(envValue(env, 'PATH') ?? '').split(delimiter)].filter((d) => d && isAbsolute(d));
  return dirs.map((d) => join(d, 'node.exe')).find(isFile) ?? process.execPath;
}

function isFile(path: string): boolean { try { return statSync(path).isFile(); } catch { return false; } }
function canRun(path: string): boolean { try { accessSync(path, constants.X_OK); return true; } catch { return false; } }

export function parseVersion(text: string): string | undefined { return text.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/)?.[0]; }

/** Whether `version` is at least `from` and below `before`. */
export function versionIn(version: string, from: string, before: string): boolean {
  return compare(version, from) >= 0 && compare(version, before) < 0;
}
function compare(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('-')[0]!.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
