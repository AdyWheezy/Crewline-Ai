/** Lets a set number of things run at once. The rest wait their turn, in order. */
export class Slots {
  #free: number;
  #waiting: (() => void)[] = [];
  constructor(n: number) { this.#free = Math.max(1, n); }

  /** Gives back a function that frees the slot, or null when it was stopped while it waited. */
  async take(signal: AbortSignal): Promise<(() => void) | null> {
    if (signal.aborted) return null;
    if (this.#free > 0) this.#free--;
    else {
      const got = await new Promise<boolean>((done) => {
        const go = (): void => { signal.removeEventListener('abort', stop); done(true); };
        const stop = (): void => { this.#waiting = this.#waiting.filter((w) => w !== go); done(false); };
        this.#waiting.push(go);
        signal.addEventListener('abort', stop, { once: true });
      });
      if (!got) return null;
    }
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      const next = this.#waiting.shift();
      if (next) next(); else this.#free++;
    };
  }
}
