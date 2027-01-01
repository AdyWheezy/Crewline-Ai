import type { Project } from '@crewline/protocol';
import { emptyTree, type Mirrors } from './mirror.ts';
import { some } from './names.ts';
import type { Change } from './diff.ts';

const SECRETS: [name: string, pattern: RegExp][] = [
  ['a private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ['an AWS access key', /\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ['a GitLab token', /\bglpat-[\w-]{20,}\b/],
  ['a Slack token', /\bxox[abeoprs]-[\w-]{20,}/],
  ['a Google key', /\bAIza[\w-]{35}\b/],
  ['a Stripe key', /\b[sr]k_live_[A-Za-z0-9]{20,}\b/],
  ['an API key', /\bsk-(?:ant-|proj-|svcacct-|or-v1-)[\w-]{24,}/],
  ['an npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['a SendGrid key', /\bSG\.[\w-]{22}\.[\w-]{43}\b/],
];
const PRIVATE_FILE = /(^|\/)(\.env(\.(?!example$|sample$|template$|dist$|defaults?$|test$|ci$)[^/]+)?|id_(rsa|dsa|ecdsa|ed25519)|\.netrc|[^/]+\.(p12|pfx|keystore|jks))$/i;
const PROSE = /\.(md|mdx|rst|adoc)$/i;

/** What a line seems to hold, without ever repeating it. Placeholders are let through: they repeat few characters or say so. */
export function secretIn(line: string): string | null {
  for (const [name, pattern] of SECRETS) {
    const found = pattern.exec(line)?.[0];
    if (found && !/example|placeholder|your[_-]|xxxx/i.test(found) && new Set(found.slice(-20)).size >= 6) return name;
  }
  return null;
}

const MOST_LINES = 2_000_000;

/** Looks for things nobody meant to commit. Each problem is a sentence for the agent, which fixes it and submits again. */
export async function lookOver(m: Mirrors, project: Pick<Project, 'id'>, base: string, head: string, files: Change[]): Promise<string[]> {
  const problems: string[] = [], added = files.filter((f) => f.change !== 'deleted');
  const keys = added.filter((f) => f.change !== 'modified' && PRIVATE_FILE.test(f.path));
  if (keys.length) problems.push(`${some(keys.map((f) => f.path))} usually ${keys.length > 1 ? 'hold' : 'holds'} secrets and shouldn't be committed. Take ${keys.length > 1 ? 'them' : 'it'} out of the commits.`);
  if (files.length > 3000) problems.push(`This changes ${files.length} files. That is usually a mistake, such as committing installed packages. Commit only the work itself.`);

  const conflicts = new Set<string>(), secrets = new Map<string, string>(), lfs = new Set<string>();
  const options = m.bare(project, { attributes: emptyTree(base) }), plain = ['--no-ext-diff', '--no-textconv', '--no-color', '-U0', '--no-prefix', '--no-renames'];
  // `whole` compares the two ends. Otherwise every commit is read, because a secret stays in the history after it is taken out of the file.
  const read = (whole: boolean) => { let path = '', stage = 0, seen = 0, inHunk = false; return (line: string): boolean => {
    if (++seen > MOST_LINES) return false;
    if (line.startsWith('diff --')) { path = ''; stage = 0; inHunk = false; } else if (!inHunk && line.startsWith('+++ ')) path = line.slice(4).replace(/\t$/, '');
    else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) {
      const text = line.replace(/^\++/, '').replace(/\r$/, '');
      if (!whole) { const what = secretIn(text); if (what && path) secrets.set(path, what); return true; }
      if (stage === 0 && /^<{7} \S/.test(text)) stage = 1; else if (stage === 1 && /^={7}$/.test(text)) stage = 2; else if (stage === 2 && /^>{7} \S/.test(text) && !PROSE.test(path)) conflicts.add(path);
      if (text === 'version https://git-lfs.github.com/spec/v1') lfs.add(path);
    }
    return true;
  }; };
  const done = (await Promise.all([m.git.lines(['diff-tree', '-r', '-p', ...plain, base, head], options, read(true)), m.git.lines(['log', '-p', '--cc', '--format=', ...plain, head, `^${base}`], options, read(false))])).every(Boolean);
  if (!done) problems.push('This change is too large for Crewline to look over. Split it, or leave generated files out.');
  if (conflicts.size) problems.push(`Conflict markers are still in ${some([...conflicts])}. Finish the merge there.`);
  for (const [file, what] of [...secrets].slice(0, 5)) problems.push(`${file} looks like it holds ${what}. Take it out of every commit, not only the last one.`);
  if (lfs.size) problems.push(`${some([...lfs])} ${lfs.size > 1 ? 'are' : 'is'} stored with Git LFS, which Crewline can't carry over yet. Commit without it, or leave ${lfs.size > 1 ? 'them' : 'it'} out.`);

  // Git keeps only a number for a repository inside another one. Without an address beside it, nobody else ever gets its files.
  const pointers = added.filter((f) => f.to === '160000' && f.from !== '160000'), known = pointers.length ? (await m.git.raw(['config', '--null', `--blob=${head}:.gitmodules`, '--get-regexp', '^submodule\\..*\\.path$'], options)).out.split('\0').map((l) => l.slice(l.indexOf('\n') + 1)) : [];
  const lost = pointers.filter((f) => !known.includes(f.path)).map((f) => f.path);
  if (lost.length) problems.push(`${some(lost)} ${lost.length > 1 ? 'are repositories of their own' : 'is a repository of its own'} inside this one, so ${lost.length > 1 ? 'their' : 'its'} files aren't in the commit. Run "git rm --cached" on ${lost.length > 1 ? 'them' : 'it'}, then remove the .git folder in there, or delete it.`);

  const links = added.filter((f) => f.to === '120000').slice(0, 100), outside: string[] = [];
  for (const f of links) {
    const target = await m.git.run(['cat-file', 'blob', `${head}:${f.path}`], options), parts = f.path.split('/').slice(0, -1);
    let depth = parts.length;
    const leaves = /^([\\/]|[A-Za-z]:)/.test(target) || target.split(/[\\/]/).some((p) => (p === '..' ? --depth < 0 : p !== '.' && p !== '' && ++depth < 0));
    if (leaves) outside.push(f.path);
  }
  if (outside.length) problems.push(`${some(outside)} ${outside.length > 1 ? 'are links that point' : 'is a link that points'} outside the project. Use a path inside it.`);
  return problems;
}
