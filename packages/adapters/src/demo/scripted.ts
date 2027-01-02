import { randomUUID } from 'node:crypto';
import type { AgentProvider, AgentSession, Capabilities, EngineId, SessionSpec, Host, TurnOutcome } from '@crewline/protocol';
import { failed, onAbort, Turn, wait } from '../shared/index.ts';
import { connectTools } from './mcp.ts';
import type { ToolReply } from './mcp.ts';
import { httpTools, Stage, Stopped } from './stage.ts';

/** Text it returns is its last word. Nothing means done. Throwing means it crashed. */
export type Script = (agent: Stage) => Promise<TurnOutcome | string | void>;

export interface ScriptedOptions {
  label?: string; tier?: AgentProvider['tier']; setup?: AgentProvider['setup'];
  /** 1 is pleasant to watch, 4 is four times as fast, 0 never waits. */
  speed?: number;
  capabilities?: Partial<Capabilities>;
  /** Answers tool calls directly, for tests that have no HTTP endpoint. */
  call?: (spec: SessionSpec, tool: string, input: unknown) => Promise<ToolReply> | ToolReply;
  /** Keeps going when asked to stop, until the session is closed. */
  ignoresStop?: boolean;
}

export const SCRIPTED_CAPABILITIES: Capabilities = {
  resume: 'yes', approvals: 'interactive', systemPrompt: 'append', mcp: { stdio: false, http: true }, models: 'fixed',
  steer: true, usage: 'none', cost: 'none', readOnly: 'enforced', ignoresRepoConfig: 'yes',
};

/** An engine that does exactly what a script says, through the same contract as every other engine. */
export function createScriptedProvider(id: EngineId, script: Script, opts: ScriptedOptions = {}): AgentProvider {
  const label = opts.label ?? 'Scripted agent';
  const capabilities: Capabilities = { ...SCRIPTED_CAPABILITIES, ...opts.capabilities };
  return {
    id, label, tier: opts.tier ?? 'demo',
    setup: opts.setup ?? { install: '', docs: '' },
    async probe() { return { installed: true, version: '2', versionOk: true, auth: 'local', capabilities, models: [], problems: [] }; },
    async open(spec, host, signal) { signal.throwIfAborted(); return open(id, label, script, opts, capabilities, spec, host, signal); },
  };
}

function open(id: EngineId, label: string, script: Script, opts: ScriptedOptions, capabilities: Capabilities, spec: SessionSpec, host: Host, opened: AbortSignal): AgentSession {
  const mine = spec.resume?.engine === id && spec.resume.cwd === spec.cwd && capabilities.resume !== 'no';
  const ref = mine ? spec.resume! : { engine: id, nativeId: `script-${randomUUID()}`, cwd: spec.cwd };
  const server = httpTools(spec.mcpServers);
  const direct = opts.call;
  const tools = direct ? { call: async (tool: string, input: unknown) => direct(spec, tool, input), close: async () => {} } : server ? connectTools(server) : null;
  const closing = new AbortController(), notes: string[] = [];
  let turns = 0, current: { turn: Turn; ran: Promise<void> } | null = null;

  const close = async (): Promise<void> => {
    closing.abort();
    current?.turn.finish({ status: 'stopped' });
    if (current) await Promise.race([current.ran, wait(2000)]);
    await tools?.close();
  };
  onAbort(opened, () => { void close(); });

  return {
    ref, capabilities,
    prompt(input, signal) {
      if (current && !current.turn.done) throw new Error(`${label} is still busy with the last turn.`);
      const stop = new AbortController();
      const turn = new Turn(() => { stop.abort(); turn.finish({ status: 'stopped' }); });
      const ends = [onAbort(closing.signal, () => stop.abort()), ...(opts.ignoresStop ? [] : [onAbort(signal, () => { stop.abort(); turn.finish({ status: 'stopped' }); })])];
      if (++turns === 1) turn.push({ type: 'session.started', ref });
      const prompt = input.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n\n');
      const stage = new Stage({ spec, prompt, turn: turns, signal: stop.signal, notes, host, out: turn, tools, speed: opts.speed ?? 0 });
      const ran = Promise.resolve().then(async () => {
        try {
          if (stop.signal.aborted) return;
          const end = await script(stage);
          if (typeof end === 'string') await stage.say(end);
          turn.finish(typeof end === 'object' ? end : { status: 'done', text: typeof end === 'string' ? end : '' });
        } catch (err) {
          const stopped = err instanceof Stopped || stop.signal.aborted;
          turn.finish(stopped ? { status: 'stopped' } : failed('crashed', label, err instanceof Error ? err.message : String(err)));
        } finally { turn.finish({ status: 'stopped' }); for (const end of ends) end(); }
      });
      current = { turn, ran };
      return turn;
    },
    ...(capabilities.steer ? { async steer(input) {
      if (!current || current.turn.done) throw new Error(`${label} isn't working on anything right now.`);
      for (const part of input) if (part.type === 'text') notes.push(part.text);
    } } : {}),
    close,
  };
}
