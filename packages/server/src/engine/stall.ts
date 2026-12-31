import { createHash } from 'node:crypto';

const REPEATS = 3, WINDOW = 20, STALE = 40;
const mark = (value: unknown): string => createHash('sha1').update(typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : JSON.stringify(value) ?? '').digest('base64url').slice(0, 16);

/**
 * Notices an agent that is going round in circles, from what it does and never from what it says.
 * Each finding is one plain sentence that is true, so it can be told to the agent as it is.
 */
export class Watch {
  #recent: string[] = [];
  #seen = new Set<string>();
  #sinceNew = 0;
  #open = new Map<string, { name: string; input: unknown; title: string }>();
  #found: string | null = null;
  #heard: number;

  constructor(now: number) { this.#heard = now; }

  heard(now: number): void { this.#heard = now; }
  started(id: string, name: string, title: string, input: unknown): void { this.#open.set(id, { name, input, title }); }
  finished(id: string, output: string, changedFiles: boolean): void {
    const call = this.#open.get(id);
    if (!call) return;
    this.#open.delete(id);
    // The same call after an edit is a new question, so edits clear the slate.
    if (changedFiles) { this.#recent = []; this.#sinceNew = 0; return; }
    const key = mark([call.name, mark(call.input ?? call.title), mark(output)]);
    this.#recent = [...this.#recent, key].slice(-WINDOW);
    if (this.#seen.has(key)) this.#sinceNew++; else { this.#seen.add(key); this.#sinceNew = 0; }
    if (this.#recent.filter((k) => k === key).length >= REPEATS) this.#found = `“${call.title}” has given the same result ${REPEATS} times in a row, with nothing changed in between.`;
    else if (this.#sinceNew >= STALE) this.#found = `The last ${STALE} steps showed nothing new.`;
  }
  /** Something it has noticed, once. After that it starts counting again. */
  circling(): string | null {
    const found = this.#found;
    if (found) { this.#found = null; this.#recent = []; this.#sinceNew = 0; }
    return found;
  }
  /** Quiet for too long. A tool that is still running gets three times as long. */
  silent(now: number, quietMs: number): boolean { return now - this.#heard > quietMs * (this.#open.size ? 3 : 1); }
  get toolsOpen(): number { return this.#open.size; }
}
