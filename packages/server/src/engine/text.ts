export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n(${text.length - max} more characters left out)` : text);
export function oneLine(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const list = (items: string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
export const problem = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A small glob: `*` stays inside a folder, `**` crosses folders, `{a,b}` is either. A bare name matches in any folder. */
export function matches(glob: string, path: string): boolean {
  const clean = glob.replaceAll('\\', '/').replace(/^\.?\//, '').replace(/\/$/, '/**');
  const at = path.replaceAll('\\', '/').replace(/^\.\//, '');
  let re = '', depth = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]!;
    if (c === '*' && clean[i + 1] === '*') { i++; if (clean[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') { depth++; re += '(?:'; }
    else if (c === '}' && depth) { depth--; re += ')'; }
    else if (c === ',' && depth) re += '|';
    else re += c.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  }
  if (depth) return false;
  const test = new RegExp(`^${re}$`);
  return test.test(at) || (!clean.includes('/') && test.test(at.split('/').at(-1)!));
}
export const matchesAny = (globs: readonly string[], path: string): boolean => globs.some((g) => matches(g, path));
export const isGlob = (path: string): boolean => /[*?{]/.test(path) || path.endsWith('/');
