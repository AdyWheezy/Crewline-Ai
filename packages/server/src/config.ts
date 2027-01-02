import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { isolationProblem } from './launch/isolation.ts';
import type { Config } from './ports.ts';

/** A setting somebody can put right. The message is written for them, so show it without a stack. */
export class ConfigError extends Error { constructor(message: string) { super(message); this.name = 'ConfigError'; } }

export interface LoadedConfig extends Config {
  /** Somebody chose this port, or named the address people use and a proxy behind it expects Crewline here. So it never moves to another one. */
  portChosen: boolean;
}
export interface ConfigSource {
  /** What came after the program's name, for example ['demo', '--port', '5000']. */
  argv?: readonly string[];
  env?: Record<string, string | undefined>;
  /** Wins over everything else. */
  overrides?: Partial<Config>;
}

export const DEFAULT_PORT = 4747;
export const FLAGS = {
  port: { type: 'string' }, host: { type: 'string' }, data: { type: 'string' }, origin: { type: 'string', multiple: true },
  isolation: { type: 'string' }, team: { type: 'boolean' }, demo: { type: 'boolean' }, 'trust-proxy': { type: 'boolean' }, 'demo-speed': { type: 'string' },
} as const;

/** What each option of type string needs, for when it is left out. */
const EXAMPLE: Record<string, string> = { port: '5000', host: '0.0.0.0', data: 'my-folder', origin: 'https://crewline.example.com', isolation: 'local', 'demo-speed': '4', speed: '4' };
export type Options = NonNullable<ParseArgsConfig['options']>;

/** Flags win over CREWLINE_* names, which win over the defaults. Reads nothing else and writes nothing. */
export function loadConfig({ argv = [], env = process.env, overrides = {} }: ConfigSource = {}): LoadedConfig {
  const { values: flags, positionals: words } = readOptions(argv, FLAGS);
  const from = (name: string): string | undefined => env[`CREWLINE_${name}`]?.trim() || undefined;
  const demo = overrides.demo ?? (flags.demo || words[0] === 'demo' || yes('CREWLINE_DEMO', from('DEMO')));
  const port = flags.port ?? from('PORT');
  const isolation = overrides.isolation ?? oneOf('The isolation setting', flags.isolation ?? from('ISOLATION') ?? 'local', ['local', 'user', 'container']);
  const problem = isolationProblem(isolation);
  if (problem) throw new ConfigError(problem);
  const here = dirname(fileURLToPath(import.meta.url)), origins = (flags.origin ?? from('ORIGINS')?.split(',') ?? []).map((o) => o.trim()).filter(Boolean).map(origin);
  return {
    edition: flags.team ? 'team' : oneOf('CREWLINE_EDITION', from('EDITION') ?? 'solo', ['solo', 'team']),
    version: readVersion(here), demo,
    dataDir: dataDir(flags.data, from('DATA_DIR'), demo),
    host: flags.host ?? from('HOST') ?? '127.0.0.1',
    port: port === undefined ? DEFAULT_PORT : number('The port', port, 0, 65_535, true),
    portChosen: port !== undefined || overrides.port !== undefined || origins.length > 0,
    origins,
    trustProxy: flags['trust-proxy'] ?? yes('CREWLINE_TRUST_PROXY', from('TRUST_PROXY')),
    webDir: findWeb(here, from('WEB_DIR')),
    demoSpeed: number('The demo speed', flags['demo-speed'] ?? from('DEMO_SPEED') ?? '1', 0.01, 1000),
    ...overrides, isolation,
  };
}

/** Makes the data folder, closed to other people on this computer. In 'user' mode agents may pass through it to their own folder, but not list it. The same goes for the folder inside it that holds everybody's work. */
export function prepareDataDir(config: Pick<Config, 'dataDir' | 'isolation'>, dir = config.dataDir): void {
  try {
    const mode = config.isolation === 'user' ? 0o711 : 0o700;
    mkdirSync(dir, { recursive: true, mode });
    if (process.platform !== 'win32') chmodSync(dir, mode);
  } catch (err) {
    throw new ConfigError(`Crewline can't write to its data folder, ${dir} (${(err as NodeJS.ErrnoException).code ?? 'unknown problem'}). Choose another with --data.`);
  }
}

