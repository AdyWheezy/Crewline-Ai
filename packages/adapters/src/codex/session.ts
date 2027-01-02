import type { Capabilities, Host, PermissionAnswer, PermissionRequest, PromptPart, SessionRef, SessionSpec, TurnOutcome } from '@crewline/protocol';
import { failed } from '../shared/failure.ts';
import { SESSION_GONE, WireSession } from '../shared/session.ts';
import { clip, list, obj, oneLine, shortPath, str } from '../shared/text.ts';
import { count, isoTime } from '../shared/usage.ts';
import type { Wire } from '../shared/wire.ts';
import { codeOf, outcomeOf } from './failure.ts';
import { changes, outputOf, statusOf, toTool } from './items.ts';
import { RpcError, type Rpc, type RpcId } from './rpc.ts';
import { Meter } from './usage.ts';

type Json = Record<string, unknown>;
const OUTPUT_MAX = 100_000;

export class CodexSession extends WireSession {
  ref: SessionRef;
  readonly capabilities: Capabilities;
  protected readonly wire: Wire;
  readonly #rpc: Rpc;
  readonly #spec: SessionSpec;
  readonly #servers: string[];
  readonly #meter = new Meter();
  readonly #version: string | undefined;
  /** Set when nothing can run: every prompt then ends with this. */
  blocked: { outcome: TurnOutcome; gone?: boolean } | null = null;
  model: string | null = null;
  #announced = false;
  #turnId: string | null = null;
  #answer = '';
  #retryAt: string | undefined;
  #items = new Map<string, Json>();
  /** Helper threads, and the tool call that started each. */
  #helpers = new Map<string, string>();
  #asking = new Map<RpcId, AbortController>();

