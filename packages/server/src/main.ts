#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Doctor } from '@crewline/protocol';
import { hasScreen, openBrowser } from './cli/browser.ts';
import { AlreadyRunning, claimFolder, clearDemo, isRunning, takeInstance } from './cli/instance.ts';
import { lookOver, newLink, saveBackup } from './cli/offline.ts';
import { commandFor, programName } from './cli/program.ts';
import { answerKeeper, carryOnWith, putInPlace } from './cli/switch.ts';
import { ConfigError, FLAGS, freePort, loadConfig, prepareDataDir, readOptions, type LoadedConfig } from './config.ts';
import { isLoopback } from './http/gate.ts';
import { UpdateProblem, Updates, writeLast } from './updates.ts';

export const HELP = `Crewline directs a crew of coding agents on your own repositories.

  crewline                    Start it, and open it in your browser
  crewline demo               Try it with scripted agents and a sample project. No AI is used
      --reset                 Start the demo from the beginning
      --speed <n>             Make it go faster, for example 4
  crewline link [email]       Print a new sign-in link
  crewline doctor [--json]    Check that everything it needs is in place
  crewline backup <file>      Save a copy of the database
  crewline update [--check]   Change to the newest version on GitHub, or only look
  crewline version

  --port <n>                  Use this port (4747, or the next free one)
  --data <folder>             Keep everything here (~/.crewline)
  --host <address>            Listen on this address (127.0.0.1, only this computer)
  --origin <url>              The address people use, for example https://crewline.example.com
  --team                      Several people, each with their own sign-in
  --trust-proxy               Believe the proxy in front about who is calling
  --isolation <level>         How agents run: local, user or container
  --demo                      With link, doctor or backup: the demo, not your own work
  --no-open                   Don't open the browser
`;
const say = (text: string): void => { process.stdout.write(`${text}\n`); };
/** Each command, with how many more words it takes. */
const COMMANDS: Record<string, number> = { start: 0, demo: 0, link: 1, doctor: 0, backup: 1, update: 0, version: 0, help: 1 };
export const OPTIONS = { ...FLAGS, speed: { type: 'string' }, reset: { type: 'boolean' }, 'no-open': { type: 'boolean' }, json: { type: 'boolean' }, check: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } as const;

/** Takes the options that belong to one command out, and leaves the rest for the settings. */
export function readLine(line: readonly string[]): { command: string; words: string[]; argv: string[]; open: boolean; json: boolean; reset: boolean; check: boolean } {
  const { values, positionals: words, tokens } = readOptions(line, OPTIONS), argv: string[] = [];
  for (const t of tokens) if (t.kind === 'option') {
    const name = t.name === 'speed' ? 'demo-speed' : t.name;
    if (Object.hasOwn(FLAGS, name)) argv.push(...(t.value === undefined ? [`--${name}`] : t.value.startsWith('-') ? [`--${name}=${t.value}`] : [`--${name}`, t.value]));
  }
  const asked = values.help ? 'help' : values.version ? 'version' : null, first = asked ?? words.shift() ?? 'start';
  if (!Object.hasOwn(COMMANDS, first)) throw new ConfigError(`Crewline doesn't know "${first}". This shows what it can do: ${programName()} help`);
  if (!asked && words.length > COMMANDS[first]!) throw new ConfigError(`Crewline doesn't know what to do with "${words[COMMANDS[first]!]}" after "${first}".${COMMANDS[first] ? ' Put quotes around a name with spaces in it.' : ''}`);
  if (first === 'demo') argv.unshift('demo');
  return { command: first, words, argv, open: !values['no-open'], json: !!values.json, reset: !!values.reset, check: !!values.check };
}

export function printDoctor({ ok, items }: Doctor): string {
  const MARK = { ok: 'ok     ', warning: 'warning', problem: 'problem' }, width = Math.max(...items.map((i) => i.label.length));
  return [...items.flatMap((i) => [`${MARK[i.state]}  ${i.label.padEnd(width)}  ${i.detail}`, ...(i.fix ? [`${' '.repeat(9)}${' '.repeat(width)}  ${i.fix}`] : [])]), '', ok ? 'Crewline is ready to work.' : 'Something still needs your attention.'].join('\n');
}

