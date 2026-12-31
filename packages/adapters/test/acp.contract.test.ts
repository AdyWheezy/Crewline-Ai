import { fileURLToPath } from 'node:url';
import type { AgentProvider } from '@crewline/protocol';
import { CONFIG, opencode } from '../src/acp/opencode.ts';
import { createAcpProvider } from '../src/acp/provider.ts';
import { contract, type Diary } from './contract.ts';

type Json = Record<string, unknown>;
const program = { file: process.execPath, args: [fileURLToPath(new URL('./fakes/fake-acp.ts', import.meta.url))] };
const real = createAcpProvider({ ...opencode, program }, { stopMs: 400 });

/** OpenCode gets its settings in one more variable. It is taken out again here, so that the rest can be compared exactly. */
const provider: AgentProvider = { ...real, open: (spec, host, signal) => real.open({ ...spec, launch: (cmd) => {
  const { [CONFIG]: config, ...env } = cmd.env;
  if (!config) throw new Error('It was started without its settings.');
  return spec.launch({ ...cmd, env });
} }, host, signal) };

const sent = (d: Diary, method: string): Json => (d.received.find((m) => m.method === method)?.params ?? {}) as Json;
const pairs = (o: Record<string, string>): string => JSON.stringify(Object.entries(o).map(([name, value]) => ({ name, value })));

contract({
  label: 'OpenCode', provider,
  sawMcp: (d, server) => {
    const seen = (sent(d, 'session/new').mcpServers as Json[]).find((s) => s.name === server.name)!;
    return server.type === 'http' ? seen.type === 'http' && seen.url === server.url && JSON.stringify(seen.headers) === pairs(server.headers)
      : seen.type === undefined && seen.command === server.command && JSON.stringify(seen.args) === JSON.stringify(server.args) && JSON.stringify(seen.env) === pairs(server.env);
  },
  sawReadOnly: () => false,
  sawInstructions: (d, text) => (sent(d, 'session/prompt').prompt as Json[])[0]!.text === text,
});
