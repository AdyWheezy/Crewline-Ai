import type { FileDiff } from '@crewline/protocol';

export interface Group { title: string; files: FileDiff[]; /** Nobody needs to read these, so they start folded. */ folded: boolean }
const TEST = /(^|\/)(tests?|__tests__|specs?|e2e)\/|[._-](test|spec)\.\w+$|(^|\/)test_[^/]+\.py$/i;
const LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|gemfile\.lock|go\.sum)$/i;

/** The order to read a change in: what matters most, the rest, the tests, and what a tool wrote. */
export function groupFiles(files: readonly FileDiff[], first: readonly string[]): Group[] {
  const left = [...files].sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true })), take = (want: (f: FileDiff) => boolean): FileDiff[] => { const got = left.filter(want); for (const f of got) left.splice(left.indexOf(f), 1); return got; };
  const generated = take((f) => f.generated || LOCK.test(f.path)), start = first.flatMap((p) => take((f) => f.path === p)), tests = take((f) => TEST.test(f.path));
  const out: Group[] = [{ title: 'Start here', files: start, folded: false }, { title: start.length ? 'The rest' : 'Changes', files: left, folded: false }, { title: 'Tests', files: tests, folded: false }, { title: 'Written by a tool', files: generated, folded: true }];
  return out.filter((g) => g.files.length);
}