async function start(config: LoadedConfig, { open, reset, line }: { open: boolean; reset: boolean; line: readonly string[] }): Promise<void> {
  const show = open && isLoopback(config.host) && hasScreen();
  prepareDataDir(config);
  if (reset) {
    if (!config.demo) throw new ConfigError(`Only the demo can be reset, with: ${config.program} demo --reset`);
    const instance = takeInstance(config.dataDir);
    try { claimFolder(config); clearDemo(config.dataDir); } finally { instance.release(); }
  }
  // Loaded only now, so that help, version and mistakes answer at once.
  const { createServer } = await import('./index.ts');
  let stopping = 0, switching = false, up = false;
  const keeper = answerKeeper(() => { if (up) stop(0); else process.exit(0); });
  const server = await createServer({ ...config, port: await freePort(config) }, {
    ...(config.portChosen ? {} : { otherPort: () => freePort(config) }),
    restart: (ready) => {
      if (stopping) return;
      switching = true;
      say('\nChanging to the new version. Agents carry on afterwards.');
      server.close().then(async () => { if (!keeper) return carryOnWith(config, line, ready); await keeper.handOver(ready); process.exit(0); })
        .catch((err: unknown) => { server.services.log('error', 'Changing to the new version went wrong', { error: err }); process.exit(1); });
    },
  });
  const away = !isLoopback(config.host);

  say(config.demo ? `Crewline demo ${config.version}. The agents are scripted: no AI is used, and nothing leaves this computer.` : `Crewline ${config.version}`);
  say(`Running at ${server.url}`);
  if (server.local !== server.url) say(`On this computer it listens at ${server.local}. That is where your proxy should lead.`);
  const link = server.signInLink();
  say(link.kind === 'setup' ? `\nNobody owns this Crewline yet. Open this to set it up:\n${link.url}\nThe setup code is ${link.secret}. It works once, today.` : `\nOpen this to sign in. It works once, for 15 minutes:\n${link.url}`);
  if (away && !config.origins.length) say(`\nOther computers can only open it once you name its address, for example --origin https://crewline.example.com`);
  if (away && config.origins.some((o) => o.startsWith('http://'))) say('\nThe address is plain http, so anyone on the same network can read what you send. Put https in front of it.');
  if (config.isolation === 'local' && away) say('\nAgents can reach everything this account can. Run Crewline in a container for work nobody watches.');
  say(`\nFor a new link, run this in another terminal:\n${commandFor(config, 'link')}\n\nPress Ctrl+C to stop.`);
  if (show) openBrowser(link.url);

  function stop(code: number): void {
    // A service manager may tell this one, and the one that started it passes the same on.
    if (stopping && Date.now() - stopping < 300) return;
    if (stopping || switching) { say('Stopped at once. Work that was going on is picked up next time.'); process.exit(1); }
    stopping = Date.now();
    say('\nStopping. Agents finish what they are doing and their work is saved.');
    server.close().then(() => process.exit(code), (err: unknown) => { server.services.log('error', 'Stopping went wrong', { error: err }); process.exit(1); });
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) if (signal !== 'SIGBREAK' || process.platform === 'win32') process.on(signal, () => stop(0));
  up = true;
  keeper?.ready();
  process.on('unhandledRejection', (err) => server.services.log('error', 'Something failed and nobody was waiting for it', { error: err }));
  process.on('uncaughtException', (err) => { server.services.log('error', 'Something failed badly, so Crewline is stopping', { error: err }); stop(1); });
}

/** From a terminal, while Crewline is stopped. */
async function update(config: LoadedConfig, only: boolean): Promise<number> {
  const updates = new Updates({ config, log: (level, text) => { if (level === 'info') say(text); } }), s = await updates.check();
  say(`Crewline ${s.version}${s.commit ? ` (${s.commit.slice(0, 7)})` : ''}${s.from ? `, from ${s.from}` : ''}`);
  if (s.behind === 0) { say('This is the newest version.'); return 0; }
  for (const c of s.changes) say(`  ${c.commit.slice(0, 7)}  ${c.title}`);
  if (s.problem) throw new ConfigError(s.detail ? `${s.problem}\n${s.detail}` : s.problem);
  if (s.kind !== 'source') { say(s.newest ? `There is a newer version. On the computer that runs the container, in Crewline's folder: ${s.command}` : 'Install the newest version the way you installed this one.'); return 0; }
  say(`There ${s.behind === 1 ? 'is 1 newer change' : `are ${s.behind} newer changes`}.`);
  if (only) return 0;
  if (isRunning(config.dataDir)) throw new ConfigError('Crewline is running. Update it there, under Settings, About, or stop it first and then run this again.');
  prepareDataDir(config);
  const ready = await updates.prepare(s.newest!.commit), place = await putInPlace(config, ready);
  place.done();
  writeLast(config.dataDir, { from: ready.before, to: ready.after, at: new Date().toISOString(), ok: true });
  say(`\nDone. Start Crewline to use it.${place.backup ? `\nYour data from before is in ${place.backup}` : ''}`);
  return 0;
}

export async function main(line: readonly string[]): Promise<number | null> {
  const { command, words, argv, open, json, reset, check } = readLine(line);
  const program = programName();
  if (command === 'help') { say(program === 'crewline' ? HELP : `${HELP}\nHere, write "${program}" in place of "crewline", for example: ${program} doctor`); return 0; }
  const config = { ...loadConfig({ argv }), program };
  switch (command) {
    case 'version': say(config.version); return 0;
    case 'doctor': {
      const doctor = await lookOver(config);
      say(json ? JSON.stringify({ version: config.version, platform: process.platform, ...doctor }, null, 2) : printDoctor(doctor));
      return doctor.ok ? 0 : 1;
    }
    case 'link': { const { url, name } = newLink(config, words[0]); say(`A sign-in link for ${name}. It works once:\n${url}`); return 0; }
    case 'backup':
      if (!words[0]) throw new ConfigError(`Say where to save it, for example: ${commandFor(config, 'backup crewline-backup.db')}`);
      say(`Saved ${await saveBackup(config, words[0])}\nCopy two more things from ${config.dataDir}: secret.key, which opens the saved keys, and the files folder, with what people attached.`);
      return 0;
    case 'update': return update(config, check);
    default:
      try { await start(config, { open, reset, line }); return null; } catch (err) {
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
    const plain = err instanceof ConfigError || err instanceof AlreadyRunning || err instanceof UpdateProblem || (err as Error)?.name === 'LaunchError';
    process.stderr.write(`${plain ? [(err as Error).message, (err as UpdateProblem).detail].filter(Boolean).join('\n') : (err as Error)?.stack ?? String(err)}\n`);
  }
  // Leaves once everything written has really gone out.
  if (code !== null) process.stdout.write('', () => process.exit(code));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) void run();
