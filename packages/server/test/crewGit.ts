import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Candidate } from '@crewline/protocol';
import type { Combined, GitService } from '../src/ports.ts';

type Tree = Record<string, string>;
const hash = (...parts: string[]): string => createHash('sha1').update(parts.join('\0')).digest('hex');
const load = (at: string): Tree => Object.fromEntries(readdirSync(at, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => [relative(at, join(f.parentPath, f.name)).replaceAll('\\', '/'), readFileSync(join(f.parentPath, f.name), 'utf8')]).sort());
const save = (at: string, t: Tree): void => { rmSync(at, { recursive: true, force: true }); mkdirSync(at, { recursive: true }); for (const [f, text] of Object.entries(t)) { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), text); } };

/**
 * Git in memory, whole files only, for tests that are about something else. Starting git some sixty times per
 * scenario is most of what such a test would otherwise wait for. Merging, crashes and restarts are tested on real git.
 */
export function smallGit(dir: string, files: Tree): GitService & { main(f: string): string | null; person(files: Tree): void; merges(): number; tree(sha: string): string } {
  const commits = new Map<string, { tree: Tree; parents: string[] }>(), saved = new Map<string, Tree>();
  const add = (tree: Tree, parents: string[], note: string): string => { const sha = hash(JSON.stringify(tree), ...parents, note); commits.set(sha, { tree, parents }); return sha; };
  let main = add(files, [], 'First'), n = 0;
  const at = (sha: string) => commits.get(sha)!, treeOf = (t: Tree): string => hash(JSON.stringify(Object.entries(t).sort(([a], [b]) => (a < b ? -1 : 1))));
  const has = (from: string, sha: string): boolean => from === sha || at(from).parents.some((p) => has(p, sha));
  const changed = (a: Tree, b: Tree): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]).sort();
  const listed = (a: Tree, b: Tree): Candidate['files'] => changed(a, b).map((path) => ({ path, change: a[path] === undefined ? 'added' : b[path] === undefined ? 'deleted' : 'modified', added: 1, removed: 0 }));
  const merge = (base: Tree, mine: Tree, onto: string, parents: string[]): Combined => {
    const theirs = at(onto).tree, conflict = changed(base, mine).filter((f) => theirs[f] !== base[f] && theirs[f] !== mine[f]);
    if (conflict.length) return { ok: false, conflict, base: onto };
    const tree = { ...theirs };
    for (const f of changed(base, mine)) if (mine[f] === undefined) delete tree[f]; else tree[f] = mine[f];
    const sha = add(tree, parents, `${n++}`);
    return { ok: true, sha, treeSha: treeOf(tree), base: onto };
  };
  const no = async (): Promise<never> => { throw new Error('The small git does not do that'); };
  return {
    /** Somebody commits to main by hand. */
    person: (f) => { main = add({ ...at(main).tree, ...f }, [main], 'By hand'); },
    merges: () => { const seen = new Set<string>(), walk = (sha: string): void => { if (!seen.has(sha)) { seen.add(sha); at(sha).parents.forEach(walk); } }; walk(main); return [...seen].filter((sha) => at(sha).parents.length > 1).length; },
    tree: (sha) => treeOf(at(sha).tree),
    main: (f) => at(main).tree[f]?.trim() ?? null,
    inspect: no, folders: no, pushBranch: no, sync: async () => main,
    async createWorktree(_p, { attemptId, branch, from }) { const path = join(dir, 'work', attemptId); save(path, at(from).tree); return { path, branch, baseSha: from }; },
    async checkout(_p, sha, label) { const path = join(dir, 'looks', `${label}-${n++}`); save(path, at(sha).tree); return { path, dispose: async () => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) }; },
    async snapshot(_p, path, ref) { const t = load(path), same = JSON.stringify(saved.get(ref)) === JSON.stringify(t); saved.set(ref, t); return same ? null : treeOf(t); },
    async restore(_p, path, ref) { save(path, saved.get(ref)!); },
    async submit(_p, path, baseSha) {
      const base = at(baseSha).tree, tree = load(path), list = listed(base, tree), headSha = add(tree, [baseSha], 'Work');
      return { baseSha, headSha, treeSha: treeOf(tree), commits: 1, added: list.length, removed: 0, files: list, problems: list.length ? [] : ['Nothing has been committed yet.'] };
    },
    async diff(_p, from, to) { return { files: listed(at(from).tree, at(to).tree).map((f) => ({ ...f, patch: '', binary: false, generated: false })) as never, truncated: false }; },
    file: async (_p, sha, path) => at(sha).tree[path] ?? null,
    async overlay(_p, base, from, paths) { const t = { ...at(base).tree }; for (const f of paths) if (at(from).tree[f] !== undefined) t[f] = at(from).tree[f]!; return add(t, [base], 'Only the new tests'); },
    async combine(_p, head) { return has(main, head) ? { ok: true, sha: main, treeSha: treeOf(at(main).tree), base: main } : merge(at(at(head).parents[0]!).tree, at(head).tree, main, [main, head]); },
    async push(_p, sha, _b, expected) { if (main !== expected) return { ok: false, reason: 'moved', detail: '' }; main = sha; return { ok: true }; },
    settle: async () => {}, unlock: async () => {},
    contains: async (_p, _b, sha) => commits.has(sha) && has(main, sha),
    async revertCommit(_p, sha) { return merge(at(sha).tree, at(at(sha).parents[0]!).tree, main, [main]); },
    async removeWorktree(_p, path) { rmSync(path, { recursive: true, force: true }); }, prune: async () => 0,
  };
}
