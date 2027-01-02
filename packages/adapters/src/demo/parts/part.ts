import type { Risk } from '@crewline/protocol';
import type { Brief } from '../brief.ts';
import type { Stage } from '../stage.ts';

/** Reads a file in the working folder. Null when it isn't there. */
export type Look = (path: string) => Promise<string | null>;

export interface Made {
  summary: string;
  startHere: { path: string; why: string }[];
  notes?: string[];
  /** Which findings it fixed, by a word in the claim. */
  fixed?: { about: RegExp; why: string }[];
}
export interface Raised { severity: 'blocking' | 'advice'; criterion?: string; file: string; line: number | null; claim: string; why: string }

/** One task the demo knows how to do, how to describe, and how to review. */
export interface Part {
  key: string; title: string; goal: string;
  /** Used when somebody has reworded the plan. */
  about: RegExp;
  acceptance: { id: string; text: string; proof: 'check' | 'test' | 'person'; /** What a reviewer says it saw. */ seen: string }[];
  outOfScope?: string[]; paths: string[]; risk: Risk;
  provides?: { name: string; shape: string }[];
  checklist: string[];
  /** 'fits' when the work can start, 'begun' when a first version is there, 'done' when nothing is left, 'no' in any other project. */
  state(look: Look): Promise<'no' | 'fits' | 'begun' | 'done'>;
  /** Does the work and commits it. Null means it asked a question and is waiting. */
  build(agent: Stage, job: Job): Promise<Made | null>;
  review(look: Look): Promise<Raised[]>;
}

export interface Job {
  brief: Brief;
  /** True when one agent does everything at once, so there is no first try to get wrong. */
  careful: boolean;
  tick(done: number): Promise<void>;
  commit(message: string, files: string[]): Promise<void>;
  /** Remembered for as long as the working folder lives. */
  asked(question: string): Promise<boolean>;
}

/** Replaces each piece once. Null when one of them isn't there, because then this is not the file the script was written for. */
export function swap(text: string | null, pairs: [from: string, to: string][]): string | null {
  let out = text;
  for (const [from, to] of pairs) {
    if (out === null || !out.includes(from)) return null;
    out = out.replace(from, () => to);
  }
  return out;
}
export async function edit(agent: Stage, path: string, pairs: [from: string, to: string][]): Promise<void> {
  const next = swap(await agent.peek(path), pairs);
  if (next === null) throw new Error(`${path} has changed since this script was written.`);
  await agent.write(path, next);
}
export const lineOf = (text: string | null, piece: string): number | null => {
  const at = text?.indexOf(piece) ?? -1;
  return at < 0 ? null : text!.slice(0, at).split('\n').length;
};
