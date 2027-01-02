import type { ProjectSuggestion, State } from '@crewline/protocol';
import { projects } from '../../state/select.ts';
import { isReady } from '../crew/engines.ts';

export const STEPS = ['engines', 'project', 'checks', 'ask'] as const;
export type Step = (typeof STEPS)[number];
/** What was found at the address, and what the person made of it. It lives as long as the page does. */
export interface Draft { source: string; found: ProjectSuggestion; name: string; setup: string; setupOn: boolean; checks: { name: string; command: string; why: string; on: boolean }[] }

export const draftOf = (source: string, found: ProjectSuggestion): Draft =>
  ({ source, found, name: found.name, setup: found.setup ?? '', setupOn: !!found.setup, checks: found.checks.map((c) => ({ ...c, on: true })) });
/** Writing a setup command is saying yes to it. Nobody has to find a box to tick as well. */
export const withSetup = (d: Draft, setup: string): Draft => ({ ...d, setup, setupOn: !!setup.trim() });
/** What was approved, ready to send. Only what is ticked and has a command. */
export function approved(d: Draft): { setup?: string; checks: { name: string; command: string }[] } {
  const used = new Set<string>(), checks: { name: string; command: string }[] = [];
  for (const c of d.checks) {
    const command = c.command.trim(), base = c.name.trim() || 'Check';
    if (!c.on || !command) continue;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    used.add(name.toLowerCase()); checks.push({ name, command });
  }
  return { ...(d.setupOn && d.setup.trim() ? { setup: d.setup.trim() } : {}), checks };
}

/** Where the first run stands, or where an address leads when what it needs isn't there yet. */
export function stepFor(asked: string | undefined, s: State, draft: Draft | null, demo: boolean): Step {
  const ready = Object.values(s.engine).some((e) => isReady(e) && (demo || e.engine !== 'demo')), any = projects(s).length > 0;
  const want = (STEPS as readonly string[]).includes(asked ?? '') ? (asked as Step) : ready ? (any ? 'ask' : 'project') : 'engines';
  if (want === 'checks' && !draft) return 'project';
  return want === 'ask' && !any ? 'project' : want;
}
/** An address to copy from, and not a folder. */
export const isAddress = (source: string): boolean => /^(https?|ssh|git):\/\//i.test(source.trim()) || /^[\w.-]+@[\w.-]+:/.test(source.trim());
