import { isAbsolute, relative } from 'node:path';

export function clip(text: string, max: number): string { return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text; }
export function oneLine(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
/** A path as a person would say it: from the working folder when it is inside it. */
export function shortPath(cwd: string, path: string): string {
  if (!isAbsolute(path)) return path.replaceAll('\\', '/');
  const rel = relative(cwd, path);
  return (rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path).replaceAll('\\', '/');
}
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
export const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
