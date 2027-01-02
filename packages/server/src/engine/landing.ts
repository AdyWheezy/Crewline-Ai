import { checksState } from '@crewline/protocol';
import { baseOf, check, checksKey, failedText, isStale, required } from './checking.ts';
import { gaveUp, launch, opKey, tooSoon, type Ctx } from './context.ts';
import { holdTask } from './building.ts';
import { OPT } from './decisions.ts';
import { freeze, mayLandWhileFrozen, unfreezeAfterFix } from './frozen.ts';
import { lookAgain } from './flags.ts';
import { landsAlone } from './proving.ts';
import { openPull, watchPull } from './pulls.ts';
import { decisionsFor, isUndo, moveTask, setActivity, targetOf, unheard, where } from './rows.ts';
import { list, oneLine } from './text.ts';
import type { Candidate, CheckResult, Landing, Project, Task } from './types.ts';

const OPEN = `status not in ('landed', 'ejected')`;
export const openLanding = (ctx: Ctx, taskId: string): Landing | undefined => ctx.store.list('landing', `taskId = ? and ${OPEN} order by id desc`, taskId)[0];
/** A pull request is asked about again and again, and its host may be away for a while. This many failures in a row are about half an hour. */
const PULL_TRIES = 12;
/** Somebody using Git in their own folder is nearly always done within this many tries, which take a good half minute. */
const BUSY_TRIES = 4;
const step = (ctx: Ctx, task: Task, l: Landing, patch: Partial<Landing>, text: string): Landing =>
  ctx.store.commit({ type: `landing.${patch.status ?? 'changed'}`, text, ...where(task) }, (w) => w.set('landing', ctx.store.must('landing', l.id), patch));

/** One merge at a time per project, in the order they were allowed. Pull requests wait beside the queue. */
export function stepLandings(ctx: Ctx, project: Project): void {
  for (const task of ctx.store.list('task', `projectId = ? and phase = 'landing' order by id`, project.id)) if (!task.hold && !ctx.store.must('job', task.jobId).paused) queue(ctx, project, task);
  const open = ctx.store.list('landing', `projectId = ? and ${OPEN} order by id`, project.id).filter((l) => { const t = ctx.store.get('task', l.taskId); return t?.phase === 'landing' && !t.hold && t.candidateId === l.candidateId; });
  const paused = (l: Landing): boolean => ctx.store.must('job', ctx.store.must('task', l.taskId).jobId).paused;
  for (const l of open) if (l.status === 'pr_open') {
    const key = opKey('pull', l.id), trouble = gaveUp(ctx, key, PULL_TRIES);
    if (trouble) holdTask(ctx, ctx.store.must('task', l.taskId), 'environment', `Crewline can't see how the pull request is doing: ${oneLine(trouble, 300)}`);
    else if (!tooSoon(ctx, key)) launch(ctx, 'pull', l.id, () => watchPull(ctx, l.id));
  }
  // One that may already be on the branch is settled first, whatever has happened since.
  const next = open.find((l) => l.status === 'pushing') ?? open.find((l) => l.status !== 'pr_open' && !paused(l) && (!project.frozenReason || mayLandWhileFrozen(ctx, l)));
  if (next && !tooSoon(ctx, opKey('land', project.id))) launch(ctx, 'land', project.id, (signal) => land(ctx, next.id, signal).catch((err: unknown) => {
    // Its number is kept, so the next try asks the branch first whether it got there.
    const l = ctx.store.must('landing', next.id);
    if (!signal.aborted && l.status === 'pushing') step(ctx, ctx.store.must('task', l.taskId), l, { status: 'queued' }, `${l.target} couldn't be reached`);
    throw err;
  }), next.id);
}

function queue(ctx: Ctx, project: Project, task: Task): void {
  const { store } = ctx;
  const queued = openLanding(ctx, task.id);
  // An open pull request isn't merged yet either. The new work goes to the same branch.
  if (unheard(task) && queued?.status !== 'pushing') return sendBack(ctx, task);
  if (queued?.candidateId === task.candidateId) return;
  const candidate = ctx.store.must('candidate', task.candidateId!), yes = decisionsFor(ctx, task.id, 'land').find((d) => d.status === 'answered' && d.candidateId === candidate.id && d.answer?.option === 'merge');
  const alone = landsAlone(ctx, project, task, candidate), undo = isUndo(ctx, candidate.id);
  if (!stillAllowed(ctx, task, Boolean(yes) || undo)) return;
  const reviewed = ctx.store.list('review', 'candidateId = ?', candidate.id).some((r) => r.status === 'done');
  const rule = yes ? 'Approved by a person' : undo ? 'Asked for by a person' : reviewed ? alone.why : alone.why.replace('Checks and review passed', 'Checks passed');
  ctx.store.commit({ type: 'landing.queued', text: `“${task.title}” is waiting to be merged`, ...where(task) }, (w) => w.add('landing', { projectId: project.id, taskId: task.id, candidateId: candidate.id, target: targetOf(project, ctx.store.must('job', task.jobId)),
    expectedBase: null, combinedSha: null, status: 'queued', reason: null, approvedBy: yes?.answer?.by ?? (undo ? store.must('job', task.jobId).ownerId : null), rule, prUrl: null, revertedBy: null, landedAt: null }));
}

