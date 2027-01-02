import type { Step } from '@crewline/protocol';
import { count } from '../../../lib/time.ts';
import { list } from '../../../lib/format.ts';

export const LEVELS = ['summary', 'steps', 'everything'] as const;
export type Level = (typeof LEVELS)[number];
/** One row of the log. `roll` stands for several steps in a row. */
export type Line = { key: string; at: string; step: Step; roll?: undefined; open: boolean } | { key: string; at: string; step?: undefined; roll: Step[]; open: boolean };

/** What to show at each level. `flipped` holds the rows a person opened or closed by hand. */
export function linesOf(steps: readonly Step[], level: Level, flipped: ReadonlySet<string>): Line[] {
  const out: Line[] = [];
  const one = (step: Step, open: boolean): void => { const key = `s${step.n}`; out.push({ key, at: step.at, step, open: flipped.has(key) ? !open : open }); };
  if (level !== 'summary') { for (const s of steps) one(s, level === 'everything'); return out; }
  steps = steps.filter((s) => !routine(s));
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    if (!small(s)) { one(s, false); continue; }
    const run = [s];
    while (steps[i + 1] && small(steps[i + 1]!)) run.push(steps[++i]!);
    const key = `r${s.n}`;
    out.push({ key, at: s.at, roll: run, open: flipped.has(key) });
    if (flipped.has(key)) for (const r of run) one(r, false);
  }
  return out;
}
/** An agent talking to Crewline itself. What came of it, a question or handed in work, is on the page already. Only a failure is news. */
const OURS = new Set(['get_brief', 'set_checklist', 'ask', 'submit', 'submit_plan', 'submit_review', 'report_blocked']);
export const routine = (s: Step): boolean => s.kind === 'tool' && s.status !== 'failed' && s.status !== 'denied' && (s.title.startsWith('crewline: ') || OURS.has(s.name ?? ''));
const small = (s: Step): boolean => s.kind === 'tool' || s.kind === 'reasoning' || s.kind === 'plan';

/** "Read 3 files, searched twice and ran 2 commands. One failed." */
export function rollText(steps: readonly Step[]): string {
  const n = (kind: Step['tool']): number => steps.filter((s) => s.kind === 'tool' && s.tool === kind).length;
  const read = n('read'), edit = n('edit'), ran = n('execute'), search = n('search'), web = n('fetch'), rest = steps.filter((s) => s.kind === 'tool').length - read - edit - ran - search - web;
  const files = (kind: Step['tool']): number => new Set(steps.filter((s) => s.tool === kind).map((s) => s.title)).size;
  const did = [
    read && `read ${count(files('read'), 'file')}`, search && (search === 1 ? 'searched once' : search === 2 ? 'searched twice' : `searched ${search} times`), edit && `edited ${count(files('edit'), 'file')}`,
    ran && `ran ${count(ran, 'command')}`, web && `read ${count(web, 'web page')}`, rest && `used ${count(rest, 'tool')}`,
  ].filter((x): x is string => !!x);
  const failed = steps.filter((s) => s.status === 'failed').length, denied = steps.filter((s) => s.status === 'denied').length;
  const said = did.length ? list(did) : 'thought about it';
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}${failed ? `. ${failed === 1 ? 'One' : failed} failed` : ''}${denied ? `. ${denied === 1 ? 'One' : denied} not allowed` : ''}`;
}
/** Takes out the colour codes that programs print for a terminal. */
// oxlint-disable-next-line no-control-regex
export const clean = (text: string): string => text.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g, '').replace(/^.*\r(?!\n)/gm, '');
