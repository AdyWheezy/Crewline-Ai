import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { envValue } from './program.ts';

type Env = Record<string, string | undefined>;
const COMMON = ['PATH', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ'];
/** Windows programs, and Node itself, misbehave without these. None of them holds a secret. */
const WINDOWS = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
  'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'ProgramData', 'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME'];

export function pick(from: Env, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.flatMap((n) => { const v = envValue(from, n); return v ? [[n, v]] : []; }));
}

/** The few names every program needs, and nothing else. Built up from nothing, so a new secret in the server's environment can't slip through. */
export function baseEnv(home: string, from: Env = process.env, tmp = tmpdir()): Record<string, string> {
  const env = pick(from, COMMON);
  // Started through npm, Crewline finds its own packages first in PATH. A project has to use its own.
  env.PATH = (env.PATH ?? (process.platform === 'win32' ? '' : '/usr/local/bin:/usr/bin:/bin')).split(delimiter).filter((d) => d && !/[\\/](?:node_modules[\\/]\.bin|node-gyp-bin)[\\/]?$/.test(d)).join(delimiter);
  if (process.platform !== 'win32') return { ...env, LANG: env.LANG ?? 'C.UTF-8', HOME: home, TMPDIR: tmp, ...pick(from, ['USER', 'LOGNAME', 'SHELL']) };
  const own = home === homedir();
  return { ...env, ...pick(from, WINDOWS), HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp,
    APPDATA: (own && envValue(from, 'APPDATA')) || join(home, 'AppData', 'Roaming'), LOCALAPPDATA: (own && envValue(from, 'LOCALAPPDATA')) || join(home, 'AppData', 'Local') };
}