/** Sends work back that a person has said something about since it was handed in. */
export function sendBack(ctx: Ctx, task: Task): void {
  moveTask(ctx, task.id, { type: 'person.requested_changes' }, { type: 'task.changes_requested', text: `Something was said about “${task.title}”, so it goes back to the agent first` });
}
/** Looked at again at the last moment, whatever brought it this far: a project can stop allowing what it allowed before. */
function stillAllowed(ctx: Ctx, task: Task, approved: boolean): boolean {
  if (approved) return true;
  const project = ctx.store.must('project', task.projectId), candidate = ctx.store.must('candidate', task.candidateId!);
  if (isStale(ctx, project, candidate)) { moveTask(ctx, task.id, { type: 'proof.stale' }, { type: 'checks.changed', text: 'The checks have changed, so they run again' }); return false; }
  const alone = landsAlone(ctx, project, task, candidate);
  if (!alone.ok) moveTask(ctx, task.id, { type: 'approval.needed' }, { type: 'landing.needs_approval', text: `A person has to approve this first: ${alone.why.charAt(0).toLowerCase()}${alone.why.slice(1)}` });
  return alone.ok;
}
/** Nothing may land that a person has stopped, paused, frozen, sent back or said something about since it was queued. */
function mayGoOn(ctx: Ctx, l: Landing): boolean {
  const task = ctx.store.must('task', l.taskId), project = ctx.store.must('project', l.projectId);
  if (ctx.stopping || task.phase !== 'landing' || task.hold || task.candidateId !== l.candidateId || ctx.store.must('job', task.jobId).paused || (project.frozenReason && !mayLandWhileFrozen(ctx, l))) return false;
  if (unheard(task)) { sendBack(ctx, task); return false; }
  return stillAllowed(ctx, task, l.approvedBy !== null);
}

const pushKey = (sha: string): string => `push:${sha}`;

/**
 * Combine, check the exact result, move the branch only if nobody else did, write it down.
 * What is about to be pushed is written down first, so after a crash the branch itself says whether it happened.
 */
