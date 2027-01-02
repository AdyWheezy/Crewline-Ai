import type { AgentEvent, AgentSession, Capabilities, Host, PermissionAnswer, PermissionRequest, PromptPart, SessionRef, TurnOutcome } from '@crewline/protocol';
import { crashed, failed } from './failure.ts';
import { wait } from './process.ts';
import { Turn, onAbort } from './turn.ts';
import type { Wire } from './wire.ts';

type Started = Extract<AgentEvent, { type: 'tool.started' }>;
type Completed = Extract<AgentEvent, { type: 'tool.completed' }>;
type Quiet = Exclude<AgentEvent, { type: 'turn.completed' }>;

/** Told with a failed turn when the saved conversation no longer exists, so the caller can start a new one. */
export const SESSION_GONE = 'session-gone';

/**
 * What every engine with a long-lived program has in common: one turn at a time, stopping politely and then for
 * certain, and never leaving a turn, a tool or a process open. An adapter adds only its own protocol.
 */
export abstract class WireSession implements AgentSession {
  abstract readonly ref: SessionRef;
  abstract readonly capabilities: Capabilities;
  protected abstract readonly wire: Wire;
  protected readonly label: string;
  readonly #host: Host;
  readonly #stopMs: number;
  #turn: Turn | null = null;
  #stopping = false;
  #killing = false;
  #begun = false;
  #abort = new AbortController();
  #tools = new Map<string, string | undefined>();
  #backlog: Quiet[] = [];
  #badLines = 0;

  constructor(label: string, host: Host, stopMs = 5000) { this.label = label; this.#host = host; this.#stopMs = stopMs; }

  /** Sends the prompt. Everything after that arrives as messages. */
  protected abstract begin(input: PromptPart[]): void | Promise<void>;
  /** Asks the program to stop this turn. It is ended if it doesn't. */
  protected abstract interrupt(): void;
  /** Why the program ended, when the usual reading of its error output isn't enough. */
  protected explainExit(): TurnOutcome { return crashed(this.label, this.wire.exit ?? { code: null, signal: null }, this.wire.stderr()); }
  /** Last words before turn.completed, for example usage that was counted but not yet reported. */
  protected beforeFinish(): void {}

  protected get active(): boolean { return this.#turn !== null && !this.#turn.done; }
  protected get stopping(): boolean { return this.#stopping; }
  /** Fires when the turn is stopped, so nobody is asked about something that no longer matters. */
  protected get turnSignal(): AbortSignal { return this.#abort.signal; }

  /** Call once the wire exists. */
  protected watch(): void { void this.wire.ended.then(() => { if (!this.#killing) this.finish(this.explainExit()); }); }

  prompt(input: PromptPart[], signal: AbortSignal): AsyncIterable<AgentEvent> {
    const turn = new Turn(() => { if (this.#turn === turn) this.stop(); });
    if (this.active) { turn.finish({ status: 'failed', code: 'protocol', message: `${this.label} is still working on the last message.` }); return turn; }
    this.#turn = turn;
    this.#stopping = false;
    this.#begun = false;
    this.#abort = new AbortController();
    this.#badLines = 0;
    for (const event of this.#backlog.splice(0)) turn.push(event);
    if (signal.aborted) { this.#stopping = true; this.finish({ status: 'stopped' }); return turn; }
    if (this.wire.exit) { this.finish(this.explainExit()); return turn; }
    const off = onAbort(signal, () => this.stop());
    void turn.ended.then(off);
    Promise.resolve().then(() => { if (this.#stopping) return; this.#begun = true; return this.begin(input); }).catch((err: unknown) => this.finish(failed('protocol', this.label, err instanceof Error ? err.message : String(err))));
    return turn;
  }

  /** Something said between turns is kept for the next one, if it still matters then. */
  protected emit(event: Quiet): void {
    if (this.active) { this.#turn!.push(event); return; }
    if ((event.type === 'notice' || event.type === 'limit') && this.#backlog.length < 20) this.#backlog.push(event);
  }
  protected startTool(event: Omit<Started, 'type'>): void {
    if (!this.active || this.#tools.has(event.id)) return;
    this.#tools.set(event.id, event.childOf);
    this.emit({ type: 'tool.started', ...event });
  }
  protected endTool(event: Omit<Completed, 'type'>): void {
    if (!this.#tools.delete(event.id)) return;
    this.emit({ type: 'tool.completed', ...event });
  }
  protected badLine(why: 'malformed' | 'too-long'): void {
    if (this.#badLines++ >= 3) return;
    this.emit({ type: 'notice', level: 'warning', code: 'bad-line', message: why === 'too-long' ? `${this.label} sent something too large to read. It was skipped.` : `${this.label} sent a line Crewline couldn't read. It was skipped.` });
  }

  /** One place for policy. A refusal, not a crash, when nobody can answer. */
  protected async decide(request: PermissionRequest, also?: AbortSignal): Promise<PermissionAnswer> {
    const signal = also ? AbortSignal.any([this.turnSignal, also]) : this.turnSignal;
    let off = (): void => {};
    const stopped = new Promise<PermissionAnswer>((done) => { off = onAbort(signal, () => done({ allow: false, reason: 'The work was stopped.' })); });
    try { return await Promise.race([this.#host.decide(request, signal), stopped]); }
    catch { return { allow: false, reason: 'Crewline could not decide about this, so the answer is no.' }; }
    finally { off(); }
  }

  /** Ends the turn, once. A turn that was being stopped counts as stopped, whatever the program says last. */
  protected finish(outcome: TurnOutcome): void {
    if (!this.active) return;
    this.#abort.abort();
    this.beforeFinish();
    for (const [id, childOf] of this.#tools) this.emit({ type: 'tool.completed', id, status: 'cancelled', ...(childOf ? { childOf } : {}) });
    this.#tools.clear();
    this.#turn!.finish(this.#stopping ? { status: 'stopped' } : outcome);
  }

  protected stop(): void {
    if (!this.active || this.#stopping) return;
    this.#stopping = true;
    const turn = this.#turn!;
    this.#abort.abort();
    if (!this.#begun) return this.finish({ status: 'stopped' });
    this.interrupt();
    void Promise.race([turn.ended, wait(this.#stopMs)]).then(async () => {
      if (turn.done) return;
      this.#killing = true;
      await this.wire.kill();
      this.finish({ status: 'stopped' });
    });
  }

  async close(): Promise<void> {
    if (this.active) {
      const turn = this.#turn!;
      this.stop();
      await Promise.race([turn.ended, wait(1000)]);
    }
    this.#killing = true;
    await this.wire.close(this.active ? 0 : undefined);
    this.finish({ status: 'stopped' });
  }
}
