import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { AGENT_TOOLS } from '@crewline/protocol/agent-tools';
import type { McpServerSpec, Run } from '@crewline/protocol';
import type { AgentDoor, Services } from '../ports.ts';
import { engineRow } from './rows.ts';

export interface Door extends AgentDoor {
  /** Answers one request to the agents' address. Stateless: every request carries the run's own token. */
  handleAgentMcp(request: Request): Promise<Response>;
}
type Key = Pick<Run, 'epoch' | 'kind'> & { runId: string };
interface Call { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'], MAX = 2 * 1024 * 1024;
const hash = (token: string): string => createHash('sha256').update(token).digest('hex');
const BRIDGE = fileURLToPath(new URL('./bridge.mjs', import.meta.url));

/** `url` is the address agents reach, for example http://127.0.0.1:4700/agent/mcp. It's read late, because the port may not be known yet. */
export function createDoor(services: Pick<Services, 'store' | 'engines' | 'supervisor' | 'config'>, o: { url: () => string; bridge?: string }): Door {
  /** Kept in memory only, and only as hashes: a token means nothing after its run, or after a restart. */
  const keys = new Map<string, Key>();
  return {
    issue(run) {
      const token = `crewrun_${randomBytes(32).toString('base64url')}`, id = hash(token), url = o.url();
      keys.set(id, { runId: run.id, epoch: run.epoch, kind: run.kind });
      const can = engineRow(services.store, run.engine)?.probe?.capabilities.mcp;
      const mcp: McpServerSpec = can && !can.http && can.stdio
        ? { name: 'crewline', type: 'stdio', command: process.execPath, args: [o.bridge ?? BRIDGE], env: { CREWLINE_URL: url, CREWLINE_TOKEN: token } }
        : { name: 'crewline', type: 'http', url, headers: { Authorization: `Bearer ${token}` } };
      return { mcp: [mcp], revoke: () => { keys.delete(id); } };
    },
    async handleAgentMcp(request) {
      const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1], key = token && keys.get(hash(token));
      if (!key) return Response.json({ error: 'This token is not valid, or its run is over.' }, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
      // There is no stream to open and no session to end.
      if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
      if (Number(request.headers.get('content-length')) > MAX) return fail(null, -32600, 'That is too large.', 413);
      const body = await request.text();
      if (body.length > MAX) return fail(null, -32600, 'That is too large.', 413);
      let said: unknown;
      try { said = JSON.parse(body); } catch { return fail(null, -32700, 'That is not valid JSON.', 400); }
      const calls = (Array.isArray(said) ? said : [said]) as Call[];
      if (calls.length > 50) return fail(null, -32600, 'That is too many calls at once.', 413);
      const answers = (await Promise.all(calls.map((c) => answer(services, key, c)))).filter((a) => a !== null);
      return answers.length ? Response.json(Array.isArray(said) ? answers : answers[0]) : new Response(null, { status: 202 });
    },
  };
}
const fail = (id: Call['id'] | null, code: number, message: string, status = 200): Response => Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { status });

async function answer(services: Pick<Services, 'supervisor' | 'config'>, key: Key, c: Call): Promise<unknown> {
  if (!c || typeof c !== 'object' || typeof c.method !== 'string') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'That is not a request.' } };
  if (c.id === undefined) return null;
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: c.id, result }), no = (code: number, message: string) => ({ jsonrpc: '2.0', id: c.id, error: { code, message } });
  switch (c.method) {
    case 'initialize': {
      const wants = String(c.params?.protocolVersion ?? '');
      return ok({ protocolVersion: VERSIONS.includes(wants) ? wants : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'crewline', version: services.config.version }, instructions: 'Call get_brief if you lose track of what to do. Your work only counts once you hand it in with the tool for it.' });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: toolsFor(key.kind) });
    case 'tools/call': {
      const name = String(c.params?.name ?? '');
      if (!toolsFor(key.kind).some((t) => t.name === name)) return no(-32602, `There is no tool called ${name.slice(0, 60)}.`);
      const r = await services.supervisor.agentCall(key.runId, key.epoch, name, c.params?.arguments ?? {});
      return ok({ content: [{ type: 'text', text: r.text }, ...(r.images ?? []).map((i) => ({ type: 'image', data: i.data, mimeType: i.mime }))], ...(r.isError ? { isError: true } : {}) });
    }
    default: return no(-32601, `Crewline doesn't know ${c.method.slice(0, 60)}.`);
  }
}

const cache = new Map<Run['kind'], { name: string; description: string; inputSchema: unknown }[]>();
/** Only the tools for this kind of run are shown, so a reviewer never sees one for handing in work. */
export function toolsFor(kind: Run['kind']): { name: string; description: string; inputSchema: unknown }[] {
  let tools = cache.get(kind);
  if (!tools) cache.set(kind, (tools = Object.entries(AGENT_TOOLS).filter(([, t]) => (t.kinds as readonly string[]).includes(kind)).map(([name, t]) => {
    const { $schema: _, ...inputSchema } = z.toJSONSchema(t.input, { io: 'input' });
    return { name, description: t.about, inputSchema };
  })));
  return tools;
}
