import type { AgentEvent, TurnOutcome } from '@crewline/protocol';

type Middle = Exclude<AgentEvent, { type: 'turn.completed' }>;

/**
 * One turn as an AsyncIterable. Callbacks push events in; `finish` ends it. Whatever happens, and however often
 * `finish` is called, the reader sees exactly one turn.completed, and it is the last thing they see.
 */
export class Turn implements AsyncIterable<AgentEvent> {
  #queue: AgentEvent[] = [];
  #wake: (() => void) | null = null;
  #done = false;
  #left: () => void;
  /** Settles when the turn has ended. Never rejects. */
  readonly ended: Promise<void>;
  #end!: () => void;

  /** `left` is called when the reader stops reading before the end, for example by leaving a for await loop. */
  constructor(left: () => void = () => {}) {
    this.#left = left;
    this.ended = new Promise((done) => { this.#end = done; });
  }

  get done(): boolean { return this.#done; }

  push(event: Middle): void {
    if (this.#done) return;
    this.#queue.push(event);
    this.#notify();
  }

  finish(outcome: TurnOutcome): void {
    if (this.#done) return;
    this.#done = true;
    this.#queue.push({ type: 'turn.completed', outcome });
    this.#end();
    this.#notify();
  }

  #notify(): void { this.#wake?.(); this.#wake = null; }

  async *[Symbol.asyncIterator](): AsyncGenerator<AgentEvent, void, undefined> {
    let last = false;
    try {
      while (!last) {
        const event = this.#queue.shift();
        if (!event) { await new Promise<void>((wake) => { this.#wake = wake; }); continue; }
        last = event.type === 'turn.completed';
        yield event;
      }
    } finally { if (!last) this.#left(); }
  }
}

/** Calls `fn` when the signal fires, or now if it already has. Returns a way to stop listening. */
export function onAbort(signal: AbortSignal, fn: () => void): () => void {
  if (signal.aborted) { fn(); return () => {}; }
  signal.addEventListener('abort', fn, { once: true });
  return () => signal.removeEventListener('abort', fn);
}
