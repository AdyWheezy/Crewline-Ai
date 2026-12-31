import type { FileDiff, FileState, Project } from '@crewline/protocol';
import { emptyTree, type Mirrors } from './mirror.ts';
import { isSha } from './names.ts';

export interface Change { path: string; oldPath: string | null; change: FileState; added: number; removed: number; binary: boolean; from: string; to: string }

const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'deno.lock', 'cargo.lock', 'poetry.lock', 'uv.lock', 'pdm.lock', 'pipfile.lock',
  'composer.lock', 'gemfile.lock', 'go.sum', 'mix.lock', 'pubspec.lock', 'podfile.lock', 'package.resolved', 'flake.lock', 'packages.lock.json', 'gradle.lockfile']);
const GENERATED = /\.min\.(js|css|mjs)$|\.(js|css|mjs)\.map$|\.pb\.go$|_pb2(_grpc)?\.pyi?$|\.pb\.(cc|h)$|\.g\.dart$|\.designer\.cs$|[._]generated\.\w+$|(^|\/)(__generated__|node_modules|vendor|dist)\//i;
export const isLockfile = (path: string): boolean => LOCKFILES.has(path.split('/').at(-1)!.toLowerCase());

/** Never uses a diff program or attribute the work brings with it: either could hide a change. */
const PLAIN = ['--no-ext-diff', '--no-textconv', '--no-color', '--find-renames', '--ignore-submodules=none'];

/** What changed between two commits, one entry per file, in git's order. */
export async function changes(m: Mirrors, project: Pick<Project, 'id'>, from: string, to: string): Promise<Change[]> {
  if (!isSha(from) || !isSha(to)) throw new Error('A diff is between two exact commits.');
  const out = (await m.git.run(['diff-tree', '-r', '-z', '--raw', '--numstat', ...PLAIN, from, to], m.bare(project, { attributes: emptyTree(from), maxBytes: 256 * 1024 * 1024 }))).split('\0');
  const list: Change[] = [];
  let i = 0;
  for (; out[i]?.startsWith(':'); ) {
    const [oldMode, mode, , , status] = out[i]!.slice(1).split(' ') as [string, string, string, string, string], renamed = status[0] === 'R' || status[0] === 'C';
    const path = out[i + (renamed ? 2 : 1)]!;
    list.push({ path, oldPath: status[0] === 'R' ? out[i + 1]! : null, change: status[0] === 'R' ? 'renamed' : status[0] === 'A' || status[0] === 'C' ? 'added' : status[0] === 'D' ? 'deleted' : 'modified',
      added: 0, removed: 0, binary: false, from: oldMode, to: mode });
    i += renamed ? 3 : 2;
  }
  for (const c of list) {
    const [added, removed, path] = (out[i] ?? '').split('\t');
    if (added === undefined || removed === undefined) break;
    if (added === '-') c.binary = true; else { c.added = Number(added); c.removed = Number(removed); }
    i += path ? 1 : 3;
  }
  return list;
}

const kind = (mode: string): string => mode.slice(0, 2);
/** Git writes a file that turned into a link, or the other way round, as two patches. */
const patches = (c: Change): number => (c.from !== '000000' && c.to !== '000000' && kind(c.from) !== kind(c.to) ? 2 : 1);

export interface Limits { files: number; lines: number; fileChars: number; totalChars: number }
const LIMITS: Limits = { files: 2000, lines: 4000, fileChars: 400_000, totalChars: 4_000_000 };

/** The patches a person reads. Anything too large is left out, and `truncated` says so: a shortened diff must never look whole. */
export async function diff(m: Mirrors, project: Pick<Project, 'id'>, from: string, to: string, limits: Limits = LIMITS): Promise<{ files: FileDiff[]; truncated: boolean }> {
  const all = await changes(m, project, from, to), marked = await markedGenerated(m, project, from, all.slice(0, limits.files).map((c) => c.path));
  const files = all.slice(0, limits.files).map((c): FileDiff => ({ path: c.path, oldPath: c.oldPath, change: c.change, added: c.added, removed: c.removed, binary: c.binary,
    generated: marked.get(c.path) ?? (isLockfile(c.path) || GENERATED.test(c.path)), patch: null }));
  let truncated = all.length > files.length, at = -1, left = 0, total = 0, text: string[] = [], size = 0, open = false;
  const close = (): void => {
    const file = files[at], c = all[at];
    if (!file || !c || file.binary) return;
    if (open && size <= limits.fileChars && total + size <= limits.totalChars) { file.patch = `${text.join('\n')}\n`; total += size; } else truncated = true;
  };
  await m.git.lines(['diff-tree', '-r', '-p', '--src-prefix=a/', '--dst-prefix=b/', ...PLAIN, from, to], m.bare(project, { attributes: emptyTree(from) }), (line) => {
    if (line.startsWith('diff --git ')) {
      if (left > 0) left--;
      else {
        close();
        if (++at >= files.length || total >= limits.totalChars) return false;
        left = patches(all[at]!) - 1; text = []; size = 0; open = files[at]!.added + files[at]!.removed <= limits.lines;
      }
    }
    if (!open || size > limits.fileChars) return true;
    text.push(line); size += line.length + 1;
    return true;
  });
  if (at < files.length) close();
  // Stopped early: everything after this point has no patch.
  if (files.some((f, i) => i > at && !f.binary)) truncated = true;
  return { files, truncated };
}

/** Honours what the project itself marks as generated, as it was before the change, so work can't mark its own files. */
async function markedGenerated(m: Mirrors, project: Pick<Project, 'id'>, from: string, paths: string[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  if (!paths.length) return out;
  const r = await m.git.raw(['check-attr', `--source=${from}`, '-z', '--stdin', 'linguist-generated'], m.bare(project, { input: `${paths.join('\0')}\0` }));
  const parts = r.out.split('\0');
  for (let i = 0; i + 2 < parts.length; i += 3) if (parts[i + 2] !== 'unspecified') out.set(parts[i]!, parts[i + 2] === 'set' || parts[i + 2] === 'true');
  return out;
}
