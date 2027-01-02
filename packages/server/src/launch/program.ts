import { accessSync, constants, lstatSync, readFileSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';

/** A program that couldn't be started, said in words a person can act on. */
export class LaunchError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = 'LaunchError'; this.code = code; }
}

/** What to really start, and what has to come before the caller's own arguments. */
export interface Program { file: string; args: string[] }
const WINDOWS = process.platform === 'win32';

/** Windows ignores case in these names. A plain object doesn't, so `Path` would be missed. */
export function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  if (env[name] !== undefined || !WINDOWS) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/**
 * Finds a program the way a shell would, without using one. The current folder is never searched: on Windows that would
 * run a git.exe that came with a repository. Anything other than a bare name has to be a full path, for the same reason.
 */
export function findProgram(name: string, env: Record<string, string | undefined>): Program {
  if (!name.trim()) throw new LaunchError('ENOENT', 'There is no program to start.');
  if (/[\\/]/.test(name)) {
    if (!isAbsolute(name)) throw new LaunchError('ENOENT', `Give the full path to ${name}.`);
    const found = asProgram(resolve(name), env);
    if (found) return found;
    throw new LaunchError('ENOENT', `There is no program at ${name}.`);
  }
  for (const part of (envValue(env, 'PATH') ?? '').split(delimiter)) {
    const dir = part.replace(/^"(.*)"$/, '$1');
    const found = dir && isAbsolute(dir) ? asProgram(join(dir, name), env) : null;
    if (found) return found;
  }
  throw new LaunchError('ENOENT', `${name} isn't installed, or Crewline can't find it.`);
}

function asProgram(path: string, env: Record<string, string | undefined>): Program | null {
  if (!WINDOWS) {
    if (!isFile(path)) return null;
    if (canRun(path)) return { file: path, args: [] };
    return isScript(path) ? { file: process.execPath, args: [path] } : null;
  }
  const kind = extname(path).toLowerCase();
  if (kind === '.exe' || kind === '.com') return isFile(path) ? { file: path, args: [] } : null;
  if (kind === '.cmd' || kind === '.bat') return isFile(path) ? readShim(path, env) : null;
  if (isScript(path)) return isFile(path) ? { file: nodeFor(dirname(path), env), args: [path] } : null;
  return asProgram(`${path}.exe`, env) ?? asProgram(`${path}.com`, env) ?? asProgram(`${path}.cmd`, env) ?? asProgram(`${path}.bat`, env);
}

/** Node refuses to start a .cmd file, and starting one through a shell would mean quoting data. npm writes them all the same way, so read it instead. */
function readShim(path: string, env: Record<string, string | undefined>): Program {
  const dir = dirname(path), name = basename(path, extname(path)).toLowerCase();
  const own = join(dir, 'node_modules', 'npm', 'bin', `${name}-cli.js`);
  if ((name === 'npm' || name === 'npx') && isFile(own)) return { file: nodeFor(dir, env), args: [own] };
  const line = readFileSync(path, 'utf8').split(/\r?\n/).findLast((l) => /%\*\s*$/.test(l) && /%~?dp0/i.test(l)) ?? '';
  const [, before = '', inside] = line.match(/^(.*)"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*\s*$/i) ?? [];
  const target = inside && resolve(dir, inside);
  if (!target || !isFile(target)) throw new LaunchError('EINVAL', `${path} is a batch file, which Crewline can't start safely. Give the path to the program it runs instead.`);
  if (/\.exe$/i.test(target)) return { file: target, args: [] };
  // Options for Node itself sit between the program and the script.
  const options = before.match(/(?:%_prog%"|node(?:\.exe)?"?)\s+((?:--?[\w-]+(?:=[^\s"]+)?\s+)*)$/i)?.[1]?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (!isScript(target) && !/^#!.*\bnode\b/.test(readFileSync(target, 'utf8').slice(0, 200))) throw new LaunchError('EINVAL', `${path} runs a script Crewline can't start directly. Give the path to the program itself instead.`);
  return { file: nodeFor(dir, env), args: [...options, target] };
}

function nodeFor(beside: string, env: Record<string, string | undefined>): string {
  return [beside, ...(envValue(env, 'PATH') ?? '').split(delimiter)].filter((d) => d && isAbsolute(d)).map((d) => join(d, 'node.exe')).find(isFile) ?? process.execPath;
}

const isScript = (path: string): boolean => /\.[cm]?js$/i.test(path);
function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch {
    // Programs from the Windows store are links that can be started but not looked through.
    try { return WINDOWS && /\.exe$/i.test(path) && !lstatSync(path).isDirectory(); } catch { return false; }
  }
}
function canRun(path: string): boolean { try { accessSync(path, constants.X_OK); return true; } catch { return false; } }