export async function land(ctx: Ctx, landingId: string, signal: AbortSignal): Promise<void> {
  const { store, s: { git } } = ctx;
  let l = store.must('landing', landingId);
  const task = store.must('task', l.taskId), project = store.must('project', l.projectId), candidate = store.must('candidate', l.candidateId);
  if (l.combinedSha && store.planEffect(pushKey(l.combinedSha), 'push', { landing: l.id, branch: l.target }) !== 'new') {
    await git.sync(project, l.target);
    if (await git.contains(project, l.target, l.combinedSha)) return landed(ctx, l, l.combinedSha);
  }
  if (l.status === 'pushing') l = step(ctx, task, l, { status: 'queued', combinedSha: null }, 'It had not arrived, so it is merged again');
  if (!l.approvedBy) await lookAgain(ctx, candidate.id);
  if (signal.aborted || !mayGoOn(ctx, l)) return;
  if (project.landing === 'pull_request') return openPull(ctx, l, signal);

  l = step(ctx, task, l, { status: 'combining', combinedSha: null, reason: null }, 'Combining it with the latest version');
  setActivity(ctx, task.id, 'Crewline is merging it');
  const made = await git.combine(project, candidate.headSha, message(task, store.must('job', task.jobId).num, project), l.target);
  if (signal.aborted) return;
  if (!made.ok) return eject(ctx, l, `It clashes with newer work in ${list(made.conflict.slice(0, 5))}.`, conflictText(ctx, l, candidate, made.conflict));
  // It is in already, so somebody merged it by hand. The tip may be newer work of theirs: what came in is this.
  if (made.sha === made.base) return landed(ctx, l, candidate.headSha);

  l = step(ctx, task, l, { status: 'proving', expectedBase: made.base, combinedSha: made.sha }, 'Checking it together with the latest version');
  const results: CheckResult[] = [];
  for (const def of required(project)) {
    setActivity(ctx, task.id, `Crewline is running ${def.name} on the combined version`);
    results.push(await check(ctx, project, task, def, { on: 'combined', sha: made.sha, tree: made.treeSha }, signal));
    if (signal.aborted) return;
  }
  const state = checksState({ treeSha: made.treeSha }, project.checks, results);
  if (state.state === 'unrunnable') return blocked(ctx, l, `${list(state.failed.map((f) => f.name))} couldn't run on the combined version.`, state.failed[0]?.tail ?? '');
  if (state.state === 'fail') return failedTogether(ctx, l, project, task, made.base, state.failed, signal);

  // The checks take a while, and people don't stand still meanwhile.
  if (!l.approvedBy) await lookAgain(ctx, candidate.id);
  if (signal.aborted || !mayGoOn(ctx, l)) return;
  if (checksKey(store.must('project', project.id)) !== checksKey(project)) { step(ctx, task, l, { status: 'queued', combinedSha: null }, 'The checks have changed, so they run again'); return; }
  store.tx(() => { store.planEffect(pushKey(made.sha), 'push', { landing: l.id, branch: l.target }); l = step(ctx, task, l, { status: 'pushing' }, `Merging into ${l.target}`); });
  const pushed = await git.push(project, made.sha, l.target, made.base);
  if (pushed.ok) return landed(ctx, l, made.sha);
  // An answer can get lost on the way back. The branch knows better.
  if (pushed.reason !== 'dirty' && pushed.reason !== 'busy') { await git.sync(project, l.target); if (await git.contains(project, l.target, made.sha)) return landed(ctx, l, made.sha); }
  if (pushed.reason === 'moved') {
    step(ctx, task, l, { status: 'queued', combinedSha: null }, `${l.target} has moved on, so it is combined again`);
    moveTask(ctx, task.id, { type: 'base.moved' }, { type: 'landing.base_moved', text: (to) => (to.hold ? to.hold.reason : `${l.target} has moved on, so it is combined again`) });
    return;
  }
  if (pushed.reason === 'offline') throw new Error(pushed.detail);
  const key = `busy:${l.id}`, n = (ctx.errors.get(key)?.n ?? 0) + 1;
  if (pushed.reason === 'busy' && n < BUSY_TRIES) {
    ctx.errors.set(key, { n, last: pushed.detail, about: null });
    ctx.notBefore.set(opKey('land', project.id), ctx.now() + ctx.time.backoffMs * 2 ** (n - 1));
    step(ctx, task, l, { status: 'queued', combinedSha: null }, 'Your own folder is in use, so it is tried again in a moment');
    setActivity(ctx, task.id, 'Waiting, because your own folder is in use');
    return;
  }
  ctx.errors.delete(key);
  const [title, reason] = pushed.reason === 'dirty' ? [`“${task.title}” can't be merged over your own changes`, 'Your own folder has changes that would be overwritten.']
    : pushed.reason === 'busy' ? [`“${task.title}” has to wait, because your own folder is in use`, 'Your own folder is in use.'] : [undefined, `${l.target} can't be changed.`];
  blocked(ctx, l, reason, pushed.detail, title);
}

const message = (task: Task, num: number, project: Project): string => `${oneLine(task.title, 100)}\n\n${project.key}-${num}`;

/** Written down once, whichever way we found out. */
export function landed(ctx: Ctx, l: Landing, sha: string): void {
  const { store } = ctx, task = store.must('task', l.taskId), at = store.now().toISOString();
  store.tx(() => {
    const row = store.must('landing', l.id);
    if (row.status === 'landed') return;
    step(ctx, task, row, { status: 'landed', combinedSha: sha, landedAt: at }, `“${task.title}” is in ${l.target}`);
    if (l.combinedSha) { store.planEffect(pushKey(l.combinedSha), 'push', null); store.finishEffect(pushKey(l.combinedSha), { sha }); }
    const attempt = task.attemptId ? store.get('attempt', task.attemptId) : null;
    if (attempt) store.commit({ type: 'attempt.landed', text: 'The attempt was merged', ...where(task) }, (w) => w.set('attempt', attempt, { status: 'landed' }));
    if (task.phase === 'landing' && task.hold) moveTask(ctx, task.id, { type: 'released', to: 'same', byPerson: false }, { type: 'task.released', text: 'It turned out to be merged' });
    if (task.phase === 'landing') moveTask(ctx, task.id, { type: 'landed' }, { type: 'task.landed', text: `“${task.title}” is done and in ${l.target}`, patch: { landedSha: sha, activity: 'Merged', activityAt: at } });
    addNotes(ctx, task, l.candidateId);
  });
  unfreezeAfterFix(ctx, l);
}

