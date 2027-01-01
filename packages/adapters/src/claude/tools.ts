import type { FileChange, PermissionRequest, ToolKind } from '@crewline/protocol';
import { list, obj, oneLine, shortPath, str } from '../shared/text.ts';
import { mcpTitle } from '../shared/tools.ts';

export interface Described { kind: ToolKind; name: string; title: string; command?: string; paths?: string[]; url?: string; diff?: string }

/** How Claude Code writes the name of a server inside the name of its tools. */
export const serverName = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, '_');

/** A tool call in Crewline's words. `servers` are the tool servers it was given. */
export function describe(tool: string, input: Record<string, unknown>, cwd: string, servers: readonly string[] = []): Described {
  const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  const where = path ? shortPath(cwd, path) : '';
  const on = path ? { paths: [path] } : {};
  if (tool.startsWith('mcp__')) {
    const given = servers.find((s) => tool.startsWith(`mcp__${serverName(s)}__`)), at = given ? 5 + serverName(given).length : tool.indexOf('__', 5);
    const server = given ?? (at < 0 ? tool.slice(5) : tool.slice(5, at)), name = at < 0 ? '' : tool.slice(at + 2);
    return { kind: 'mcp', name: `${server}.${name}`, title: mcpTitle(server, name, servers) };
  }
  switch (tool) {
    case 'Bash': case 'PowerShell': {
      const command = str(input.command) ?? '';
      return { kind: 'execute', name: tool, title: oneLine(command) || 'Run a command', command };
    }
    case 'Read': return { kind: 'read', name: tool, title: `Read ${where}`, ...on };
    case 'Edit': return { kind: 'edit', name: tool, title: `Edit ${where}`, ...on, diff: swap(input) };
    case 'Write': return { kind: 'edit', name: tool, title: `Write ${where}`, ...on, diff: str(input.content)?.split('\n').map((l) => `+${l}`).join('\n') };
    case 'NotebookEdit': return { kind: 'edit', name: tool, title: `Edit ${where}`, ...on };
    case 'Glob': return { kind: 'search', name: tool, title: `Find files: ${oneLine(str(input.pattern) ?? '', 80)}`, ...on };
    case 'Grep': return { kind: 'search', name: tool, title: `Search for ${oneLine(str(input.pattern) ?? '', 80)}`, ...on };
    case 'WebFetch': return { kind: 'fetch', name: tool, title: `Open ${oneLine(str(input.url) ?? '', 100)}`, url: str(input.url) };
    case 'WebSearch': return { kind: 'fetch', name: tool, title: `Search the web for ${oneLine(str(input.query) ?? '', 80)}` };
    case 'Agent': case 'Task': return { kind: 'subagent', name: tool, title: oneLine(str(input.description) ?? 'Hand part of this to a helper') };
    default: return { kind: 'other', name: tool, title: tool, ...on };
  }
}

function swap(input: Record<string, unknown>): string {
  const mark = (text: unknown, sign: string): string[] => (typeof text === 'string' && text ? text.split('\n').map((l) => sign + l) : []);
  return [...mark(input.old_string, '-'), ...mark(input.new_string, '+')].join('\n');
}

export function toRequest(id: string, tool: string, input: Record<string, unknown>, cwd: string, toolId?: string, servers: readonly string[] = []): PermissionRequest {
  const { name: _, ...rest } = describe(tool, input, cwd, servers);
  return { id, ...(toolId ? { toolId } : {}), ...rest, input };
}

/** What an edit changed, from the structured result that comes beside the text. */
export function changedFiles(tool: string, input: Record<string, unknown>, result: unknown, cwd: string): FileChange[] | undefined {
  const path = str(input.file_path) ?? str(input.notebook_path);
  if (!path || !['Edit', 'Write', 'NotebookEdit'].includes(tool)) return undefined;
  const out = obj(result);
  const diff = list(out.structuredPatch).map((h) => `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${(Array.isArray(h.lines) ? h.lines : []).join('\n')}`).join('\n');
  return [{ path: shortPath(cwd, path), change: out.type === 'create' ? 'add' : 'edit', ...(diff ? { diff } : {}) }];
}

/** Text of a tool's answer. Pictures and other blocks are named, not kept. */
export function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return list(content).map((b) => (b.type === 'text' ? String(b.text ?? '') : b.type ? `[${String(b.type)}]` : '')).filter(Boolean).join('\n');
}
