import { Refused } from '../ports.ts';

export const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const isSha = (s: string): boolean => SHA.test(s);

/** Git's own rules for a branch name, checked before the name goes anywhere near a command or a path. */
export function validBranch(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return name.length > 0 && name.length <= 200 && !/[\u0000-\u0020\u007f~^:?*[\\]/.test(name) && !/\.\.|@\{|\/\/|\.lock(\/|$)|(^|\/)\./.test(name) && !/^[-/]|[/.]$/.test(name) && name !== '@';
}
export function branchRef(name: string): string {
  if (!validBranch(name)) throw new Refused(400, `"${name.slice(0, 80)}" isn't a branch name Git accepts.`);
  return `refs/heads/${name}`;
}
/** Everything Crewline keeps for itself lives under refs/crewline/, where fetching and pruning never look. */
export function crewRef(ref: string): string {
  const name = ref.replace(/^refs\/crewline\//, '');
  if (!validBranch(name)) throw new Error(`Not a usable ref: ${ref}`);
  return ref.startsWith('refs/crewline/') ? ref : `refs/crewline/snapshots/${name}`;
}
export function safeId(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error(`Not a usable id: ${id}`);
  return id;
}
export const split0 = (text: string): string[] => text.split('\0').filter(Boolean);
/** "a, b and 3 more" */
export function some(items: string[], max = 3): string {
  const shown = items.slice(0, max), more = items.length - shown.length;
  if (more) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown.join('');
}
