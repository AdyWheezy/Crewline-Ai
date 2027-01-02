import { randomUUID } from 'node:crypto';
import type { AgentProcess, Capabilities, Host, PromptPart, SessionRef, TokenUsage, TurnOutcome } from '@crewline/protocol';
import { failed } from '../shared/failure.ts';
import { SESSION_GONE, WireSession } from '../shared/session.ts';
import { clip, list, obj, str } from '../shared/text.ts';
import { count, isoTime, tokens, type RawTokens } from '../shared/usage.ts';
import { Wire } from '../shared/wire.ts';
import { SERVER, TOOL, type Ask, type Verdict } from './approvals.ts';
import { NO_SESSION, outcomeOf } from './failure.ts';
import { changedFiles, describe, resultText, toRequest } from './tools.ts';

type Json = Record<string, unknown>;
const OUTPUT_MAX = 100_000;
const LIMITS: Record<string, string> = { five_hour: '5-hour', seven_day: 'Weekly', seven_day_opus: 'Weekly (Opus)', seven_day_sonnet: 'Weekly (Sonnet)', overage: 'Extra usage' };

export class ClaudeSession extends WireSession {
  readonly ref: SessionRef;
  readonly capabilities: Capabilities;
  protected readonly wire: Wire;
  readonly #servers: string[];
  readonly #cleanUp: () => Promise<void>;
  #announced = false;
  #lastError: string | undefined;
  #retryAt: string | undefined;
  /** Text blocks that were streamed and not yet sent whole, oldest first. */
  #open: string[] = [];
  #message = '';
  #calls = new Map<string, { tool: string; input: Json }>();
  #denied = new Set<string>();
  #remembered = new Set<string>();
  #steers = new Set<string>();
  /** Tokens per reply since the last total. Only used if the program dies before it gives one. */
  #uncounted = new Map<string, { model: string; raw: RawTokens }>();