  constructor(opts: { rpc: Rpc; spec: SessionSpec; ref: SessionRef; host: Host; capabilities: Capabilities; label: string; version?: string; stopMs?: number }) {
    super(opts.label, opts.host, opts.stopMs);
    this.#rpc = opts.rpc;
    this.wire = opts.rpc.wire;
    this.#spec = opts.spec;
    this.#servers = opts.spec.mcpServers.map((s) => s.name);
    this.ref = opts.ref;
    this.capabilities = opts.capabilities;
    this.#version = opts.version;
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
      this.emit({ type: 'session.started', ref: this.ref, ...(this.model ? { model: this.model } : {}), ...(this.#version ? { version: this.#version } : {}) });
    }
    this.#turnId = null;
    this.#answer = '';
    this.#items.clear();
    try {
      const started = await this.#rpc.call('turn/start', { threadId: this.ref.nativeId, input: input.map(toInput), ...(this.#spec.effort ? { effort: this.#spec.effort } : {}) });
      this.#turnId ??= str(obj(started.turn).id) ?? null;
      if (this.stopping) this.interrupt();
    } catch (err) {
      if (this.wire.exit || this.stopping) return;
      const message = err instanceof Error ? err.message : String(err);
      this.finish(failed(codeOf(err instanceof RpcError ? obj(err.info).codexErrorInfo ?? err.info : null, message), this.label, message));
    }
  }

  async steer(input: PromptPart[]): Promise<void> {
    if (!this.active || this.stopping || !this.#turnId) throw new Error('Nothing is running, so there is nobody to tell.');
    await this.#rpc.call('turn/steer', { threadId: this.ref.nativeId, expectedTurnId: this.#turnId, input: input.map(toInput) }, 15_000);
  }

  protected interrupt(): void {
    // Without a turn id there is nothing to name yet: begin() comes back here as soon as there is.
    if (this.#turnId) this.#rpc.call('turn/interrupt', { threadId: this.ref.nativeId, turnId: this.#turnId }).catch(() => {});
  }

  // ---- what Codex asks

  request(method: string, p: Json, id: RpcId): Promise<unknown> | undefined {
    const item = this.#items.get(String(p.itemId)) ?? {};
    const base = { id: String(id), toolId: str(p.itemId) };
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const network = obj(p.networkApprovalContext), host = str(network.host);
        const command = str(p.command) ?? str(item.command) ?? '';
        const ask: PermissionRequest = host
          ? { ...base, kind: 'fetch', title: `Connect to ${host}`, url: `${str(network.protocol) ?? 'https'}://${host}`, ...(command ? { command } : {}) }
          : { ...base, kind: 'execute', title: oneLine(command) || 'Run a command', command, input: { command, cwd: p.cwd, reason: p.reason } };
        return this.#ask(id, ask).then((a) => ({ decision: decision(a) }));
      }
      case 'item/fileChange/requestApproval': {
        const files = changes(item, this.ref.cwd), root = str(p.grantRoot);
        const paths = files.map((f) => f.path);
        if (root) paths.push(shortPath(this.ref.cwd, root));
        const ask: PermissionRequest = { ...base, kind: 'edit', title: oneLine(`Edit ${paths.join(', ') || 'files'}`), paths, diff: files.map((f) => f.diff).filter(Boolean).join('\n'), input: { reason: p.reason } };
        return this.#ask(id, ask).then((a) => ({ decision: decision(a) }));
      }
      case 'item/permissions/requestApproval': {
        const wanted = obj(p.permissions), reason = str(p.reason);
        const ask: PermissionRequest = { ...base, kind: 'other', title: reason ? oneLine(`More access: ${reason}`) : 'More access', input: wanted };
        return this.#ask(id, ask).then((a) => (a.allow ? { permissions: wanted, scope: a.remember ? 'session' : 'turn' } : { permissions: {} }));
      }
      case 'mcpServer/elicitation/request': {
        // A plain yes or no is a permission. A form needs answers nobody here can give.
        const needs = obj(p.requestedSchema).required, server = str(p.serverName);
        if (p.mode !== 'form' || (Array.isArray(needs) && needs.length)) return Promise.resolve({ action: 'decline' });
        const ask: PermissionRequest = { ...base, kind: 'mcp', title: oneLine(`${server && this.#servers.includes(server) ? server : `Tool from ${server ?? 'an unknown server'}`}: ${str(p.message) ?? 'Go ahead?'}`), input: p._meta };
        return this.#ask(id, ask).then((a) => (a.allow ? { action: 'accept', content: {} } : { action: 'decline' }));
      }
      // Agents ask people through Crewline's own tool, so this gets no answers and the agent carries on.
      case 'item/tool/requestUserInput': return Promise.resolve({ answers: {} });
      default: return undefined;
    }
  }

  async #ask(id: RpcId, request: PermissionRequest): Promise<PermissionAnswer> {
    if (!this.active || this.stopping) return { allow: false, reason: 'The work was stopped.' };
    const settled = new AbortController();
    this.#asking.set(id, settled);
    try {
      const answer = await this.decide(request, settled.signal);
      if (!answer.allow && answer.stop) setImmediate(() => this.stop());
      // Codex takes only yes or no, so the reason goes in as a note of its own.
      else if (!answer.allow && this.active && !this.stopping) setImmediate(() => { this.steer([{ type: 'text', text: `That was refused: ${answer.reason}` }]).catch(() => {}); });
      return answer;
    } finally { this.#asking.delete(id); }
  }

  // ---- what Codex says

  notice(method: string, p: Json): void {
    const thread = str(p.threadId), mine = !thread || thread === this.ref.nativeId;
    const childOf = mine ? undefined : this.#helpers.get(thread!) ?? thread;
    const child = childOf ? { childOf } : {};
    switch (method) {
      case 'turn/started': if (mine && this.active) this.#turnId ??= str(obj(p.turn).id) ?? null; return;
      case 'item/started': return this.#started(obj(p.item), childOf);
      case 'item/completed': return this.#completed(obj(p.item), childOf);
      case 'item/agentMessage/delta': return this.emit({ type: 'message.delta', id: String(p.itemId), text: String(p.delta ?? ''), ...child });
      case 'item/commandExecution/outputDelta': return this.emit({ type: 'tool.output', id: String(p.itemId), chunk: String(p.delta ?? ''), ...child });
      case 'turn/plan/updated':
        return this.emit({ type: 'plan.updated', steps: list(p.plan).map((s) => ({ text: String(s.step), status: s.status === 'completed' ? 'done' : s.status === 'inProgress' ? 'active' : 'pending' })), ...child });
      case 'thread/tokenUsage/updated': return this.#usage(thread ?? this.ref.nativeId, mine, p, childOf);
      case 'account/rateLimits/updated': return this.limits(obj(p.rateLimits));
      case 'model/rerouted': {
        if (mine) this.model = str(p.toModel) ?? this.model;
        return this.emit({ type: 'notice', level: 'warning', code: 'model-changed', message: `${this.label} switched this to another model: ${String(p.toModel)}.`, ...child });
      }
      case 'serverRequest/resolved': this.#asking.get(p.requestId as RpcId)?.abort(); return;
      case 'mcpServer/startupStatus/updated':
        if (p.status === 'failed') this.emit({ type: 'notice', level: 'warning', code: 'mcp-unavailable', message: `${this.label} could not reach its "${String(p.name)}" tools.` });
        return;
      case 'error': if (p.willRetry === true && mine) this.emit({ type: 'notice', level: 'info', code: 'retrying', message: `${this.label} had trouble connecting. Trying again.` }); return;
      case 'turn/completed': {
        const turn = obj(p.turn);
        // A helper's turn, or the end of a turn that was already given up on, is not the end of this one.
        if (!mine || (this.#turnId && str(turn.id) && turn.id !== this.#turnId)) return;
        return this.finish(outcomeOf(turn, this.#answer, this.label, this.#retryAt));
      }
    }
  }

  #started(item: Json, childOf?: string): void {
    const id = str(item.id), tool = toTool(item, this.ref.cwd, this.#servers);
    if (!id) return;
    this.#items.set(id, item);
    if (item.type === 'collabAgentToolCall') this.#adopt(item, id);
    if (tool) this.startTool({ id, ...tool, ...(childOf ? { childOf } : {}) });
  }

  #completed(item: Json, childOf?: string): void {
    const id = str(item.id), child = childOf ? { childOf } : {};
    if (!id) return;
    if (item.type === 'agentMessage') {
      const text = str(item.text), final = item.phase === 'final_answer';
      if (!text) return;
      if (!childOf) this.#answer = text;
      return this.emit({ type: 'message.completed', id, text, ...(final ? { final } : {}), ...child });
    }
    if (item.type === 'reasoning') {
      const said = [item.summary, item.content].map((v) => (Array.isArray(v) ? v.filter((t) => typeof t === 'string').join('\n\n') : '')).find(Boolean);
      return void (said && this.emit({ type: 'reasoning', id, text: said, ...child }));
    }
    if (item.type === 'contextCompaction') return this.emit({ type: 'notice', level: 'info', code: 'compacted', message: 'The conversation was shortened to make room.', ...child });
    if (item.type === 'collabAgentToolCall') this.#adopt(item, id);
    // Some items are only ever announced when they are over.
    this.#started(item, childOf);
    const output = outputOf(item), files = item.type === 'fileChange' ? changes(item, this.ref.cwd) : undefined;
    this.endTool({ id, status: statusOf(item), ...(output === undefined ? {} : { output: clip(output, OUTPUT_MAX) }), ...(typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}), ...(files ? { files } : {}), ...child });
  }

  #adopt(item: Json, id: string): void {
    if (Array.isArray(item.receiverThreadIds)) for (const thread of item.receiverThreadIds) if (!this.#helpers.has(String(thread))) this.#helpers.set(String(thread), id);
  }

  #usage(thread: string, mine: boolean, p: Json, childOf?: string): void {
    const usage = obj(p.tokenUsage);
    // A resumed thread repeats its old total before any work is done.
    if (!this.active || (mine && str(p.turnId) && p.turnId !== this.#turnId)) return this.#meter.baseline(thread, usage);
    const spent = this.#meter.add(thread, this.model, usage);
    if (spent) this.emit({ type: 'usage', usage: spent, ...(childOf ? { childOf } : {}) });
    const last = obj(usage.last), window = count(usage.modelContextWindow);
    if (mine) this.emit({ type: 'context', usedTokens: count(last.inputTokens) + count(last.outputTokens), ...(window ? { windowTokens: window } : {}) });
  }

  limits(snapshot: Json): void {
    for (const w of [obj(snapshot.primary), obj(snapshot.secondary)]) {
      if (typeof w.usedPercent !== 'number') continue;
      const minutes = count(w.windowDurationMins), resetsAt = isoTime(w.resetsAt), used = w.usedPercent / 100;
      const status = used >= 1 ? 'reached' : used >= 0.8 ? 'warning' : 'ok';
      if (status === 'reached') this.#retryAt = resetsAt;
      this.emit({ type: 'limit', name: windowName(minutes), status, usedFraction: Math.min(1, used), ...(resetsAt ? { resetsAt } : {}) });
    }
  }

  /** A line that could not be read. Reachable from the wire, which is made before this is. */
  bad(why: 'malformed' | 'too-long'): void { this.badLine(why); }
}

const toInput = (p: PromptPart): Json => (p.type === 'text' ? { type: 'text', text: p.text, text_elements: [] } : { type: 'image', url: `data:${p.mime};base64,${p.data}` });
const decision = (a: PermissionAnswer): string => (a.allow ? (a.remember ? 'acceptForSession' : 'accept') : a.stop ? 'cancel' : 'decline');
function windowName(minutes: number): string {
  if (!minutes) return 'Plan';
  if (minutes >= 9000 && minutes <= 11_000) return 'Weekly';
  return minutes % 1440 === 0 ? `${minutes / 1440}-day` : `${Math.round(minutes / 60)}-hour`;
}
