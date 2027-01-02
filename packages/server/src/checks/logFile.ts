import { mkdir, open, readFile, readdir, rm, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

const HEAD = 1024 * 1024, TAIL = 1024 * 1024;
const GAP = /^\[Crewline left out [\d.]+ MB here\]$/m;
const NAME = /^[A-Za-z0-9_-]{1,80}$/;

/** One check's full output. Very long output keeps its start and its end, which is where the answers are. */
export class LogFile {
  readonly #file: FileHandle;
  #written = 0;
  #tail: Buffer[] = [];
  #tailBytes = 0;
  #dropped = 0;
  #last: Promise<void> = Promise.resolve();
  #failed = false;
  private constructor(file: FileHandle) { this.#file = file; }

  /** Null when it can't be written. A check can still run without its log. */
  static async create(dir: string, logId: string): Promise<LogFile | null> {
    if (!NAME.test(logId)) return null;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      return new LogFile(await open(join(dir, `${logId}.log`), 'w', 0o600));
    } catch { return null; }
  }

  add(text: string): void {
    let data = Buffer.from(text);
    if (this.#written < HEAD) {
      const now = data.subarray(0, HEAD - this.#written);
      this.#written += now.length;
      this.#put(now);
      data = data.subarray(now.length);
    }
    if (!data.length) return;
    this.#tail.push(data);
    this.#tailBytes += data.length;
    while (this.#tailBytes - this.#tail[0]!.length >= TAIL) { const old = this.#tail.shift()!; this.#tailBytes -= old.length; this.#dropped += old.length; }
  }
  async close(): Promise<void> {
    if (this.#dropped) this.#put(Buffer.from(`\n[Crewline left out ${(this.#dropped / 1024 / 1024).toFixed(1)} MB here]\n`));
    for (const t of this.#tail) this.#put(t);
    await this.#last;
    await this.#file.close().catch(() => {});
  }
  #put(data: Buffer): void {
    this.#last = this.#last.then(async () => { if (!this.#failed) await this.#file.appendFile(data); }).catch(() => { this.#failed = true; });
  }
}

/** The end of each check's output stays with its result. The whole of it is only worth keeping for a while. */
export async function forgetLogs(dir: string, days: number, now = Date.now()): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    const file = join(dir, name);
    if (name.endsWith('.log') && now - await stat(file).then((s) => s.mtimeMs, () => now) > days * 86_400_000) await rm(file, { force: true }).catch(() => {});
  }
}

/** A check that was killed couldn't remove its temporary folder. Another Crewline may be using the same place, so only old ones go. */
export async function forgetTemps(dir: string, now = Date.now()): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    if (!/^crewline-check-\w{6}$/.test(name)) continue;
    const path = join(dir, name);
    if (now - await stat(path).then((s) => s.mtimeMs, () => now) > 86_400_000) await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

export async function readLog(dir: string, logId: string): Promise<{ text: string; truncated: boolean } | null> {
  if (!NAME.test(logId)) return null;
  try {
    const text = await readFile(join(dir, `${logId}.log`), 'utf8');
    return { text, truncated: GAP.test(text) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
