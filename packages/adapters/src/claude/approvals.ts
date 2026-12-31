import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { obj, str } from '../shared/text.ts';

export const SERVER = 'crewline-approvals';
export const TOOL = `mcp__${SERVER}__decide`;

export interface Ask { toolName: string; input: Record<string, unknown>; toolUseId?: string }
export type Verdict = { behavior: 'allow' } | { behavior: 'deny'; message: string };
export interface Approvals { url: string; token: string; close(): Promise<void> }

/**
 * Claude Code asks for permission by calling an MCP tool named on its command line (--permission-prompt-tool). This is
 * that tool: a tiny MCP server on this computer only, for one session, behind a random token.
 */
export async function openApprovals(decide: (ask: Ask, signal: AbortSignal) => Promise<Verdict>): Promise<Approvals> {
  const token = randomBytes(24).toString('base64url');
  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
  });
  server.requestTimeout = 0;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!same(req.headers.authorization ?? '', `Bearer ${token}`)) return void res.writeHead(401).end();
    if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
    const message = obj(JSON.parse(await body(req)));
    const id = message.id, params = obj(message.params);
    if (id === undefined) return void res.writeHead(202).end();
    const reply = (result: unknown): void => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    switch (message.method) {
      case 'initialize':
        return reply({ protocolVersion: str(params.protocolVersion) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '1' } });
      case 'ping': return reply({});
      case 'tools/list':
        return reply({ tools: [{ name: 'decide', description: 'Answers permission requests. Not for you to call.', inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } }] });
      case 'tools/call': return answer(id, obj(params.arguments), res);
      default:
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } }));
    }
  }

  /** A person may take hours, so the answer is a stream that is kept warm until there is one. */
  async function answer(id: unknown, args: Record<string, unknown>, res: ServerResponse): Promise<void> {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(': waiting\n\n');
    const warm = setInterval(() => res.write(': waiting\n\n'), 15_000);
    try {
      const verdict = await decide({ toolName: str(args.tool_name) ?? '', input: obj(args.input), toolUseId: str(args.tool_use_id) }, gone.signal);
      const result = { content: [{ type: 'text', text: JSON.stringify(verdict) }] };
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`);
    } finally { clearInterval(warm); }
  }

  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  server.unref();
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`, token,
    close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
}

function same(a: string, b: string): boolean { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }

async function body(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    if ((size += chunk.length) > 64 * 1024 * 1024) throw new Error('Too large');
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}
