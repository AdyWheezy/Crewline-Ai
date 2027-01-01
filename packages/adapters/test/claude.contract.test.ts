import { fileURLToPath } from 'node:url';
import { createClaudeProvider } from '../src/claude/index.ts';
import { contract, type Diary } from './contract.ts';

const flag = (d: Diary, name: string): string => d.start.argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';

contract({
  label: 'Claude',
  provider: createClaudeProvider({ program: { file: process.execPath, args: [fileURLToPath(new URL('./fakes/fake-claude.ts', import.meta.url))] }, stopMs: 400 }),
  sawMcp: (d, { name, ...server }) => {
    const { mcpServers } = JSON.parse(flag(d, '--mcp-config').replace(/\$\{(\w+)\}/g, (_, name: string) => d.start.env[name]!)) as { mcpServers: Record<string, unknown> };
    return JSON.stringify(mcpServers[name]) === JSON.stringify(server) && flag(d, '--allowedTools').split(',').includes(`mcp__${name}__*`);
  },
  sawReadOnly: (d) => !/Bash|PowerShell|Edit|Write|Agent/.test(flag(d, '--tools')) && flag(d, '--tools').includes('Read'),
  sawInstructions: (d, text) => d.of('instructions')[0]?.text === text,
});
