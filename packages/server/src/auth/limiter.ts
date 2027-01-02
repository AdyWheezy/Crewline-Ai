/** Counts tries in a sliding window, in memory. A restart clears it, which is fine for slowing down guesses. */
export class Limiter {
  #tries = new Map<string, number[]>();
  readonly #max: number;
  readonly #ms: number;
  constructor(max: number, ms: number) { this.#max = max; this.#ms = ms; }

  /** Seconds to wait, or 0 when this try is allowed. A refused try isn't counted, so waiting always helps. */
  take(key: string, now = Date.now()): number {
    const recent = (this.#tries.get(key) ?? []).filter((t) => t > now - this.#ms);
    if (recent.length >= this.#max) return Math.max(1, Math.ceil((recent[0]! + this.#ms - now) / 1000));
    recent.push(now);
    this.#tries.set(key, recent);
    if (this.#tries.size > 5000) for (const [k, t] of this.#tries) if (t.at(-1)! <= now - this.#ms) this.#tries.delete(k);
    return 0;
  }
  clear(key: string): void { this.#tries.delete(key); }
}
