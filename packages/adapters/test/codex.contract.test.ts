import { fileURLToPath } from 'node:url';
import { createCodexProvider } from '../src/codex/index.ts';
import { contract, type Diary } from './contract.ts';

const threadStart = (d: Diary): Record<string, unknown> => d.received.find((m) => m.method === 'thread/start')!.params as Record<string, unknown>;

contract({
  label: 'Codex',
  provider: createCodexProvider({ program: { file: process.execPath, args: [fileURLToPath(new URL('./fakes/fake-codex.ts', import.meta.url))] }, stopMs: 400 }),
  sawMcp: (d, server) => {
    const seen = (threadStart(d).config as { mcp_servers: Record<string, Record<string, unknown>> }).mcp_servers[server.name]!;
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    return seen.required === true && (server.type === 'http' ? seen.url === server.url && same(seen.http_headers, server.headers) : seen.command === server.command && same(seen.args, server.args) && same(seen.env, server.env));
  },
  sawReadOnly: (d) => threadStart(d).sandbox === 'read-only' && threadStart(d).approvalPolicy === 'never',
  sawInstructions: (d, text) => threadStart(d).developerInstructions === text,
});
