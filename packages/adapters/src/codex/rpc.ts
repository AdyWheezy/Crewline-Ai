import { Wire } from '../shared/wire.ts';
import type { AgentProcess } from '@crewline/protocol';
import { obj, str } from '../shared/text.ts';

type Json = Record<string, unknown>;
export type RpcId = string | number;

/** The other side said no. `info` is its machine-readable reason, when it gave one. */
export class RpcError extends Error {
  readonly info: unknown;
  constructor(message: string, info: unknown) { super(message); this.name = 'RpcError'; this.info = info; }
}

export interface RpcHandlers {
  notice(method: string, params: Json): void;
  /** Return undefined when the method is not known, and the other side is told so. */
  request(method: string, params: Json, id: RpcId): Promise<unknown> | undefined;
  bad(why: 'malformed' | 'too-long'): void;
}

/** JSON-RPC in both directions over JSON lines. The app-server leaves out the "jsonrpc" field, so this does too. */
export class Rpc {
  readonly wire: Wire;
  #next = 1;
  #waiting = new Map<RpcId, { done(value: unknown): void; fail(err: Error): void }>();
  readonly #on: RpcHandlers;

  constructor(proc: AgentProcess, on: RpcHandlers) {
    this.#on = on;
    this.wire = new Wire(proc, { message: (m) => this.#read(m), bad: on.bad });
    void this.wire.ended.then(() => {
      for (const { fail } of this.#waiting.values()) fail(new RpcError('It stopped before it answered.', null));
      this.#waiting.clear();
    });
  }

  call(method: string, params: unknown, timeoutMs = 60_000): Promise<Json> {
    if (this.wire.exit) return Promise.reject(new RpcError('It has stopped.', null));
    const id = this.#next++;
    return new Promise<Json>((done, fail) => {
      const timer = setTimeout(() => { this.#waiting.delete(id); fail(new RpcError('It took too long to answer.', null)); }, timeoutMs);
      const end = <T>(fn: (v: T) => void) => (v: T): void => { clearTimeout(timer); fn(v); };
      this.#waiting.set(id, { done: end((v) => done(obj(v))), fail: end(fail) });
      this.wire.send({ method, id, params });
    });
  }
  notify(method: string, params?: unknown): void { this.wire.send(params === undefined ? { method } : { method, params }); }

  #read(m: Json): void {
    const id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : undefined, method = str(m.method);
    if (method && id === undefined) return this.#on.notice(method, obj(m.params));
    if (method && id !== undefined) {
      const answer = this.#on.request(method, obj(m.params), id);
      if (!answer) return this.wire.send({ id, error: { code: -32601, message: 'Not supported here' } });
      answer.then((result) => this.wire.send({ id, result }), () => this.wire.send({ id, error: { code: -32603, message: 'Could not answer' } }));
      return;
    }
    const waiting = id === undefined ? undefined : this.#waiting.get(id);
    if (!waiting) return;
    this.#waiting.delete(id!);
    if (m.error === undefined) return waiting.done(m.result);
    const error = obj(m.error);
    waiting.fail(new RpcError(str(error.message) ?? 'It gave no reason.', error.data));
  }
}
