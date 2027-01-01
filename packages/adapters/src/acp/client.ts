import type { AgentProcess } from '@crewline/protocol';
import { client, methods } from '@agentclientprotocol/sdk';
import type { AnyMessage, ClientConnection, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import { obj } from '../shared/text.ts';
import { Wire } from '../shared/wire.ts';

export type Json = Record<string, unknown>;
/** What one engine tells us about the agents its agent started. It only sends this because we ask for it in CLIENT. */
export const CHILD_UPDATE = 'opencode/session/child_update';
/** The same news in another form, for clients that don't ask. Mixed up with the agent's own words, it would read as its answer. */
export const CHILD_SESSION = 'opencode/child-session', RETRY = 'opencode/retry';
export const STEER = '_session/steering';

export interface Heard {
  update(sessionId: unknown, update: Json): void;
  child(params: Json): void;
  permission(params: Json, signal: AbortSignal): Promise<RequestPermissionResponse>;
  bad(why: 'malformed' | 'too-long'): void;
}

/**
 * No file or terminal access is offered: an agent has its own tools, and those ask first.
 * Nothing is offered that a person would have to fill in either, because agents ask people through Crewline's own tool.
 */
const CLIENT = {
  protocolVersion: 1, clientInfo: { name: 'crewline', title: 'Crewline', version: '2.0.0' },
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { 'opencode/child-session-updates': true } },
};

/**
 * The protocol's own library, talking through the same wire as every other engine. It handles requests and answers.
 * News is read here instead: the library throws away an update with any detail it doesn't know, and engines add those often.
 */
export class AcpClient {
  readonly wire: Wire;
  readonly #link: ClientConnection;

  constructor(proc: AgentProcess, heard: Heard) {
    let input!: ReadableStreamDefaultController<AnyMessage>, open = true;
    const readable = new ReadableStream<AnyMessage>({ start(c) { input = c; } });
    const wire = this.wire = new Wire(proc, {
      message: (m) => {
        const params = obj(m.params);
        if (m.id === undefined) {
          try { if (m.method === methods.client.session.update) heard.update(params.sessionId, obj(params.update)); else if (m.method === CHILD_UPDATE) heard.child(params); } catch { heard.bad('malformed'); }
        // Some programs print other JSON when they start. Only requests and answers go on.
        } else if (open && (typeof m.method === 'string' || 'result' in m || 'error' in m)) input.enqueue({ jsonrpc: '2.0', ...m } as AnyMessage);
      },
      bad: (why) => heard.bad(why),
    });
    void wire.ended.then(() => { open = false; try { input.close(); } catch { /* closed from the other side */ } });
    // Read loosely: a detail we don't use should never cost us the message it came with.
    this.#link = client({ name: 'crewline' })
      .onRequest(methods.client.session.requestPermission, obj, ({ params, signal }) => heard.permission(params, signal))
      .connect({ readable, writable: new WritableStream<AnyMessage>({ write: (m) => wire.send(m) }) });
  }

  /** Rejects with the engine's own error, or with a plain sentence when it takes too long. */
  async call(method: string, params: Json, timeoutMs?: number): Promise<Json> {
    const answer = this.#link.agent.request<unknown, Json>(method, params);
    if (!timeoutMs) return obj(await answer);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`It took longer than ${Math.round(timeoutMs / 1000)} seconds to answer.`)), timeoutMs); });
    try { return obj(await Promise.race([answer, late])); } finally { clearTimeout(timer); answer.catch(() => {}); }
  }
  tell(method: string, params: Json): void { this.#link.agent.notify(method, params).catch(() => {}); }

  async hello(timeoutMs: number): Promise<Hello> {
    const said = await this.call(methods.agent.initialize, CLIENT, timeoutMs);
    if (said.protocolVersion !== CLIENT.protocolVersion) throw new Error(`It speaks version ${String(said.protocolVersion)} of the protocol, and Crewline speaks version ${CLIENT.protocolVersion}.`);
    const can = obj(said.agentCapabilities), session = obj(can.sessionCapabilities), info = obj(said.agentInfo);
    return {
      version: typeof info.version === 'string' ? info.version : undefined,
      resume: isOn(session.resume), load: can.loadSession === true, close: isOn(session.close), systemPrompt: isOn(session.systemPrompt),
      http: obj(can.mcpCapabilities).http === true, image: obj(can.promptCapabilities).image === true, steering: obj(obj(said._meta).steering).supported === true,
    };
  }
}
export interface Hello { version?: string; resume: boolean; load: boolean; close: boolean; systemPrompt: boolean; http: boolean; image: boolean; steering: boolean }
/** An empty object means yes in this protocol. */
const isOn = (v: unknown): boolean => typeof v === 'object' && v !== null;
