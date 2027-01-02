import type { Capabilities, Engine } from '@crewline/protocol';
import { until } from '../../lib/time.ts';
import type { Mark } from '../../ui/StateMark.tsx';

/** The same rule as the server's: agents on this engine can start. */
export const isReady = (e: Engine): boolean => e.enabled && !!e.probe?.installed && e.probe.auth !== 'signed-out';
/** Found, but something it answered means it can't work yet. */
const BROKEN = ['probe-failed', 'not-working', 'model-server', 'model-server-key', 'no-models'];
export const isBroken = (e: Engine): boolean => !!e.probe?.problems.some((p) => BROKEN.includes(p.code));
export const isCustom = (e: Pick<Engine, 'engine' | 'config'>): boolean => e.engine.startsWith('acp:') && !!e.config.command;

export interface EngineWords { mark: Mark; word: string }
export function engineWords(e: Engine): EngineWords {
  if (!e.enabled && e.probe?.installed) return { mark: 'stopped', word: 'Turned off' };
  if (!e.probe) return { mark: 'waiting', word: 'Not looked at yet' };
  if (isBroken(e)) return { mark: 'fail', word: "Doesn't answer yet" };
  if (!e.probe.installed) return { mark: 'stopped', word: 'Not found' };
  if (e.probe.auth === 'signed-out') return { mark: 'fail', word: 'Signed out' };
  return { mark: 'pass', word: 'Ready' };
}
/** How it is signed in. Never whose account it is: Crewline doesn't look. */
export function signInWords(e: Engine): string | null {
  if (!e.probe?.installed) return null;
  if (e.config.baseUrl && e.probe.auth === 'local') return `Uses the models at ${address(e.config.baseUrl)}`;
  return { 'api-key': 'Uses an API key', subscription: 'Uses your own plan', local: 'Needs no sign-in', 'signed-out': null, unknown: "Doesn't say whether it's signed in" }[e.probe.auth];
}
export function address(url: string): string { try { return new URL(url).host; } catch { return url; } }

/** What this engine can't do, so nobody finds out halfway through a job. */
export function cannot(c: Capabilities): string[] {
  const out: string[] = [], add = (when: boolean, text: string): void => { if (when) out.push(text); };
  add(!c.steer, "Can't read a note while it's working. Your note waits for its next turn.");
  add(c.approvals === 'preset-only', "Can't stop to ask for permission. What isn't allowed from the start is refused.");
  add(c.resume === 'no', "Can't pick up an earlier conversation. After a break it starts again from Crewline's notes.");
  add(c.resume === 'replays-history', 'Reads its whole conversation again after a break, which uses more tokens.');
  add(!c.mcp.http && !c.mcp.stdio, "Can't use Crewline's own tools, so it can't ask you a question.");
  add(c.readOnly === 'requested', 'Is told not to change files when it reviews, but nothing in the engine stops it.');
  add(c.ignoresRepoConfig === 'no', 'Also loads settings and tools that a repository brings with it.');
  add(c.ignoresRepoConfig === 'partly', 'May still load some settings that a repository brings with it.');
  add(c.models === 'fixed', "Has one model, and you can't choose another here.");
  add(c.usage === 'none', "Doesn't say how much it used.");
  add(c.usage === 'context-only', 'Only says how full its memory is, not how much it used.');
  add(c.cost === 'none', "Doesn't say what it cost.");
  add(c.cost === 'estimated', 'Its costs are an estimate, not a bill.');
  return out;
}

type Limit = Engine['limits'][number];
export function limitWords(l: Limit, now: number): string {
  const used = l.status === 'reached' ? 'Used up' : l.usedFraction === undefined ? (l.status === 'warning' ? 'Nearly used up' : 'Fine so far') : `${Math.round(l.usedFraction * 100)}% used`;
  const again = l.resetsAt && Date.parse(l.resetsAt) > now ? `, ${l.status === 'reached' ? 'starts again' : 'resets'} ${until(l.resetsAt, now)}` : '';
  return used + again;
}
/** The limit that stops this engine now, if any. One whose time has passed no longer counts. */
export const stoppedBy = (e: Engine, now: number): Limit | undefined => e.limits.find((l) => l.status === 'reached' && (!l.resetsAt || Date.parse(l.resetsAt) > now));

/** Some makers only have a page about it, not one command. */
export function howTo(install: string): { command: string } | { page: string } | null {
  const page = /^see (https?:\/\/\S+)$/i.exec(install.trim())?.[1];
  return page ? { page } : install.trim() ? { command: install.trim() } : null;
}
export function modelName(e: Engine | undefined, id: string | null): string { return id ? (e?.probe?.models.find((m) => m.id === id)?.label ?? id) : 'Usual model'; }

/** What was found first, then what could be. Ready before not, in the order Crewline knows them best. */
export function sortEngines(all: readonly Engine[], demo: boolean): { found: Engine[]; missing: Engine[] } {
  const rank = (e: Engine): number => { const at = ['claude', 'codex', 'opencode'].indexOf(e.engine); return at < 0 ? 3 : at; };
  const list = all.filter((e) => (e.engine === 'demo') === demo).sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  // One somebody added by hand stays in view, also when its program is gone.
  const here = (e: Engine): boolean => !!e.probe?.installed || isCustom(e) || !!e.config.baseUrl;
  return { found: list.filter(here), missing: list.filter((e) => !here(e)) };
}

/**
 * Splits a typed command into a program and its arguments. Quotes hold spaces together, and a backslash is only a
 * backslash, because Windows paths are full of them. Nothing here is ever given to a shell.
 */
export function splitCommand(text: string): string[] {
  const out: string[] = [];
  let word = '', quote = '', open = false;
  for (const ch of text.trim()) {
    if (quote) { if (ch === quote) quote = ''; else word += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; open = true; }
    else if (/\s/.test(ch)) { if (word || open) out.push(word); word = ''; open = false; }
    else word += ch;
  }
  if (word || open) out.push(word);
  return out;
}
export const joinCommand = (parts: readonly string[]): string => parts.map((p) => (/[\s'"]/.test(p) || !p ? (p.includes('"') ? `'${p}'` : `"${p}"`) : p)).join(' ');
/** acp:my-agent from "My agent", or acp:my-agent-2 when that is taken. */
export function engineIdFor(name: string, taken: ReadonlySet<string>): `acp:${string}` {
  const base = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'agent';
  for (let n = 1; ; n++) { const id = `acp:${n === 1 ? base : `${base}-${n}`}` as const; if (!taken.has(id)) return id; }
}