  constructor(opts: { proc: AgentProcess; ref: SessionRef; host: Host; capabilities: Capabilities; label: string; servers: string[]; cleanUp(): Promise<void>; stopMs?: number }) {
    super(opts.label, opts.host, opts.stopMs);
    this.ref = opts.ref;
    this.capabilities = opts.capabilities;
    this.#servers = opts.servers;
    this.#cleanUp = opts.cleanUp;
    this.wire = new Wire(opts.proc, { message: (m) => this.#read(m), bad: (why) => this.badLine(why) });
    this.watch();
  }

  // ---- what Crewline says

  protected begin(input: PromptPart[]): void {
    this.#lastError = undefined;
    this.#open = [];
    this.#steers.clear();
    this.#calls.clear();
    this.#denied.clear();
    this.#say(input, randomUUID());
  }

  /** Read in the same turn, as soon as the tool that is running has finished. */
  async steer(input: PromptPart[]): Promise<void> {
    if (!this.active || this.stopping) throw new Error('Nothing is running, so there is nobody to tell.');
    const uuid = randomUUID();
    this.#steers.add(uuid);
    this.#say(input, uuid, 'next');
  }

  #say(input: PromptPart[], uuid: string, priority?: 'next'): void {
    const content = input.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }));
    // client_composed: a message that starts with "/" or has an "@" in it is only text, never a command or a file.
    this.wire.send({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null, client_composed: true, ...(priority ? { priority } : {}) });
  }

  protected interrupt(): void {
    this.wire.send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt', cancel_queued: true } });
  }

  async answer(ask: Ask, gone: AbortSignal): Promise<Verdict> {
    if (ask.toolName === TOOL) return { behavior: 'deny', message: 'That tool is not for you to call.' };
    if (!this.active || this.stopping) return { behavior: 'deny', message: 'The work was stopped.' };
    const key = JSON.stringify([ask.toolName, ask.input]);
    if (this.#remembered.has(key)) return { behavior: 'allow' };
    const answer = await this.decide(toRequest(randomUUID(), ask.toolName, ask.input, this.ref.cwd, ask.toolUseId, this.#servers), gone);
    if (answer.allow) {
      if (answer.remember) this.#remembered.add(key);
      return { behavior: 'allow' };
    }
    if (ask.toolUseId) this.#denied.add(ask.toolUseId);
    if (answer.stop) setImmediate(() => this.stop());
    return { behavior: 'deny', message: answer.reason };
  }

  override async close(): Promise<void> { await super.close(); await this.#cleanUp(); }

  // ---- what Claude says

  #read(m: Json): void {
    switch (m.type) {
      case 'system': return this.#system(m);
      case 'stream_event': return this.#stream(obj(m.event));
      case 'assistant': return this.#reply(m);
      case 'user': return this.#results(m);
      case 'rate_limit_event': return this.#limit(obj(m.rate_limit_info));
      case 'result': return this.#result(m);
    }
  }

  #system(m: Json): void {
    if (m.subtype === 'init') {
      if (this.#announced) return;
      this.#announced = true;
      this.emit({ type: 'session.started', ref: this.ref, model: str(m.model), version: str(m.claude_code_version) });
      const seen = new Map(list(m.mcp_servers).map((s) => [s.name, s.status]));
      for (const name of [SERVER, ...this.#servers]) {
        const status = seen.get(name);
        if (status !== 'connected' && status !== 'pending') this.emit({ type: 'notice', level: 'warning', code: 'mcp-unavailable', message: name === SERVER ? 'Claude could not reach Crewline to ask for permission.' : `Claude could not reach its "${name}" tools.` });
      }
    } else if (m.subtype === 'api_retry') {
      const seconds = Math.max(1, Math.round(count(m.retry_delay_ms) / 1000));
      this.emit({ type: 'notice', level: 'info', code: 'retrying', message: `${this.label} is busy. Trying again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.` });
    } else if (m.subtype === 'compact_boundary') {
      this.emit({ type: 'notice', level: 'info', code: 'compacted', message: 'The conversation was shortened to make room.' });
    }
  }

  #stream(event: Json): void {
    if (event.type === 'message_start') this.#message = str(obj(event.message).id) ?? randomUUID();
    const id = `${this.#message}:${String(event.index)}`;
    if (event.type === 'content_block_start' && obj(event.content_block).type === 'text') this.#open.push(id);
    const text = event.type === 'content_block_delta' && obj(event.delta).type === 'text_delta' ? str(obj(event.delta).text) : undefined;
    if (text) this.emit({ type: 'message.delta', id, text });
  }

  #reply(m: Json): void {
    const message = obj(m.message), childOf = str(m.parent_tool_use_id), model = str(message.model) ?? null;
    const child = childOf ? { childOf } : {};
    const error = str(m.error);
    if (error) { this.#lastError = error; return; }
    for (const block of list(message.content)) {
      if (block.type === 'text' && str(block.text)?.trim()) {
        this.emit({ type: 'message.completed', id: (childOf ? undefined : this.#open.shift()) ?? randomUUID(), text: String(block.text), ...child });
      } else if (block.type === 'thinking' && str(block.thinking)?.trim()) {
        this.emit({ type: 'reasoning', id: randomUUID(), text: String(block.thinking), ...child });
      } else if (block.type === 'tool_use' && str(block.id) && str(block.name)) {
        const tool = String(block.name), input = obj(block.input), { kind, name, title } = describe(tool, input, this.ref.cwd, this.#servers);
        this.#calls.set(String(block.id), { tool, input });
        this.startTool({ id: String(block.id), kind, name, title, input, ...child });
      }
    }
    if (childOf || !model || model.startsWith('<')) return;
    const u = obj(message.usage), id = str(message.id);
    if (!id || !Object.keys(u).length) return;
    // One reply comes as several messages with the same id and the same numbers, so it is keyed, never added.
    const raw = { input: u.input_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens, output: u.output_tokens };
    if (!this.#uncounted.has(id)) this.emit({ type: 'context', usedTokens: count(raw.input) + count(raw.cacheRead) + count(raw.cacheWrite) + count(raw.output) });
    this.#uncounted.set(id, { model, raw });
  }

  #results(m: Json): void {
    const childOf = str(m.parent_tool_use_id);
    for (const block of list(obj(m.message).content)) {
      const id = str(block.tool_use_id);
      if (block.type !== 'tool_result' || !id) continue;
      const call = this.#calls.get(id), text = resultText(block.content), bad = block.is_error === true;
      const exit = call && describe(call.tool, call.input, this.ref.cwd).kind === 'execute' ? (bad ? text.match(/^Exit code (\d+)/)?.[1] : '0') : undefined;
      const files = call && !bad ? changedFiles(call.tool, call.input, m.tool_use_result, this.ref.cwd) : undefined;
      this.endTool({ id, status: this.#denied.has(id) ? 'denied' : bad ? 'failed' : 'ok', output: clip(text, OUTPUT_MAX), ...(exit ? { exitCode: Number(exit) } : {}), ...(files ? { files } : {}), ...(childOf ? { childOf } : {}) });
    }
  }

  #limit(info: Json): void {
    const kind = str(info.rateLimitType), used = typeof info.utilization === 'number' ? (info.utilization > 1 ? info.utilization / 100 : info.utilization) : undefined;
    const resetsAt = isoTime(info.resetsAt), status = info.status === 'rejected' ? 'reached' : info.status === 'allowed_warning' ? 'warning' : 'ok';
    if (status === 'reached') this.#retryAt = resetsAt;
    this.emit({ type: 'limit', name: kind ? LIMITS[kind] ?? kind.replaceAll('_', ' ') : 'Plan', status, ...(used === undefined ? {} : { usedFraction: used }), ...(resetsAt ? { resetsAt } : {}) });
  }

  #result(m: Json): void {
    for (const usage of totals(obj(m.modelUsage))) this.emit({ type: 'usage', usage });
    // A crash can end in a result with every count at zero. Then the replies are the better source.
    if (Object.keys(obj(m.modelUsage)).length) this.#uncounted.clear();
    const answered = m.user_message_uuids;
    if (Array.isArray(answered)) for (const id of answered) this.#steers.delete(String(id));
    // A note that arrived too late for this turn starts another by itself. To the reader it is still the same one.
    if (Array.isArray(answered) && this.#steers.size && !this.stopping && m.is_error !== true) return;
    const errors = Array.isArray(m.errors) ? m.errors.join(' ') : '';
    this.finish(NO_SESSION.test(errors) ? this.#gone() : outcomeOf(m, this.#lastError, this.label, this.#retryAt));
  }

  protected override explainExit(): TurnOutcome { return NO_SESSION.test(this.wire.stderr()) ? this.#gone() : super.explainExit(); }

  #gone(): TurnOutcome {
    this.emit({ type: 'notice', level: 'warning', code: SESSION_GONE, message: 'The saved conversation is no longer there.' });
    return failed('unknown', this.label, 'The saved conversation is no longer there.');
  }

  protected override beforeFinish(): void {
    const byModel = new Map<string, TokenUsage>();
    for (const { model, raw } of this.#uncounted.values()) {
      const one = tokens(model, 'turn', raw, 'apart'), sum = byModel.get(model);
      byModel.set(model, sum ? { ...sum, input: sum.input + one.input, cacheRead: sum.cacheRead + one.cacheRead, cacheWrite: sum.cacheWrite + one.cacheWrite, output: sum.output + one.output } : one);
    }
    this.#uncounted.clear();
    for (const usage of byModel.values()) this.emit({ type: 'usage', usage });
  }
}

/** The session's running total for each model, helpers and earlier runs included. The cost is the program's own estimate. */
function totals(models: Json): TokenUsage[] {
  return Object.entries(models).map(([model, v]) => {
    const u = obj(v);
    const usage = tokens(model, 'cumulative', { input: u.inputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens, output: u.outputTokens, reasoning: u.thinkingTokens }, 'apart');
    return typeof u.costUSD === 'number' ? { ...usage, cost: { usd: u.costUSD, basis: 'client-estimate' as const } } : usage;
  });
}
