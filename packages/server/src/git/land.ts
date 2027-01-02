import type { Project } from '@crewline/protocol';
import { Refused, type Combined, type Pushed } from '../ports.ts';
import { landInFolder } from './landFolder.ts';
import { trouble, type Mirrors, type Origin } from './mirror.ts';
import { branchRef, isSha, split0, validBranch } from './names.ts';

type Remote = Extract<Origin, { kind: 'remote' }>;

/** Joins finished work to the latest version of the branch, in the mirror only. No working folder is involved, so nothing can run. */
export async function combine(m: Mirrors, project: Project, headSha: string, message: string, onto?: string): Promise<Combined> {
  const base = await latest(m, project, onto);
  if (!(await m.has(project, headSha))) throw new Refused(409, 'That commit no longer exists in the project.');
  // It is in already, for example after a restart right after the push.
  if (await m.isAncestor(project, headSha, base)) return { ok: true, sha: base, treeSha: await m.treeOf(project, base), base };
  return join(m, project, base, ['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', base, headSha], [base, headSha], message);
}

/**
 * Undoes one merge as a new commit. Everything that came after it stays. A merge Crewline made, or a host, is reversed as it
 * is. Work that came in another way has no one commit that holds all of it and nothing else: a host may have rebased it,
 * or a person moved the branch up to it. Then the work itself is taken out, from where it began to where it ended.
 */
export async function revertCommit(m: Mirrors, project: Project, landedSha: string, message: string, onto?: string, work?: { base: string; head: string }): Promise<Combined> {
  const base = await latest(m, project, onto);
  if (!(await m.isAncestor(project, landedSha, base))) throw new Refused(409, `That merge isn't in ${onto ?? project.defaultBranch}, so there is nothing to undo.`);
  const [, before, second] = (await m.git.run(['rev-list', '--parents', '-n', '1', landedSha], m.bare(project))).trim().split(' ');
  const itself = work && (!second || landedSha === work.head), [from, to] = itself ? [work.head, work.base] : [landedSha, before];
  if (!to) throw new Refused(409, 'That is the very first commit, so it can\'t be undone.');
  if (itself && !((await m.has(project, from)) && (await m.has(project, to)))) throw new Refused(409, 'Crewline no longer has the exact work of that merge, so it can\'t take it out. Use "git revert" in your own folder.');
  const made = await join(m, project, base, ['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', `--merge-base=${from}`, base, to], [base], message);
  if (made.ok && made.treeSha === await m.treeOf(project, base)) throw new Refused(409, 'That merge has been undone already.');
  return made;
}

async function latest(m: Mirrors, project: Project, onto?: string): Promise<string> {
  if (onto && isSha(onto)) {
    if (!(await m.has(project, onto))) await m.refresh(project);
    if (await m.has(project, onto)) return onto;
    throw new Refused(409, 'The commit to merge into no longer exists in the project.');
  }
  await m.refresh(project);
  return m.needTip(project, onto ?? project.defaultBranch);
}

async function join(m: Mirrors, project: Project, base: string, merge: string[], parents: string[], message: string): Promise<Combined> {
  const r = await m.git.raw(merge, m.bare(project)), [treeSha, ...names] = split0(r.out);
  if (r.code === 1) return { ok: false, conflict: [...new Set(names)], base };
  if (/unrelated histories/.test(r.err)) throw new Refused(409, 'This work has no history in common with the project, so it can\'t be merged.');
  if (r.code !== 0 || !treeSha || !isSha(treeSha)) throw new Error(`git merge-tree failed: ${r.err.slice(-300)}`);
  const sha = (await m.git.run(['commit-tree', treeSha, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], m.bare(project, { input: message.trim() || 'Merge' }))).trim();
  await m.setRef(project, `refs/crewline/combined/${sha}`, sha);
  return { ok: true, sha, treeSha, base };
}

/**
 * Moves the project's branch, only if it is still exactly where the work was tested. Safe to repeat: when an earlier
 * push went through but nobody wrote it down, the branch already contains the commit and the answer is yes.
 */
