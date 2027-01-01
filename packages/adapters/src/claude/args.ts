import type { Access, SessionSpec } from '@crewline/protocol';
import { SERVER, TOOL, type Approvals } from './approvals.ts';
import { serverName } from './tools.ts';

const READ = ['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'];
const WRITE = ['Edit', 'Write', 'NotebookEdit', 'Bash', 'Agent'];

/** Read only is enforced by leaving out every tool that could change something. */
export function toolsFor(access: Access, platform = process.platform): string[] {
  return access === 'read-only' ? READ : [...READ, ...WRITE, ...(platform === 'win32' ? ['PowerShell'] : [])];
}

/**
 * Every value is joined to its flag, so none of them can be mistaken for a flag of its own. Anybody on the computer can
 * read a command line, so tokens go in the environment and the command line only names them, as the documentation of
 * MCP settings describes.
 */
export function buildArgs(spec: SessionSpec, session: { id: string; resume: boolean }, approvals: Pick<Approvals, 'url' | 'token'>, instructions: { text: string } | { file: string }): { args: string[]; env: Record<string, string> } {
  const env: Record<string, string> = {};
  const hide = (values: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(values).map(([k, v]) => {
    const name = `CREWLINE_MCP_${Object.keys(env).length + 1}`;
    env[name] = v;
    return [k, `\${${name}}`];
  }));
  const servers: Record<string, unknown> = {
    // The time limit is for a person's answer: a day.
    [SERVER]: { type: 'http', url: approvals.url, headers: hide({ Authorization: `Bearer ${approvals.token}` }), timeout: 86_400_000 },
  };
  for (const { name, ...s } of spec.mcpServers) servers[name] = s.type === 'http' ? { ...s, headers: hide(s.headers) } : { ...s, env: hide(s.env) };
  const settings = {
    env: {
      DISABLE_AUTOUPDATER: '1',
      // With background work, a turn could start again by itself after it had ended.
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    },
    enableArtifact: false,
  };
  const args = [
    '-p', '--input-format=stream-json', '--output-format=stream-json', '--verbose', '--include-partial-messages',
    // None at all: a branch's own settings could start hooks, approve commands or send the sign-in elsewhere.
    '--setting-sources=', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome',
    `--settings=${JSON.stringify(settings)}`,
    `--mcp-config=${JSON.stringify({ mcpServers: servers })}`,
    '--permission-mode=default', `--permission-prompt-tool=${TOOL}`,
    `--tools=${toolsFor(spec.access).join(',')}`,
    ...(spec.mcpServers.length ? [`--allowedTools=${spec.mcpServers.map((s) => `mcp__${serverName(s.name)}__*`).join(',')}`] : []),
    // Without "off", a conversation that is carried on would keep its old instructions, whatever is passed here.
    ...(session.resume ? [`--resume=${session.id}`, '--system-prompt-snapshot=off'] : [`--session-id=${session.id}`]),
    ...(spec.model ? [`--model=${spec.model}`] : []),
    ...(spec.effort ? [`--effort=${spec.effort}`] : []),
    ...('file' in instructions ? [`--append-system-prompt-file=${instructions.file}`] : instructions.text ? [`--append-system-prompt=${instructions.text}`] : []),
  ];
  return { args, env };
}
