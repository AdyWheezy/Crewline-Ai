import type { FileChange, PermissionRequest, ToolKind } from '@crewline/protocol';
import { isAbsolute, relative, resolve } from 'node:path';
import { clip, list, obj, oneLine, shortPath, str } from '../shared/text.ts';
import { isOurs } from '../shared/tools.ts';
import type { Json } from './client.ts';

export interface At { cwd: string; /** The names of the tool servers we gave it. */ servers: string[] }
export interface Tool { id: string; kind: ToolKind; name: string; title: string; input: unknown; command?: string; paths: string[]; diffs: Diff[]; text: string; exitCode?: number }
interface Diff { path: string; before: string | null; after: string }

const KINDS: Record<string, ToolKind> = { read: 'read', edit: 'edit', delete: 'edit', move: 'edit', search: 'search', execute: 'execute', fetch: 'fetch' };

/** Puts what is new about a tool call on top of what was known. Engines send only the fields that changed. */
export function merge(had: { raw: Json } | undefined, news: Json): Json {
  const raw: Json = { ...had?.raw };
  for (const [key, value] of Object.entries(news)) {
    if (value === null || value === undefined) continue;
    // An empty input or list says nothing. It often comes first, before the real one is known.
    if ((key === 'rawInput' || key === 'locations') && raw[key] !== undefined && !Object.keys(Object(value)).length) continue;
    raw[key] = value;
  }
  return raw;
}

export function toTool(raw: Json, at: At): Tool {
  const input = obj(raw.rawInput), name = str(raw.name), said = str(raw.title) ?? '', command = commandOf(raw, at.cwd);
  const diffs = list(raw.content).flatMap((c): Diff[] => (c.type === 'diff' && str(c.path) ? [{ path: String(c.path), before: typeof c.oldText === 'string' ? c.oldText : null, after: String(c.newText ?? '') }] : []));
  const paths = [...new Set([...list(raw.locations).map((l) => str(l.path)), ...diffs.map((d) => d.path), ...['path', 'file_path', 'filePath', 'filepath', 'absolute_path'].map((k) => str(input[k]))].filter((p) => p !== undefined))];
  const kind = kindOf(raw, command, at.servers), short = paths.map((p) => shortPath(at.cwd, p));
  const own = name ?? String(raw.toolCallId).replace(/[-_:]+\d+$/, '');
  // A name that is not ours never stands alone: it could be one that was made to look like it.
  const called = kind === 'mcp' && !ownTool(own, at.servers) ? `Tool from another server: ${own}` : own;
  const title = kind === 'execute' ? command ?? said
    : kind === 'edit' && short.length ? `${raw.kind === 'delete' ? 'Delete' : 'Edit'} ${short.join(', ')}`
    : kind === 'read' && short.length ? `Read ${short.join(', ')}`
    : kind === 'search' && str(input.pattern ?? input.query) ? `Search for ${String(input.pattern ?? input.query)}`
    : kind === 'fetch' && str(input.url) ? `Open ${String(input.url)}`
    : kind === 'mcp' ? called : said;
  return {
    id: String(raw.toolCallId), kind, name: name ?? (kind === 'mcp' ? own : str(raw.kind)) ?? 'tool', title: oneLine(title || name || 'Use a tool'), input: raw.rawInput,
    ...(command ? { command } : {}), paths, diffs, ...outputOf(raw),
  };
}

/** Engines write "server_tool" in several ways, some with "mcp" in front. A number at the end is part of the call, not the name. */
function ownTool(name: string, servers: string[]): boolean {
  const bare = name.replace(/^mcp_+/i, '');
  return servers.some((s) => {
    const key = s.replace(/[^\w-]/g, '_');
    return bare.toLowerCase().startsWith(key.toLowerCase()) && /^(?:_+|\/|:|\.)/.test(bare.slice(key.length)) && isOurs(s, bare.slice(key.length).replace(/^(?:_+|\/|:|\.)/, '').replace(/[-:]\d+$/, ''), servers);
  });
}

/**
 * The kind decides what is allowed without asking, so it only rests on what the engine itself vouches for: its kind, the
 * tool's name, its id and the input. A title is not that: agents write those, and one can be made to look like our own tool.
 */
