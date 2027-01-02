import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

/** The very same result this often, or this often the same apart from its numbers. Waiting for something looks like the second, so it gets longer. */
const REPEATS = 3, ALIKE = 8, WINDOW = 20;
/** This many steps, or changes to the files, that led to nothing that wasn't there before. */
const STALE = 40, RETURNS = 4;
const mark = (value: unknown): string => createHash('sha1').update(typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : JSON.stringify(value) ?? '').digest('base64url').slice(0, 16);

const TEMPORARY = /(?:[a-z]:)?(?:[\\/]+[^\s\\/"'`:*?<>|]+){0,20}[\\/]+(?:te?mp|t)[\\/]+[^\s"'`)]*/gi, IDS = /\b(?=[a-f-]*\d)[0-9a-f][0-9a-f-]{6,}\b/gi;
/** What changes from one run of a program to the next, without saying anything: temporary folders, ids and times. */
const steady = (text: string): string => text.replace(TEMPORARY, '~').replace(IDS, '#').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?|\d{6,}/g, '#');
/** The same, and any number. Sorted, because tests that run side by side finish in a different order each time. */
const alike = (text: string): string => steady(stripVTControlCharacters(text)).replace(/[#\d]+(?:[.,:][#\d]+)*/g, '#').replace(/#\s*(?:ms|s|m|h|secs?|seconds?|minutes?)\b/gi, '#').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).sort().join('\n');

/**
 * Notices an agent that is going round in circles, from what it does and never from what it says.
 * Each finding is one plain sentence that is true, so it can be told to the agent as it is.
 */
export class Watch {
  #recent: { exact: string; alike: string }[] = [];
  #seen = new Set<string>();
  #sinceNew = 0;
  #open = new Map<string, { name: string; input: unknown; title: string }>();
  #found: string | null = null;
  #heard: number;
  /** When something last came of it: a result that wasn't there before, or a file it hadn't worked on yet. */
  #news: number; #asked = false;
  #tree: string | null = null; #trees = new Set<string>(); #returns = 0;

  constructor(now: number) { this.#heard = this.#news = now; }

  heard(now: number): void { this.#heard = now; }
  /** It could do nothing until now, because it waited for a person. */
  waited(now: number): void { this.#heard = this.#news = now; }
  started(id: string, name: string, title: string, input: unknown): void { this.#open.set(id, { name, input, title }); }
  finished(id: string, output: string, changedFiles: boolean): void {
    const call = this.#open.get(id);
    if (!call) return;
    this.#open.delete(id);
    const about = typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? call.title) ?? call.title;
    // The same call after an edit is a new question, so edits clear the slate.
    if (changedFiles) { this.#recent = []; this.#sinceNew = 0; this.#isNew(mark(['edit', call.title])); return; }
    const key = { exact: mark([call.name, mark(about), mark(output)]), alike: mark([call.name, mark(steady(about)), mark(alike(output.slice(-50_000)))]) };
    this.#recent = [...this.#recent, key].slice(-WINDOW);
    if (this.#isNew(key.alike)) this.#sinceNew = 0; else this.#sinceNew++;
    if (this.#recent.filter((k) => k.exact === key.exact).length >= REPEATS) this.#found = `“${call.title}” has given the same result ${REPEATS} times in a row, with nothing changed in between.`;
    else if (this.#recent.filter((k) => k.alike === key.alike).length >= ALIKE) this.#found = `“${call.title}” has given the same result ${ALIKE} times, apart from numbers and times, with nothing changed in between.`;
    else if (this.#sinceNew >= STALE) this.#found = `The last ${STALE} steps showed nothing new.`;
  }
  /** All the files as they are now, by one fingerprint. */
  files(tree: string): void {
    if (tree === this.#tree) return;
    this.#tree = tree;
    if (!this.#trees.has(tree)) { this.#trees.add(tree); this.#returns = 0; }
    else if (++this.#returns >= RETURNS) this.#found = 'The files keep going back to what they were before.';
  }
  /** Something it has noticed, once. After that it starts counting again. */
  circling(): string | null {
    const found = this.#found;
    if (found) { this.#found = null; this.#recent = []; this.#sinceNew = this.#returns = 0; }
    return found;
  }
  /** Busy for this long with nothing new: ask how it is going. The same again after that: stop. Work that gets on never hears of it. */
  checkIn(now: number, everyMs: number): 'ask' | 'stop' | null {
    if (this.#open.size || now - this.#news < everyMs) return null;
    this.#news = now;
    if (this.#asked) return 'stop';
    this.#asked = true;
    return 'ask';
  }
  /** Quiet for too long. A tool that is still running gets three times as long. */
  silent(now: number, quietMs: number): boolean { return now - this.#heard > quietMs * (this.#open.size ? 3 : 1); }
  get toolsOpen(): number { return this.#open.size; }

  #isNew(key: string): boolean {
    if (this.#seen.has(key)) return false;
    this.#seen.add(key);
    this.#news = this.#heard; this.#asked = false;
    return true;
  }
}