/** What an agent learned is passed on only once its work is in. */
function addNotes(ctx: Ctx, task: Task, candidateId: string): void {
  const key = `notes:${candidateId}`, row = ctx.store.one<{ doc: string; status: string }>('select doc, status from effect where key = ?', key);
  if (row?.status !== 'planned') return;
  const project = ctx.store.must('project', task.projectId), notes = (JSON.parse(row.doc) as string[]).map((n) => ctx.s.vault.redact(oneLine(n, 400))).filter((n) => !project.notes.includes(n));
  if (notes.length) ctx.store.commit({ type: 'project.notes', text: 'Something learned was added to the project notes', ...where(task) }, (w) => w.set('project', project, { notes: [...project.notes, ...notes].slice(-40) }));
  ctx.store.finishEffect(key, null);
}

export function eject(ctx: Ctx, l: Landing, reason: string, told: string): void {
  const task = ctx.store.must('task', l.taskId);
  if (task.phase !== 'landing' || task.hold) return;
  ctx.store.tx(() => {
    step(ctx, task, l, { status: 'ejected', reason }, `It could not be merged: ${reason}`);
    moveTask(ctx, task.id, { type: 'ejected', reason }, { type: 'landing.ejected', text: `${reason} It goes back to the agent.`, feedback: [{ from: 'landing', text: told }] });
  });
}

/** Trouble that has nothing to do with the work. */
export function blocked(ctx: Ctx, l: Landing, reason: string, detail: string, title?: string): void {
  const task = ctx.store.must('task', l.taskId);
  if (task.phase !== 'landing' || task.hold) return;
  ctx.store.tx(() => {
    step(ctx, task, l, { status: 'ejected', reason }, reason);
    moveTask(ctx, task.id, { type: 'held', hold: 'environment', reason }, { type: 'task.held', text: reason, decision: () => ({ kind: 'environment', title: title ?? `“${task.title}” can't be merged right now`, detail: [reason, detail, 'The work itself is fine and stays approved.'].filter(Boolean).join('\n\n'), options: [OPT.retry, OPT.drop], suggested: 'retry' }) });
  });
}

/** What was merged after this work began, newest last, and touches the same files where we know which. */
function mergedSince(ctx: Ctx, l: Landing, candidate: Candidate, files?: string[]): string[] {
  return ctx.store.list('landing', `projectId = ? and status = 'landed' and json_extract(doc, '$.landedAt') > ? order by id`, l.projectId, ctx.store.get('attempt', candidate.attemptId)?.createdAt ?? '').flatMap((o) => {
    const other = ctx.store.get('candidate', o.candidateId), t = ctx.store.get('task', o.taskId);
    return t && other && (!files || other.files.some((f) => files.includes(f.path))) ? [`“${t.title}”: ${oneLine(other.summary, 300)} (${list(other.files.slice(0, 6).map((f) => f.path))})`] : [];
  }).slice(-5);
}
const bring = (l: Landing): string => `The newest version is in this folder as the branch ${l.target}. Run: git merge ${l.target}\nMake both sides work together, run the checks, commit and submit again.`;
const conflictText = (ctx: Ctx, l: Landing, c: Candidate, files: string[]): string => {
  const others = mergedSince(ctx, l, c, files);
  return [`Your work was approved, but it clashes with newer work in: ${files.slice(0, 20).join(', ')}.`, others.length ? `Merged since you started:\n${others.map((o) => `- ${o}`).join('\n')}\nKeep what they did.` : '', bring(l)].filter(Boolean).join('\n\n');
};

async function failedTogether(ctx: Ctx, l: Landing, project: Project, task: Task, base: string, failed: CheckResult[], signal: AbortSignal): Promise<void> {
  const broken: CheckResult[] = [];
  for (const f of failed) {
    const alone = await check(ctx, project, task, project.checks.find((c) => c.id === f.checkId)!, baseOf(base), signal);
    if (signal.aborted) return;
    if (alone.status === 'fail' || alone.status === 'timeout') broken.push(f);
  }
  const names = list(failed.map((f) => f.name));
  if (broken.length === failed.length && !mayLandWhileFrozen(ctx, l) && !task.contract.acceptance.some((c) => broken.some((b) => c.proof === `check:${b.checkId}`))) {
    step(ctx, task, l, { status: 'queued', combinedSha: null, reason: `${names} fails on ${l.target} itself.` }, `${names} fails on ${l.target} without this change too`);
    freeze(ctx, project, l.target, broken);
    return;
  }
  const others = mergedSince(ctx, l, ctx.store.must('candidate', l.candidateId));
  eject(ctx, l, `${names} passes alone, but fails together with newer work.`, [`On its own your work passes. Together with what was merged since you started, it doesn't.`, failed.map(failedText).join('\n\n'), others.length ? `Merged since you started:\n${others.map((o) => `- ${o}`).join('\n')}` : '', bring(l)].filter(Boolean).join('\n\n'));
}
