import type { McpServerSpec } from '@crewline/protocol';
import { list, obj, str } from '../shared/index.ts';

export interface ToolReply { text: string; isError: boolean }
export interface ToolClient { call(tool: string, input: unknown, signal: AbortSignal): Promise<ToolReply>; close(): Promise<void> }

const VERSION = '2025-06-18';

/** Just enough of the Model Context Protocol over HTTP to call Crewline's own tools. Connects on the first call. */
export function connectTools(server: Extract<McpServerSpec, { type: 'http' }>): ToolClient {
  let id = 0, session: string | null = null, version = VERSION, ready: Promise<void> | null = null;

  const send = async (message: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> => {
    const response = await fetch(server.url, {
      method: 'POST', signal, redirect: 'error',
      headers: { ...server.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        ...(session ? { 'mcp-session-id': session } : {}), ...(ready ? { 'mcp-protocol-version': version } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    });
    session = response.headers.get('mcp-session-id') ?? session;
    const body = await response.text();
    if (!response.ok) throw new Error(`Crewline's tools answered ${response.status}. ${body.slice(0, 200)}`.trim());
    if (message.id === undefined) return {};
    const answer = messages(body, response.headers.get('content-type') ?? '').find((m) => m.id === message.id);
    if (!answer) throw new Error("Crewline's tools gave no answer.");
    if (answer.error) throw new Error(str(obj(answer.error).message) ?? "Crewline's tools refused the call.");
    return obj(answer.result);
  };

  const connect = async (signal: AbortSignal): Promise<void> => {
    const hello = await send({ id: ++id, method: 'initialize', params: { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'crewline-demo', version: '2' } } }, signal);
    version = str(hello.protocolVersion) ?? VERSION;
    await send({ method: 'notifications/initialized' }, signal);
  };

  return {
    async call(tool, input, signal) {
      ready ??= connect(signal);
      try { await ready; } catch (err) { ready = null; throw err; }
      const result = await send({ id: ++id, method: 'tools/call', params: { name: tool, arguments: input } }, signal);
      return { text: list(result.content).map((c) => str(c.text) ?? '').join('\n'), isError: result.isError === true };
    },
    async close() {
      if (!session) return;
      await fetch(server.url, { method: 'DELETE', headers: { ...server.headers, 'mcp-session-id': session }, signal: AbortSignal.timeout(1000) }).then((r) => r.body?.cancel()).catch(() => {});
    },
  };
}

/** The answer comes either as plain JSON or as a short event stream. */
function messages(body: string, type: string): Record<string, unknown>[] {
  const texts = type.includes('text/event-stream')
    ? body.split(/\r?\n\r?\n/).map((block) => block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')).filter(Boolean)
    : [body];
  return texts.flatMap((text) => { const value: unknown = JSON.parse(text); return Array.isArray(value) ? value.map(obj) : [obj(value)]; });
}