export async function push(m: Mirrors, project: Project, sha: string, branch: string, expectedBase: string): Promise<Pushed> {
  branchRef(branch);
  if (!isSha(sha) || !isSha(expectedBase)) throw new Error('A push needs two exact commits.');
  // With this, moving the branch can only ever add to it.
  if (!(await m.isAncestor(project, expectedBase, sha))) throw new Error('Refusing to push: the new commit doesn\'t contain the version it was tested on.');
  const origin = await m.origin(project).catch((err: unknown) => { if (err instanceof Refused) return err; throw err; });
  if (origin instanceof Refused) return { ok: false, reason: 'offline', detail: origin.message };
  return m.exclusive(project.id, async () => {
    const pushed = origin.kind === 'folder' ? await landInFolder(m, project, origin.folder, sha, branch, expectedBase) : await pushRemote(m, project, origin, sha, branch, expectedBase);
    // The mirror follows at once, unless it has moved further already.
    if (pushed.ok) await m.git.raw(['update-ref', branchRef(branch), sha, expectedBase], m.bare(project));
    return pushed;
  });
}

async function remoteTip(m: Mirrors, origin: Remote, branch: string): Promise<{ tip: string | null } | Extract<Pushed, { ok: false }>> {
  const ref = branchRef(branch), r = await m.git.raw(['ls-remote', '--', origin.url, ref], { ...origin.options, timeoutMs: 60_000 });
  if (r.code !== 0) return { ok: false, ...trouble(r.err, origin.address.host, origin.signedIn) };
  const line = r.out.split('\n').find((l) => l.endsWith(`\t${ref}`));
  return { tip: line?.split('\t')[0] ?? null };
}

async function pushRemote(m: Mirrors, project: Project, origin: Remote, sha: string, branch: string, expected: string): Promise<Pushed> {
  const at = await remoteTip(m, origin, branch);
  if ('ok' in at) return at;
  if (at.tip === sha) return { ok: true };
  if (at.tip !== expected) return (await landedBehind(m, project, origin, sha, branch)) ? { ok: true } : moved(branch);
  const sent = await send(m, project, origin, sha, branch, expected);
  if (sent.ok) return sent;
  // The answer can get lost after the push went through, so look before saying it failed.
  const now = await remoteTip(m, origin, branch);
  if ('ok' in now) return now;
  if (now.tip === sha) return { ok: true };
  if (now.tip !== expected) return (await landedBehind(m, project, origin, sha, branch)) ? { ok: true } : moved(branch);
  return sent;
}
const moved = (branch: string): Pushed => ({ ok: false, reason: 'moved', detail: `${branch} has new commits since this was tested. It needs to be combined and checked again.` });

