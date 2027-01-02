import type { Access, SessionSpec } from '@crewline/protocol';

/** JSON strings are valid TOML strings, so a path with quotes or backslashes stays one value. */
const toml = (text: string): string => JSON.stringify(text);

/**
 * Codex reads a repository's own .codex folder (settings, hooks, MCP servers) only when the project is trusted, and an
 * answer for the exact folder wins over any other. So this says no, for this run, whatever was said before.
 */
export function serverArgs(cwd: string, access: Key = {}): string[] {
  return ['app-server', '-c', `projects={${toml(cwd)}={trust_level="untrusted"}}`, '-c', 'check_for_update_on_startup=false',
    // A key from Crewline is only for this run. Kept in memory, it never replaces the sign-in the person has.
    ...(access.key ? ['-c', 'cli_auth_credentials_store="ephemeral"'] : []), ...(access.key && access.address ? ['-c', `openai_base_url=${toml(access.address)}`] : [])];
}

export interface Key { key?: string; address?: string }
/** Codex doesn't read a key from its environment in this mode, so it is taken out, where the agent's commands would see it, and handed over when it signs in. */
export function takeKey(env: Record<string, string>): { env: Record<string, string>; access: Key } {
  const { OPENAI_API_KEY: key, OPENAI_BASE_URL: address, ...rest } = env;
  return { env: rest, access: { ...(key ? { key } : {}), ...(address ? { address } : {}) } };
}

const ACCESS: Record<Access, { sandbox: string; approvalPolicy: string }> = {
  'read-only': { sandbox: 'read-only', approvalPolicy: 'never' },
  'workspace-write': { sandbox: 'workspace-write', approvalPolicy: 'on-request' },
  full: { sandbox: 'danger-full-access', approvalPolicy: 'on-request' },
};

/** For thread/start and thread/resume. The tokens in here go over the pipe, never on a command line. */
export function threadParams(spec: SessionSpec): Record<string, unknown> {
  const servers = Object.fromEntries(spec.mcpServers.map((s) => [s.name, {
    ...(s.type === 'http' ? { url: s.url, http_headers: s.headers } : { command: s.command, args: s.args, env: s.env }),
    // Without Crewline's tools an agent can't hand anything in, so it is better not to start.
    required: true,
    tool_timeout_sec: 600,
    default_tools_approval_mode: 'approve',
  }]));
  return {
    cwd: spec.cwd, ...ACCESS[spec.access], approvalsReviewer: 'user',
    ...(spec.model ? { model: spec.model } : {}),
    ...(spec.instructions ? { developerInstructions: spec.instructions } : {}),
    ...(spec.mcpServers.length ? { config: { mcp_servers: servers } } : {}),
  };
}
