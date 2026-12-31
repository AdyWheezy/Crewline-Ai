import { list, obj, str } from '../shared/index.ts';

export interface Brief {
  kind: 'plan' | 'build' | 'review' | 'chat';
  title: string; goal: string;
  /** What the person typed, when the brief says. */
  request: string;
  criteria: { id: string; text: string; proof: string }[];
  checks: { id: string; name: string; command: string }[];
  feedback: { from: string; text: string }[];
  findings: { id: string; claim: string }[];
  /** Every piece of text in the brief, to look for an answer in. */
  words: string[];
}

/** Reads a brief without depending on its exact shape, so that a small change to it never breaks the demo. */
export function readBrief(text: string, prompt = ''): Brief {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { raw = { goal: text }; }
  const all = [...walk(raw)];
  const first = (...names: string[]): string => {
    for (const name of names) for (const [key, value] of all) if (key === name && typeof value === 'string' && value.trim()) return value.trim();
    return '';
  };
  const items = (...names: string[]): Record<string, unknown>[] => {
    for (const name of names) for (const [key, value] of all) if (key === name && Array.isArray(value) && value.length) return value.map((v) => (typeof v === 'string' ? { text: v } : obj(v)));
    return [];
  };
  const task = obj(obj(raw).task), reviewed = [...all].flatMap(([key, value]) => (key === 'text' && typeof value === 'string' ? named(value) : []));
  const kind = str(obj(raw).kind) ?? first('kind');
  return {
    kind: kind === 'plan' || kind === 'review' || kind === 'chat' ? kind : 'build',
    title: str(task.title) ?? first('title'),
    goal: str(task.goal) ?? str(obj(task.contract).goal) ?? first('goal', 'request', 'ask'),
    request: first('request', 'ask', 'asked') || str(obj(raw).goal) || prompt,
    criteria: items('acceptance', 'criteria', 'mustBeTrue').flatMap((c) => { const id = str(c.id); return id ? [{ id, text: str(c.text) ?? '', proof: str(c.proof) ?? 'test' }] : []; }),
    checks: items('checks').flatMap((c) => { const id = str(c.id); return id ? [{ id, name: str(c.name) ?? '', command: str(c.command) ?? '' }] : []; }),
    feedback: (Array.isArray(obj(raw).feedback) ? items('feedback') : list(obj(obj(raw).feedback).items)).flatMap((f) => { const said = str(f.text) ?? str(f.message); return said ? [{ from: str(f.from) ?? 'system', text: said }] : []; }),
    findings: items('findings').flatMap((f) => { const id = str(f.id) ?? str(f.findingId); return id ? [{ id, claim: str(f.claim) ?? str(f.text) ?? '' }] : []; }).concat(reviewed),
    words: [...all.flatMap(([, value]) => (typeof value === 'string' ? [value] : [])), prompt],
  };
}

/** Findings written out in words, one to a line: "- R1-1 src/due.js:12: what is wrong". */
export function named(text: string): Brief['findings'] {
  return [...text.matchAll(/^- (R\d+-\d+)(?: [^\s:]+(?::\d+)?)?: (.+)$/gm)].map((m) => ({ id: m[1]!, claim: m[2]!.trim() }));
}

function* walk(value: unknown, key = ''): Generator<[string, unknown]> {
  yield [key, value];
  if (Array.isArray(value)) for (const v of value) yield* walk(v);
  else for (const [k, v] of Object.entries(obj(value))) yield* walk(v, k);
}

/** The project's tests, among its checks. */
export const testCheck = (brief: Brief): string | null =>
  (brief.checks.find((c) => /\btest/i.test(c.command)) ?? brief.checks.find((c) => /test/i.test(c.name)))?.id ?? null;

/**
 * Which option the person chose. The question itself may be in the brief as well, with every option in it,
 * so text that names only one of them is what counts.
 */
export function chosen(brief: Brief, options: string[]): string | null {
  const named = brief.words.map((text) => options.filter((o) => text.toLowerCase().includes(o.toLowerCase())));
  const one = named.filter((found) => found.length === 1).map((found) => found[0]!);
  if (one.length) return one.at(-1)!;
  // "You asked: … A or B? The answer: B" names both, and the answer comes last.
  for (const text of brief.words) if (/answer|chose|decided|said/i.test(text)) {
    const at = options.map((o) => text.toLowerCase().lastIndexOf(o.toLowerCase()));
    if (Math.max(...at) >= 0) return options[at.indexOf(Math.max(...at))]!;
  }
  return null;
}