/** Whether our commit is in the branch, under newer ones. */
async function landedBehind(m: Mirrors, project: Project, origin: Remote, sha: string, branch: string): Promise<boolean> {
  const seen = `refs/crewline/seen/${branch}`;
  const r = await m.git.raw(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', origin.url, `+${branchRef(branch)}:${seen}`], m.bare(project, origin.options));
  if (r.code !== 0) return false;
  return m.isAncestor(project, sha, (await m.git.run(['rev-parse', seen], m.bare(project))).trim());
}

/** `expected` is what the branch must be at, or null when it must not exist. The host checks it and moves the branch in one step. */
async function send(m: Mirrors, project: Project, origin: Remote, sha: string, branch: string, expected: string | null): Promise<Pushed> {
  const ref = branchRef(branch);
  const r = await m.git.raw(['push', '--porcelain', '--no-verify', '--no-follow-tags', `--force-with-lease=${ref}:${expected ?? ''}`, '--', origin.url, `${sha}:${ref}`],
    m.bare(project, { ...origin.options, timeoutMs: 15 * 60_000 }));
  if (r.code === 0) return { ok: true };
  if (/stale info|fetch first|non-fast-forward/i.test(r.out + r.err)) return moved(branch);
  const refused = /\[remote rejected\][^(]*\((.+)\)/.exec(r.out + r.err)?.[1];
  const said = r.err.split('\n').filter((l) => l.startsWith('remote:')).map((l) => l.slice(7).trim()).filter(Boolean).slice(0, 3).join(' ').slice(0, 300);
  if (refused) return { ok: false, reason: 'rejected', detail: `${origin.address.host} didn't let ${branch} change (${refused.slice(0, 120)}).${said ? ` It said: ${said}` : ''} If the branch is protected, switch this project to pull requests.` };
  return { ok: false, ...trouble(r.err, origin.address.host, origin.signedIn) };
}

/** Sends a task's branch to the host. It may replace what Crewline pushed there before, and never what somebody else did. */
export async function pushBranch(m: Mirrors, project: Project, sha: string, branch: string): Promise<Pushed> {
  if (!validBranch(branch)) throw new Error('Not a usable branch name.');
  if (branch === project.defaultBranch || branch.toLowerCase() === project.defaultBranch.toLowerCase()) throw new Error('Refusing to push a task to the project\'s own branch.');
  if (!(await m.has(project, sha))) throw new Error('That commit isn\'t in the mirror.');
  const origin = await m.origin(project).catch((err: unknown) => { if (err instanceof Refused) return err; throw err; });
  if (origin instanceof Refused) return { ok: false, reason: 'offline', detail: origin.message };
  if (origin.kind === 'folder') return { ok: false, reason: 'rejected', detail: 'This folder isn\'t connected to a host for pull requests. Add a remote called origin, or merge straight into the folder.' };
  return m.exclusive(project.id, async () => {
    const at = await remoteTip(m, origin, branch), record = `refs/crewline/pushed/${branch}`;
    if ('ok' in at) return at;
    if (at.tip && at.tip !== sha) {
      const ours = (await m.git.raw(['rev-parse', '--verify', '--quiet', record], m.bare(project))).out.trim() === at.tip
        || await m.git.yes(['show-ref', '--verify', '--quiet', `refs/crewline/kept/${at.tip}`], m.bare(project)) || await m.isAncestor(project, at.tip, sha);
      if (!ours) return { ok: false, reason: 'moved', detail: `Somebody else pushed to ${branch}, so Crewline left it alone.` };
    }
    let sent: Pushed = at.tip === sha ? { ok: true } : await send(m, project, origin, sha, branch, at.tip);
    if (!sent.ok) { const now = await remoteTip(m, origin, branch); if (!('ok' in now) && now.tip === sha) sent = { ok: true }; }
    if (sent.ok) await m.setRef(project, record, sha);
    return sent;
  });
}

/** Deletes pushed task branches whose work is in the project's branch already, if nobody has added to them. */
export async function retireBranches(m: Mirrors, project: Project, days: number): Promise<number> {
  const origin = await m.origin(project).catch(() => null);
  if (origin?.kind !== 'remote') return 0;
  const before = Date.now() / 1000 - days * 86_400, main = await m.tip(project, project.defaultBranch);
  let gone = 0;
  for (const line of (await m.git.run(['for-each-ref', '--format=%(objectname) %(committerdate:unix) %(refname:lstrip=3)', 'refs/crewline/pushed/'], m.bare(project))).split('\n').filter(Boolean)) {
    const [sha, when, ...rest] = line.split(' '), branch = rest.join(' ');
    if (!main || Number(when) > before || branch === project.defaultBranch || !(await m.isAncestor(project, sha!, main))) continue;
    const r = await m.git.raw(['push', '--porcelain', '--no-verify', `--force-with-lease=${branchRef(branch)}:${sha}`, '--', origin.url, `:${branchRef(branch)}`], m.bare(project, origin.options));
    if (r.code !== 0 && !/remote ref does not exist|stale info/i.test(r.out + r.err)) continue;
    await m.git.run(['update-ref', '-d', `refs/crewline/pushed/${branch}`], m.bare(project));
    if (r.code === 0) gone++;
  }
  return gone;
}
