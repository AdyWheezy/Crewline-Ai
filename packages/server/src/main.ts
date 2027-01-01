#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Doctor } from '@crewline/protocol';
import { hasScreen, openBrowser } from './cli/browser.ts';
import { AlreadyRunning, claimFolder, clearDemo, takeInstance } from './cli/instance.ts';
import { lookOver, newLink, saveBackup } from './cli/offline.ts';
import { ConfigError, freePort, loadConfig, prepareDataDir, type LoadedConfig } from './config.ts';
import { isLoopback } from './http/gate.ts';

const HELP = `Crewline directs a crew of coding agents on your own repositories.

  crewline                    Start it, and open it in your browser
  crewline demo               Try it with scripted agents and a sample project. No AI is used
      --reset                 Start the demo from the beginning
      --speed <n>             Make it go faster, for example 4
  crewline link [email]       Print a new sign-in link
  crewline doctor [--json]    Check that everything it needs is in place
  crewline backup <file>      Save a copy of the database
  crewline version

  --port <n>                  Use this port (4747, or the next free one)
  --data <folder>             Keep everything here (~/.crewline)
  --host <address>            Listen on this address (127.0.0.1, only this computer)
  --origin <url>              The address people use, for example https://crewline.example.com
  --team                      Several people, each with their own sign-in
  --trust-proxy               Believe the proxy in front about who is calling
  --isolation <level>         How agents run: local, user or container
  --no-open                   Don't open the browser
`;
const say = (text: string): void => { process.stdout.write(`${text}\n`); };
const COMMANDS = ['start', 'demo', 'link', 'doctor', 'backup', 'version', 'help'];

/** Takes the flags that belong to one command out, and leaves the rest for the settings. */
export function readLine(line: readonly string[]): { command: string; words: string[]; argv: string[]; open: boolean; json: boolean; reset: boolean } {
  const argv: string[] = [], words: string[] = [], has = new Set<string>();
  const takesValue = new Set(['--port', '--host', '--data', '--origin', '--isolation', '--demo-speed', '--speed']);
  for (let i = 0; i < line.length; i++) {
    const word = line[i]!;
    if (['--no-open', '--json', '--reset', '--help', '-h', '--version', '-v'].includes(word)) has.add(word);
    else if (!word.startsWith('-')) words.push(word);
    else {
      argv.push(word.replace(/^--speed(?==|$)/, '--demo-speed'));
      if (takesValue.has(word) && i + 1 < line.length) argv.push(line[++i]!);
    }
  }
  let command = words.shift() ?? 'start';
  if (has.has('--help') || has.has('-h')) command = 'help';
  else if (has.has('--version') || has.has('-v')) command = 'version';
  if (!COMMANDS.includes(command)) throw new ConfigError(`Crewline doesn't know "${command}". Run "crewline help" to see what it can do.`);
  if (command === 'demo') argv.unshift('demo');
  return { command, words, argv, open: !has.has('--no-open'), json: has.has('--json'), reset: has.has('--reset') };
}

export function printDoctor({ ok, items }: Doctor): string {
  const MARK = { ok: 'ok     ', warning: 'warning', problem: 'problem' }, width = Math.max(...items.map((i) => i.label.length));
  return [...items.flatMap((i) => [`${MARK[i.state]}  ${i.label.padEnd(width)}  ${i.detail}`, ...(i.fix ? [`${' '.repeat(9)}${' '.repeat(width)}  ${i.fix}`] : [])]), '', ok ? 'Crewline is ready to work.' : 'Something still needs your attention.'].join('\n');
}

