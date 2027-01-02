import { existsSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { usualFolder } from '../config.ts';
import type { Config } from '../ports.ts';

const INSTALLED = 'crewline';

/** What somebody types to run this Crewline, without the command: it depends on how they started it. */
export function programName(file = process.argv[1] ?? '', env: Record<string, string | undefined> = process.env, cwd = process.cwd()): string {
  const package_ = /^(.*)[\\/]node_modules[\\/](?:\.bin|crewline-ai)[\\/]/.exec(file)?.[1];
  // An installation for one project, or one that npx keeps, isn't on the path. One for the whole computer is.
  if (package_ !== undefined) return existsSync(join(package_, 'package.json')) ? 'npx crewline-ai' : INSTALLED;
  if (!file || basename(file) === INSTALLED) return INSTALLED;
  if (env.npm_lifecycle_event && /[\\/]packages[\\/](?:server[\\/]src[\\/]main\.ts|crewline[\\/]bin[\\/]crewline\.cjs)$/.test(file) && existsSync(join(cwd, 'packages', 'server', 'src', 'main.ts'))) return 'npm start --';
  return `node ${quoted(relative(cwd, file).replaceAll('\\', '/'))}`;
}

/** A whole command that can be copied. It names the data folder when that isn't the usual one, because the next terminal doesn't know about it. */
export function commandFor(config: Pick<Config, 'program' | 'dataDir' | 'demo'>, command: string, folder = true): string {
  const elsewhere = folder && config.dataDir !== usualFolder(config.demo);
  return [config.program ?? INSTALLED, command, config.demo && !command.startsWith('demo') ? '--demo' : '', elsewhere ? `--data ${quoted(config.dataDir)}` : ''].filter(Boolean).join(' ');
}

/** Windows shells only know double quotes, and in others those still let some signs through. */
export function quoted(text: string, platform: string = process.platform): string {
  if ((platform === 'win32' ? /^[\w./:+=\\~-]+$/ : /^[\w./:+=-]+$/).test(text)) return text;
  return platform === 'win32' ? `"${text}"` : `'${text.replaceAll("'", `'\\''`)}'`;
}
