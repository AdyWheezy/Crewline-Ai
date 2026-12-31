import { stripVTControlCharacters } from 'node:util';

const TROUBLE = /\b(?:fail(?:s|ed|ure|ures|ing)?|error|errors|fatal|panic(?:ked)?|exception|traceback|assert\w*|cannot|can't|unexpected|undefined reference|expected|received|timed out)\b|(?:^|\s)(?:not ok|[✖✗✘×❌●])|\b\w*(?:Error|Exception)\b/i;
/** Totals and names that mention failing without anything having failed. */
const FINE = /\b(?:0|no) (?:fail\w*|errors?|problems?)|\bfail\w*:? 0\b|\berrors?:? 0\b|^\s*(?:✓|✔|√|ok\b|PASS\b)|\b0 vulnerabilities/i;
const FIRST = 40, AFTER = 4, LAST = 40, WIDTH = 400;

/**
 * Keeps what somebody needs to put a failure right: the first lines that look like trouble, and the end.
 * Works as the output comes, and never holds more than a few hundred lines.
 */
export class Digest {
  #first: { n: number; text: string }[] = [];
  #last: { n: number; text: string }[] = [];
  #n = 0;
  #follow = 0;
  #part = '';

  add(text: string): void {
    const lines = (this.#part + text).split('\n');
    this.#part = lines.pop()!.slice(-20_000);
    for (const l of lines) this.#line(l);
  }

  /** `failed` adds the first signs of trouble. After a pass the end says enough. */
  text(failed: boolean, max = 6000): string {
    if (this.#part) { this.#line(this.#part); this.#part = ''; }
    const last = this.#last.slice(failed ? 0 : -15);
    const from = last[0]?.n ?? 0;
    const first = failed ? this.#first.filter((l) => l.n < from) : [];
    const end = last.map((l) => l.text).join('\n').trim().slice(-Math.ceil(max * (first.length ? 0.5 : 1)));
    if (!first.length) return end;
    let start = '', before = -1;
    for (const l of first) {
      const next = `${before !== -1 && l.n > before + 1 ? '...\n' : ''}${l.text}\n`;
      if (start.length + next.length + end.length + 10 > max) break;
      start += next;
      before = l.n;
    }
    return `${start}...\n${end}`;
  }
  /** The last few lines, for recognising why a command could not run. */
  end(lines = 15): string { return [...this.#last.map((l) => l.text), this.#part].slice(-lines).join('\n'); }

  #line(raw: string): void {
    // A progress bar redraws one line. Only what was left on screen counts.
    const line = raw.replace(/\r+$/, '');
    const shown = stripVTControlCharacters(line.slice(line.lastIndexOf('\r') + 1)).trimEnd();
    const text = shown.length > WIDTH ? `${shown.slice(0, WIDTH)}...` : shown;
    const n = this.#n++;
    this.#last.push({ n, text });
    if (this.#last.length > LAST) this.#last.shift();
    if (this.#first.length >= FIRST) return;
    if (text && TROUBLE.test(text) && !FINE.test(text)) this.#follow = AFTER + 1;
    if (this.#follow > 0) { this.#first.push({ n, text }); this.#follow--; }
  }
}
