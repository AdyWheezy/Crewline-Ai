import type { Capabilities, Host, PromptPart, SessionRef, SessionSpec, TurnOutcome } from '@crewline/protocol';
import type { PermissionOption, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import { failed } from '../shared/failure.ts';
import { SESSION_GONE, WireSession } from '../shared/session.ts';
import { clip, list, obj, str } from '../shared/text.ts';
import { count, tokens } from '../shared/usage.ts';
import type { Wire } from '../shared/wire.ts';
import { CHILD_SESSION, RETRY, STEER } from './client.ts';
import type { AcpClient, Json } from './client.ts';
import { outcomeOf } from './failure.ts';
import type { Options } from './options.ts';
import { filesOf, merge, toRequest, toTool } from './tools.ts';
import type { Tool } from './tools.ts';

const OUTPUT_MAX = 100_000, RETRIES = 3;
interface Call { raw: Json; tool: Tool; state: 'waiting' | 'open' | 'over'; shown: number; childOf?: string }

export interface AcpSessionOptions {
  client: AcpClient; spec: SessionSpec; ref: SessionRef; host: Host; label: string; capabilities: Capabilities; options: Options;
  version?: string; stopMs?: number; image: boolean;
  /** Goes in front of the first message, for engines that take no instructions of their own. */
  preface: string | null;
  /** What each conversation has cost so far, kept while Crewline runs, because engines only report the total. */
  costs: Map<string, number>;
}

export class AcpSession extends WireSession {
  ref: SessionRef;
  readonly capabilities: Capabilities;
  protected readonly wire: Wire;
  readonly steer?: (input: PromptPart[]) => Promise<void>;
  /** Set when nothing can run: every prompt then ends with this. */
  blocked: { outcome: TurnOutcome; gone?: boolean } | null = null;
  readonly #o: AcpSessionOptions;
  #announced = false;
  #preface: string | null;
  #calls = new Map<string, Call>();
  #open: { kind: 'message' | 'thought'; id: string; from: string | undefined; text: string } | null = null;
  #answer = '';
  #n = 0;
  #asks = 0;
  #refused: string | null = null;
  #tokens: Json | null = null;
  #cost: number | null = null;

  constructor(o: AcpSessionOptions) {
    super(o.label, o.host, o.stopMs);
    this.#o = o;
    this.wire = o.client.wire;
    this.ref = o.ref;
    this.capabilities = o.capabilities;
    this.#preface = o.preface;
    if (o.capabilities.steer) this.steer = (input) => this.#tell(input);
    this.watch();
  }

  // ---- what Crewline says

  protected async begin(input: PromptPart[]): Promise<void> {
    if (this.blocked) {
      if (this.blocked.gone) this.emit({ type: 'notice', level: 'warning', code: SESSION_GONE, message: 'The saved conversation is no longer there.' });
      return this.finish(this.blocked.outcome);
    }
    if (!this.#announced) {
      this.#announced = true;
      const model = this.#o.options.model;
      this.emit({ type: 'session.started', ref: this.ref, ...(model ? { model } : {}), ...(this.#o.version ? { version: this.#o.version } : {}) });
    }
    this.#calls.clear();
    this.#open = null;
    this.#answer = '';
    this.#refused = null;
    let prompt: Json[] = [...(this.#preface ? [{ type: 'text', text: this.#preface }] : []), ...this.#blocks(input)];
    for (let tries = 0; ; tries++) {
      let answer: Json;
      try { answer = await this.#o.client.call('session/prompt', { sessionId: this.ref.nativeId, prompt }); } catch (err) {
        // The program ended. That is explained from what it wrote, which says more than a request that failed.
        if (!this.wire.exit) this.finish(outcomeOf(err, this.label));
        return;
      }
      this.#preface = null;
      this.#closeText();
      if (Object.keys(obj(answer.usage)).length) this.#tokens = obj(answer.usage);
      const reason = this.#refused;
      this.#refused = null;
      // Some engines end the turn when something is refused, and take no reason. So it gets the reason now, and another go.
      if (answer.stopReason === 'cancelled' && reason && !this.stopping && this.active && tries < RETRIES) {
        this.#report();
        prompt = [{ type: 'text', text: `That was refused: ${reason}\n\nCarry on without it, or find another way.` }];
        continue;
      }
      return this.finish(this.#ending(str(answer.stopReason)));
    }
  }

  #ending(reason: string | undefined): TurnOutcome {
    switch (reason) {
      case 'cancelled': return { status: 'stopped' };
      case 'refusal': return failed('refused', this.label);
      case 'max_turn_requests': return failed('turn-limit', this.label);
      // Not a failure: the work so far is there, and the agent can be asked to go on.
      case 'max_tokens': this.emit({ type: 'notice', level: 'warning', code: 'cut-off', message: `${this.label} was cut off, because its answer got too long.` });
    }
    return { status: 'done', text: this.#answer };
  }

  #blocks(input: PromptPart[]): Json[] {
    return input.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : this.#o.image ? { type: 'image', mimeType: p.mime, data: p.data } : { type: 'text', text: '(There was a picture here, but this engine can\'t see pictures.)' }));
  }

  async #tell(input: PromptPart[]): Promise<void> {
    if (!this.active || this.stopping) throw new Error('Nothing is running, so there is nobody to tell.');
    const answer = await this.#o.client.call(STEER, { sessionId: this.ref.nativeId, prompt: this.#blocks(input) }, 15_000);
    if (answer.outcome !== 'injected') throw new Error('Nothing is running, so there is nobody to tell.');
  }

  protected interrupt(): void { this.#o.client.tell('session/cancel', { sessionId: this.ref.nativeId }); }

  // ---- what the engine asks

  async permission(p: Json, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
    if (p.sessionId !== this.ref.nativeId || !this.active || this.stopping) return cancelled;
    const options = list(p.options) as unknown as PermissionOption[], pick = (kind: PermissionOption['kind']): RequestPermissionResponse | null => { const o = options.find((x) => x.kind === kind); return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : null; };
    const news = obj(p.toolCall), call = this.#see({ toolCallId: `ask-${this.#asks + 1}`, ...news });
    this.#begin(call);
    const request = toRequest(`${this.ref.nativeId}:${++this.#asks}`, call.tool, this.ref.cwd);
    // Only ever for this once. "Always" is remembered by the engine for the whole project, out of Crewline's sight.
    const yes = pick('allow_once');
    const answer = this.#o.spec.access === 'read-only' && call.tool.kind === 'edit' ? { allow: false as const, reason: 'This is a read-only task, so nothing may be changed.' }
      : !yes ? { allow: false as const, reason: 'This engine only offers to allow it for good, and Crewline never does that.' } : await this.decide(request, signal);
    if (!this.active || this.stopping) return cancelled;
    if (answer.allow) return yes!;
    this.#end(call, 'denied', answer.reason);
    if ('stop' in answer && answer.stop) { setImmediate(() => this.stop()); return cancelled; }
    this.#refused = answer.reason;
    if (this.steer) setImmediate(() => { this.steer!([{ type: 'text', text: `That was refused: ${answer.reason}` }]).catch(() => {}); });
    return pick('reject_once') ?? pick('reject_always') ?? cancelled;
  }

  // ---- what the engine says

  update(sessionId: unknown, u: Json, childOf?: string): void {
    if (u.sessionUpdate === 'config_option_update') return this.#o.options.read(u);
    const helper = obj(obj(u._meta)[CHILD_SESSION]).id;
    if (!childOf && str(helper)) return this.child({ rootSessionId: sessionId, childSessionId: helper, update: u });
    // Loading a saved conversation repeats all of it. Only what is said during a turn is new.
    if (!this.active || (!childOf && sessionId !== this.ref.nativeId)) return;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': return this.#text('message', u);
      case 'agent_thought_chunk': return this.#text('thought', u);
      case 'tool_call': case 'tool_call_update': return this.#tool(u, childOf);
      case 'plan': return this.emit({ type: 'plan.updated', steps: list(u.entries).map((e) => ({ text: String(e.content ?? ''), status: e.status === 'completed' ? 'done' : e.status === 'in_progress' ? 'active' : 'pending' })) });
      case 'session_info_update': if (obj(u._meta)[RETRY]) this.emit({ type: 'notice', level: 'info', code: 'retrying', message: `${this.label} is busy. Trying again.` }); return;
      case 'usage_update': {
        const size = count(u.size), cost = obj(u.cost);
        if (count(u.used)) this.emit({ type: 'context', usedTokens: count(u.used), ...(size ? { windowTokens: size } : {}) });
        if (typeof cost.amount === 'number' && cost.currency === 'USD') this.#cost = cost.amount;
        return;
      }
    }
  }
  /** Work by an agent that this agent started. Its tools are shown; its words are for the one that started it. */
  child(p: Json): void {
    const id = str(p.childSessionId), u = obj(p.update);
    if (!id || p.rootSessionId !== this.ref.nativeId || (u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update')) return;
    const call = String(u.toolCallId);
    this.update(null, { ...u, toolCallId: call.startsWith(`${id}:`) ? call : `${id}:${call}` }, id);
  }

  #text(kind: 'message' | 'thought', u: Json): void {
    const text = str(obj(u.content).text), from = str(u.messageId);
    if (!text) return;
    if (this.#open && (this.#open.kind !== kind || (from && this.#open.from && from !== this.#open.from))) this.#closeText();
    this.#open ??= { kind, id: `${kind}-${++this.#n}`, from, text: '' };
    this.#open.text += text;
    if (kind === 'message') this.emit({ type: 'message.delta', id: this.#open.id, text });
  }
  /** The protocol has no end of a message. It is over when something else begins, or the turn is. */
  #closeText(): void {
    const open = this.#open;
    this.#open = null;
    if (!open?.text.trim()) return;
    if (open.kind === 'thought') return this.emit({ type: 'reasoning', id: open.id, text: open.text });
    this.#answer = open.text;
    this.emit({ type: 'message.completed', id: open.id, text: open.text });
  }

  #see(news: Json, childOf?: string): Call {
    const id = String(news.toolCallId), had = this.#calls.get(id), raw = merge(had, news), servers = this.#o.spec.mcpServers.map((s) => s.name);
    const call: Call = { state: 'waiting', shown: 0, ...(childOf ? { childOf } : {}), ...had, raw, tool: toTool(raw, { cwd: this.ref.cwd, servers }) };
    this.#calls.set(id, call);
    return call;
  }
  #begin(call: Call): void {
    if (call.state !== 'waiting') return;
    call.state = 'open';
    if (!call.childOf) this.#closeText();
    const { id, kind, name, title, input } = call.tool;
    this.startTool({ id, kind, name, title, ...(input === undefined ? {} : { input }), ...(call.childOf ? { childOf: call.childOf } : {}) });
  }
  #end(call: Call, status: 'ok' | 'failed' | 'denied' | 'cancelled', output: string): void {
    call.state = 'over';
    const files = status === 'ok' ? filesOf(call.tool, call.raw, this.ref.cwd) : undefined, { exitCode } = call.tool;
    this.endTool({ id: call.tool.id, status, ...(output ? { output: clip(output, OUTPUT_MAX) } : {}), ...(exitCode === undefined ? {} : { exitCode }), ...(files?.length ? { files } : {}), ...(call.childOf ? { childOf: call.childOf } : {}) });
  }
  #tool(u: Json, childOf?: string): void {
    const call = this.#see(u, childOf), { status } = call.raw, { text, exitCode, id, input } = call.tool;
    if (call.state === 'over') return;
    // A call is often announced before what it will do is known. It is shown once there is something to show.
    if (status === 'pending' && !Object.keys(obj(input)).length) return;
    this.#begin(call);
    if (status === 'completed' || status === 'failed' || status === 'cancelled') {
      // An engine that is told to stop reports its tools as failed. They were cut short, which is something else.
      const cut = status === 'cancelled' || (status === 'failed' && this.stopping);
      return this.#end(call, cut ? 'cancelled' : status === 'failed' || exitCode ? 'failed' : 'ok', text);
    }
    if (text.length > call.shown && text.length <= OUTPUT_MAX) {
      this.emit({ type: 'tool.output', id, chunk: text.slice(call.shown), ...(call.childOf ? { childOf: call.childOf } : {}) });
      call.shown = text.length;
    }
  }

  // ---- what it used

  protected override beforeFinish(): void { this.#closeText(); this.#report(); }
  #report(): void {
    const t = this.#tokens, total = this.#cost, id = this.ref.nativeId;
    this.#tokens = null;
    this.#cost = null;
    let usd = 0;
    if (total !== null) {
      // After a restart the first total also holds what earlier turns cost, and nobody knows how much that was. So it isn't counted again.
      const before = this.#o.costs.get(id) ?? (this.#o.spec.resume ? total : 0);
      usd = Math.max(0, total - before);
      this.#o.costs.set(id, total);
    }
    if (!t && !usd) return;
    const input = count(t?.inputTokens), output = count(t?.outputTokens), cacheRead = count(t?.cachedReadTokens), cacheWrite = count(t?.cachedWriteTokens), reasoning = count(t?.thoughtTokens);
    // Engines disagree about whether cached and reasoning tokens are part of the figures. Their own total shows which it is.
    const inside = count(t?.totalTokens) === input + output;
    this.emit({ type: 'usage', usage: {
      ...tokens(this.#o.options.model, 'turn', { input, output: inside ? output : output + reasoning, cacheRead, cacheWrite, reasoning }, inside ? 'inside' : 'apart'),
      ...(usd ? { cost: { usd, basis: 'client-estimate' } } : {}),
    } });
  }

  /** A line that could not be read. Reachable from the wire, which is made before this is. */
  bad(why: 'malformed' | 'too-long'): void { this.badLine(why); }
  notice(code: string, message: string): void { this.emit({ type: 'notice', level: 'warning', code, message }); }
}
