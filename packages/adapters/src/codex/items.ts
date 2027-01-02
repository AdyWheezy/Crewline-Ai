import type { FileChange, ToolKind } from '@crewline/protocol';
import { list, obj, oneLine, shortPath, str } from '../shared/text.ts';
import { mcpTitle } from '../shared/tools.ts';

type Json = Record<string, unknown>;
export interface Tool { kind: ToolKind; name: string; title: string; input?: unknown }

/** A thread item as a tool call. Null for items that are not one, such as messages. `servers` are the tool servers it was given. */
export function toTool(item: Json, cwd: string, servers: readonly string[] = []): Tool | null {
  switch (item.type) {
    case 'commandExecution': {
      const command = str(item.command) ?? '', actions = list(item.commandActions).map((a) => a.type);
      const kind: ToolKind = actions.length && actions.every((a) => a === 'read') ? 'read' : actions.length && actions.every((a) => a === 'search' || a === 'listFiles' || a === 'read') ? 'search' : 'execute';
      return { kind, name: 'shell', title: oneLine(command) || 'Run a command', input: { command, cwd: item.cwd } };
    }
    case 'fileChange': {
      const paths = changes(item, cwd).map((f) => f.path);
      return { kind: 'edit', name: 'edit', title: oneLine(`Edit ${paths.join(', ')}`), input: { paths } };
    }
    case 'mcpToolCall': return { kind: 'mcp', name: `${String(item.server)}.${String(item.tool)}`, title: mcpTitle(String(item.server), String(item.tool), servers), input: item.arguments };
    case 'dynamicToolCall': return { kind: 'other', name: String(item.tool), title: String(item.tool), input: item.arguments };
    case 'collabAgentToolCall': return { kind: 'subagent', name: String(item.tool), title: oneLine(str(item.prompt) ?? 'Hand part of this to a helper'), input: { prompt: item.prompt } };
    case 'webSearch': return { kind: 'fetch', name: 'web', title: `Search the web for ${oneLine(str(item.query) ?? '', 80)}`, input: { query: item.query } };
    case 'imageView': return { kind: 'read', name: 'image', title: `Look at ${shortPath(cwd, str(item.path) ?? 'a picture')}` };
    default: return null;
  }
}

export function changes(item: Json, cwd: string): FileChange[] {
  return list(item.changes).map((c) => {
    const kind = obj(c.kind), moved = str(kind.move_path), diff = str(c.diff);
    const change = kind.type === 'add' ? 'add' : kind.type === 'delete' ? 'delete' : moved ? 'move' : 'edit';
    return { path: shortPath(cwd, moved ?? str(c.path) ?? ''), change, ...(diff ? { diff } : {}) };
  });
}

/** What a finished item produced: a command's output, or a tool's answer. */
export function outputOf(item: Json): string | undefined {
  if (item.type === 'commandExecution') return str(item.aggregatedOutput);
  if (item.type !== 'mcpToolCall') return undefined;
  return str(obj(item.error).message) ?? (list(obj(item.result).content).map((b) => (b.type === 'text' ? String(b.text ?? '') : `[${String(b.type)}]`)).join('\n') || undefined);
}

export function statusOf(item: Json): 'ok' | 'failed' | 'denied' {
  if (item.status === 'declined') return 'denied';
  return item.status === 'failed' || item.success === false || (typeof item.exitCode === 'number' && item.exitCode !== 0) ? 'failed' : 'ok';
}
