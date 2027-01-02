import { AGENT_TOOLS } from '@crewline/protocol/agent-tools';
import { oneLine } from './text.ts';

const OWN = 'crewline';

/**
 * Whether a tool is Crewline's own, which is what lets it run without asking. A repository or an agent can start a server
 * called "crewline_x", so the name must be one we gave out, and the tool one we really have.
 */
export function isOurs(server: string, tool: string, given: readonly string[]): boolean {
  return given.includes(server) && (server !== OWN || Object.hasOwn(AGENT_TOOLS, tool));
}

/** Every adapter names tool servers this way: "server: tool" for ours, and words that can't be mistaken for that for any other. */
export function mcpTitle(server: string, tool: string, given: readonly string[]): string {
  const said = oneLine(tool.replaceAll('_', ' '));
  return isOurs(server, tool, given) ? `${server}: ${said}` : `Tool from ${oneLine(server, 60)}: ${said}`;
}
