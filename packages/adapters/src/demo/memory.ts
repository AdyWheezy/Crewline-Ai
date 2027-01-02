import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { obj, str } from '../shared/index.ts';
import type { Stage } from './stage.ts';

/**
 * What a scripted builder remembers between runs: where it started, what it handed in, and what it already asked. Kept in git's own folder for
 * this checkout, so it is never committed, survives a restart, and goes away with the checkout.
 */
export interface Memory {
  /** The commit that is checked out as this run begins. */
  head: string | null;
  base: string | null; handed: string | null; asked: string[]; save(): Promise<void>;
}

export async function remember(agent: Stage): Promise<Memory> {
  // One question instead of two, because starting git is slow on some machines.
  const { code, output } = await agent.quietly('git', ['rev-parse', '--git-dir', 'HEAD']);
  const [dir, head] = code === 0 ? output.trim().split(/\r?\n/) : [];
  const file = dir ? join(resolve(agent.cwd, dir), 'crewline-demo.json') : null;
  const saved = file ? await readFile(file, 'utf8').then((t) => obj(JSON.parse(t)), () => obj(null)) : {};
  const memory: Memory = {
    head: head ?? null,
    base: str(saved.base) ?? null,
    handed: str(saved.handed) ?? null,
    asked: Array.isArray(saved.asked) ? saved.asked.filter((q) => typeof q === 'string') : [],
    async save() { if (file) await writeFile(file, JSON.stringify({ base: memory.base, handed: memory.handed, asked: memory.asked })).catch(() => {}); },
  };
  if (!memory.base) { memory.base = memory.head; await memory.save(); }
  return memory;
}