function kindOf(raw: Json, command: string | undefined, servers: string[]): ToolKind {
  const kind = str(raw.kind) ?? 'other', name = str(raw.name);
  // Anything with a command in it is a command, whatever else it says it is.
  if (command || kind === 'execute') return 'execute';
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'edit';
  // Engines that send no name often start the id with it.
  const own = name ?? (kind === 'other' ? str(raw.toolCallId) ?? '' : '');
  if (ownTool(own, servers)) return 'mcp';
  if (/^(task|subagent)$/i.test(name ?? '')) return 'subagent';
  // Tools from other tool servers are named after them. Crewline treats those with more care than an engine's own.
  if (/^mcp_/i.test(own) || (kind === 'other' && name && /^[\w-]+_[\w-]+$/.test(name) && !/^(external|todo|plan|enter|exit)_/i.test(name))) return 'mcp';
  return KINDS[kind] ?? 'other';
}

/** What file tools of some engines call "command": one word for what to do with the file. */
const FILE_VERB = /^(view|create|str_replace|insert|undo_edit|read|write|list|edit)$/i;

/** Says so when the command runs in another folder, because then the same words can do something else. */
function commandOf(raw: Json, cwd: string): string | undefined {
  const input = obj(raw.rawInput), v = input.command ?? input.cmd ?? input.script;
  const command = Array.isArray(v) ? v.map(String).join(' ') : str(v), where = str(input.workdir) ?? str(input.cwd) ?? str(input.directory);
  if (command && raw.kind !== 'execute' && FILE_VERB.test(command)) return undefined;
  if (!command || !where) return command;
  const away = relative(cwd, resolve(cwd, where));
  return away.startsWith('..') || isAbsolute(away) ? `cd "${resolve(cwd, where)}" && ${command}` : command;
}

function outputOf(raw: Json): { text: string; exitCode?: number } {
  const said = list(raw.content).map((c) => (c.type === 'content' ? str(obj(c.content).text) ?? str(obj(obj(c.content).resource).text) ?? '' : '')).filter(Boolean).join('\n');
  const out = raw.rawOutput, o = obj(out), extra = obj(o.metadata);
  const code = [o.exitCode, o.exit_code, o.exit, extra.exitCode, extra.exit_code, extra.exit].find((v) => typeof v === 'number');
  const text = said || (typeof out === 'string' ? out : [o.output, o.formatted_output, o.stdout, o.stderr, o.error, o.message].filter((v) => typeof v === 'string' && v).join('\n'));
  return { text, ...(typeof code === 'number' ? { exitCode: code } : {}) };
}

export function filesOf(tool: Tool, raw: Json, cwd: string): FileChange[] | undefined {
  if (tool.kind !== 'edit') return undefined;
  const change = (d?: Diff): FileChange['change'] => (raw.kind === 'delete' ? 'delete' : raw.kind === 'move' ? 'move' : d && d.before === null ? 'add' : 'edit');
  if (tool.diffs.length) return tool.diffs.map((d) => ({ path: shortPath(cwd, d.path), change: change(d), diff: diffText(d, cwd) }));
  return tool.paths.map((p) => ({ path: shortPath(cwd, p), change: change() }));
}

export function toRequest(id: string, tool: Tool, cwd: string): PermissionRequest {
  const url = tool.kind === 'fetch' ? str(obj(tool.input).url) : undefined;
  // Paths are left out for a command: its folder is not something it asks to change, and the command itself is what gets judged.
  const paths = tool.kind === 'execute' ? [] : tool.paths.map((p) => resolve(cwd, p));
  return {
    id, toolId: tool.id, kind: tool.kind, title: tool.title, ...(tool.command ? { command: tool.command } : {}), ...(url ? { url } : {}), ...(paths.length ? { paths } : {}),
    ...(tool.diffs.length ? { diff: clip(tool.diffs.map((d) => diffText(d, cwd)).join('\n'), 40_000) } : {}), ...(tool.input === undefined ? {} : { input: tool.input }),
  };
}

/** One block for each file: what goes, then what comes, without the lines that stay the same at either end. */
function diffText(d: Diff, cwd: string): string {
  const a = d.before === null || d.before === '' ? [] : d.before.split('\n'), b = d.after === '' ? [] : d.after.split('\n'), path = shortPath(cwd, d.path);
  let from = 0, end = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  while (end < a.length - from && end < b.length - from && a.at(-1 - end) === b.at(-1 - end)) end++;
  const out = a.slice(from, a.length - end), into = b.slice(from, b.length - end);
  return [`--- ${d.before === null ? '/dev/null' : `a/${path}`}`, `+++ b/${path}`, `@@ -${out.length ? from + 1 : from},${out.length} +${into.length ? from + 1 : from},${into.length} @@`, ...out.map((l) => `-${l}`), ...into.map((l) => `+${l}`)].join('\n');
}