async function start(config: LoadedConfig, { open, reset }: { open: boolean; reset: boolean }): Promise<void> {
  const show = open && isLoopback(config.host) && hasScreen();
  prepareDataDir(config);
  if (reset) {
    if (!config.demo) throw new ConfigError('Only the demo can be reset. Run "crewline demo --reset".');
    const instance = takeInstance(config.dataDir);
    try { claimFolder(config); clearDemo(config.dataDir); } finally { instance.release(); }
  }
  // Loaded only now, so that help, version and mistakes answer at once.
  const { createServer } = await import('./index.ts');
  const server = await createServer({ ...config, port: await freePort(config) }, config.portChosen ? {} : { otherPort: () => freePort(config) });
  const away = !isLoopback(config.host);

  say(config.demo ? `Crewline demo ${config.version}. The agents are scripted: no AI is used, and nothing leaves this computer.` : `Crewline ${config.version}`);
  say(`Running at ${server.url}`);
  const link = server.signInLink();
  say(link.kind === 'setup' ? `\nNobody owns this Crewline yet. Open this to set it up:\n${link.url}\nThe setup code is ${link.secret}. It works once, today.` : `\nOpen this to sign in. It works once, for 15 minutes:\n${link.url}`);
  if (away && !config.origins.length) say(`\nOther computers can only open it once you name its address, for example --origin https://crewline.example.com`);
  if (away && config.origins.some((o) => o.startsWith('http://'))) say('\nThe address is plain http, so anyone on the same network can read what you send. Put https in front of it.');
  if (config.isolation === 'local' && away) say('\nAgents can reach everything this account can. Run Crewline in a container for work nobody watches.');
  say(`\nRun "crewline link${config.demo ? ' --demo' : ''}" for a new link. Press Ctrl+C to stop.`);
  if (show) openBrowser(link.url);

  let stopping = false;
  const stop = (code: number): void => {
    if (stopping) { say('Stopped at once. Work that was going on is picked up next time.'); process.exit(1); }
    stopping = true;
    say('\nStopping. Agents finish what they are doing and their work is saved.');
    server.close().then(() => process.exit(code), (err: unknown) => { server.services.log('error', 'Stopping went wrong', { error: err }); process.exit(1); });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) if (signal !== 'SIGBREAK' || process.platform === 'win32') process.on(signal, () => stop(0));
  process.on('unhandledRejection', (err) => server.services.log('error', 'Something failed and nobody was waiting for it', { error: err }));
  process.on('uncaughtException', (err) => { server.services.log('error', 'Something failed badly, so Crewline is stopping', { error: err }); stop(1); });
}

export async function main(line: readonly string[]): Promise<number | null> {
  const { command, words, argv, open, json, reset } = readLine(line);
  if (command === 'help') { say(HELP); return 0; }
  const config = loadConfig({ argv });
  switch (command) {
    case 'version': say(config.version); return 0;
    case 'doctor': {
      const doctor = await lookOver(config);
      say(json ? JSON.stringify({ version: config.version, platform: process.platform, ...doctor }, null, 2) : printDoctor(doctor));
      return doctor.ok ? 0 : 1;
    }
    case 'link': { const { url, name } = newLink(config, words[0]); say(`A sign-in link for ${name}. It works once:\n${url}`); return 0; }
    case 'backup':
      if (!words[0]) throw new ConfigError('Say where to save it, for example: crewline backup crewline-backup.db');
      say(`Saved ${await saveBackup(config, words[0])}\nSaved keys can only be opened together with ${config.dataDir}, and attached files are in its files folder.`);
      return 0;
    default:
      try { await start(config, { open, reset }); return null; } catch (err) {
        if (!(err instanceof AlreadyRunning) || !err.running || reset) throw err;
        const { url } = newLink(config);
        say(`${err.message}. Here is a sign-in link:\n${url}`);
        if (open && hasScreen()) openBrowser(url);
        return 0;
      }
  }
}

/** The whole program. The published launcher calls this too. */
export async function run(line: readonly string[] = process.argv.slice(2)): Promise<void> {
  let code: number | null = 1;
  try { code = await main(line); } catch (err) {
    // Things a person can put right are said plainly. Anything else is ours, and needs its details.
    const plain = err instanceof ConfigError || err instanceof AlreadyRunning || (err as Error)?.name === 'LaunchError';
    process.stderr.write(`${plain ? (err as Error).message : (err as Error)?.stack ?? String(err)}\n`);
  }
  // Leaves once everything written has really gone out.
  if (code !== null) process.stdout.write('', () => process.exit(code));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) void run();
