import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Started } from './table.ts';

/** What is written down about each program Crewline starts, so that a restart can find what an earlier one left behind. */
export interface Launched extends Started {
  /** The program's name only. Arguments can hold tokens. */
  program: string; workspace: string | null;
  /** The system user it runs as, with 'user' isolation. */
  uid: number | null;
  /** The Crewline that started it. While that one runs, nobody else may touch it. */
  owner: { pid: number; at: number };
}

/** One small file each, so a crash in the middle of anything loses nothing else. */
export class Ledger {
  readonly #dir: string;
  constructor(dataDir: string) { this.#dir = join(dataDir, 'running'); }

  add(one: Launched): void {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.#file(one), JSON.stringify(one), { mode: 0o600 });
  }
  remove(one: Pick<Launched, 'mark'>): void { rmSync(this.#file(one), { force: true }); }
  all(): Launched[] {
    let names: string[];
    try { names = readdirSync(this.#dir); } catch { return []; }
    return names.filter((n) => n.endsWith('.json')).flatMap((name) => {
      try {
        const one = JSON.parse(readFileSync(join(this.#dir, name), 'utf8')) as Launched;
        if (Number.isInteger(one.pid) && one.pid > 1 && Number.isFinite(one.at) && Number.isInteger(one.owner?.pid) && `${one.mark}.json` === name) return [one];
      } catch { /* cut off by a crash: says nothing useful */ }
      rmSync(join(this.#dir, name), { force: true });
      return [];
    });
  }
  #file(one: Pick<Launched, 'mark'>): string { return join(this.#dir, `${one.mark}.json`); }
}