/** The configured port, or the next free one when nobody chose it. */
export async function freePort(config: Pick<LoadedConfig, 'host' | 'port'> & { portChosen?: boolean; origins?: string[] }): Promise<number> {
  if (config.port === 0) return 0;
  const last = config.portChosen ? config.port : Math.min(65_535, config.port + 30);
  for (let port = config.port; port <= last; port++) if (await isFree(config.host, port)) return port;
  if (config.origins?.length) throw new ConfigError(`Port ${config.port} is already in use, and ${config.origins[0]} leads to it. Stop what uses it, or choose another with --port and change your proxy to match.`);
  throw new ConfigError(config.portChosen ? `Port ${config.port} is already in use. Choose another with --port, or leave it out and Crewline will find one.`
    : `Ports ${config.port} to ${last} are all in use. Choose another with --port.`);
}

async function isFree(host: string, port: number): Promise<boolean> {
  const bound = await new Promise<boolean>((done, fail) => {
    const server = createServer();
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') done(false);
      else fail(new ConfigError(`Crewline can't listen on ${host}. Check the --host setting.`));
    });
    server.listen({ host, port, exclusive: true }, () => server.close(() => done(true)));
  });
  // Windows and macOS let a program listen on 127.0.0.1 while another has the same port on every address, so ask whether anyone answers.
  return bound && !(process.platform !== 'linux' && await answers(port));
}
function answers(port: number): Promise<boolean> {
  return new Promise((done) => {
    // With a high port the system may pick the same one for our end, and then we only reach ourselves.
    const socket = connect({ host: '127.0.0.1', port });
    const end = (yes: boolean): void => { socket.destroy(); done(yes); };
    socket.setTimeout(150, () => end(false)).once('connect', () => end(socket.localPort !== port)).once('error', () => end(false));
  });
}

/** Reads a command line, and says plainly what is wrong with it. */
export function readOptions<O extends Options>(argv: readonly string[], options: O) {
  try { return parseArgs({ args: [...argv], options, allowPositionals: true, strict: true, tokens: true }); } catch (err) {
    const { code, message } = err as Error & { code?: string }, given = message.match(/'(?:-\w, )?(--?[^' =]*)/)?.[1] ?? 'you gave', name = given.replace(/^-+/, '');
    if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw new ConfigError(`Crewline doesn't know the option ${given}. It knows ${Object.keys(options).map((f) => `--${f}`).join(', ')}.`);
    if (Object.hasOwn(options, name)) throw new ConfigError(options[name]!.type === 'string' ? `${given} needs a value, for example ${given} ${EXAMPLE[name]}.` : `${given} doesn't take a value.`);
    throw new ConfigError(message.split('\n')[0]!);
  }
}

/** The demo never shares a folder with real work, wherever real work is kept. */
function dataDir(flag: string | undefined, env: string | undefined, demo: boolean): string {
  if (flag) return full(flag);
  if (env) return demo ? join(full(env), 'demo') : full(env);
  return usualFolder(demo);
}
export const usualFolder = (demo: boolean): string => join(homedir(), demo ? '.crewline-demo' : '.crewline');
const full = (path: string): string => {
  const at = path === '~' || /^~[\\/]/.test(path) ? join(homedir(), path.slice(1)) : path;
  return isAbsolute(at) ? resolve(at) : resolve(process.cwd(), at);
};

function findWeb(here: string, chosen: string | undefined): string | null {
  const places = chosen ? [full(chosen)] : [join(here, 'web'), join(here, '..', 'web'), join(here, '..', '..', 'web', 'dist')];
  return places.find((dir) => existsSync(join(dir, 'index.html'))) ?? null;
}
function readVersion(here: string): string {
  try { return (JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'; } catch { return '0.0.0'; }
}

function origin(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !/^https?:$/.test(url.protocol)) throw new ConfigError(`"${text}" isn't a web address. Use the full address, for example https://crewline.example.com.`);
  return url.origin;
}
function yes(name: string, text: string | undefined): boolean {
  if (text === undefined || /^(0|false|no|off)$/i.test(text)) return false;
  if (/^(1|true|yes|on)$/i.test(text)) return true;
  throw new ConfigError(`${name} should be true or false, not "${text}".`);
}
function oneOf<T extends string>(name: string, text: string, allowed: readonly T[]): T {
  const found = allowed.find((a) => a === text);
  if (!found) throw new ConfigError(`${name} should be ${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1)}, not "${text}".`);
  return found;
}
function number(name: string, text: string, min: number, max: number, whole = false): number {
  const n = Number(text);
  if (!text.trim() || !Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) throw new ConfigError(`${name} should be a ${whole ? 'whole ' : ''}number from ${min} to ${max}, not "${text}".`);
  return n;
}
