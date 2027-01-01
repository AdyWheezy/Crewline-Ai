import { FLAG_TEXT, LIMITS, isBlocking, verdict, type HoldKind } from '@crewline/protocol';
import { aboutDaily, allowMore, jobRoom } from './budget.ts';
import { liveFor, type Ctx } from './context.ts';
import { decisionsFor, moveTask, once, personActor, raise, setStandardDecision, wasDone, where, type NewDecision, engineRow } from './rows.ts';
import { clip, oneLine } from './text.ts';
import type { LiveRun } from './context.ts';
import type { Candidate, Decision, DecisionKind, Feedback, Review, Task } from './types.ts';

/** The words on the buttons. Every decision a person sees is made from these. */
export const OPT = {
  start: { id: 'start', label: 'Start' }, changes: { id: 'changes', label: 'Ask for changes', needsText: true }, cancel: { id: 'drop', label: 'Cancel the job' },
  merge: { id: 'merge', label: 'Merge' }, drop: { id: 'drop', label: 'Leave it out', hint: 'The branch is kept for 14 days' },
  retry: { id: 'retry', label: 'Try again' }, hint: { id: 'hint', label: 'Give a hint', needsText: true }, fix: { id: 'fix', label: 'Have the agent fix it too' },
  builder: { id: 'builder', label: 'Go with the builder' }, reviewer: { id: 'reviewer', label: 'Go with the reviewer' },
  more: { id: 'more', label: 'Allow as much again' }, allow: { id: 'allow', label: 'Allow once' }, allowTask: { id: 'allow_task', label: 'Allow for this task' }, deny: { id: 'deny', label: "Don't allow" },
  unfreeze: { id: 'unfreeze', label: 'It works again' }, revert: { id: 'revert', label: 'Undo the last merge' }, fixJob: { id: 'fix', label: 'Start a fix' },
};

/** The decision that belongs to each kind of hold. Holds that end by themselves, or that a person made, have none. */
const DECISION: Partial<Record<HoldKind, DecisionKind>> = { question: 'question', permission: 'permission', budget: 'budget', stuck: 'stuck', dispute: 'dispute', environment: 'environment' };

function standard(ctx: Ctx, task: Task): NewDecision | null {
  const reason = task.hold!.reason, last = task.feedback.at(-1);
  switch (task.hold!.kind) {
    case 'stuck': return { kind: 'stuck', title: `“${task.title}” is stuck`, detail: [reason, last ? `The last thing it was told:\n${clip(last.text, 1500)}` : ''].filter(Boolean).join('\n\n'), options: [OPT.retry, OPT.hint, OPT.drop], suggested: 'hint', allowText: true };
    case 'dispute': return { kind: 'dispute', title: `The builder and the reviewer disagree about “${task.title}”`, detail: `${reason}\n\n${disputeText(ctx, task)}`, options: [OPT.builder, OPT.reviewer, OPT.hint, OPT.drop], allowText: true };
    case 'environment': return { kind: 'environment', title: `“${task.title}” can't go on`, detail: reason, options: [OPT.retry, OPT.drop], suggested: 'retry' };
    case 'budget': return { kind: 'budget', title: `“${task.title}” has used its budget`, detail: `${reason} The work so far is kept.`, options: [OPT.more, OPT.drop], payload: aboutDaily(ctx, task.jobId) };
    case 'question': return { kind: 'question', title: `A question about “${task.title}”`, detail: reason, options: [], allowText: true };
    case 'permission': return { kind: 'permission', title: `An agent needs permission for “${task.title}”`, detail: reason, options: [OPT.allow, OPT.allowTask, OPT.deny], allowText: true };
    default: return null;
  }
}
setStandardDecision(standard);

export function landDecision(task: Task, candidate: Candidate, why: string, assumptions: string[]): NewDecision {
  const flags = candidate.flags.map((f) => `- ${FLAG_TEXT[f]}`);
  return {
    kind: 'land', candidateId: candidate.id, title: `Merge “${task.title}”?`,
    detail: [candidate.summary, `Why you are asked: ${why.charAt(0).toLowerCase()}${why.slice(1)}.`, flags.length ? `Worth a look:\n${flags.join('\n')}` : '',
      assumptions.length ? `Assumed without an answer:\n${assumptions.map((a) => `- ${a}`).join('\n')}` : ''].filter(Boolean).join('\n\n'),
    options: [OPT.merge, OPT.changes, OPT.drop], allowText: true,
  };
}

export const latestReview = (ctx: Ctx, task: Pick<Task, 'id' | 'candidateId'>): Review | null =>
  ctx.store.list('review', `taskId = ? and candidateId = ? order by id desc`, task.id, task.candidateId ?? '').find((r) => r.status === 'done') ?? null;

/** Both sides. What the builder answered belongs to the round before, because nobody has answered the last one yet. */
function disputeText(ctx: Ctx, task: Task): string {
  const [last, before] = ctx.store.list('review', `taskId = ? and json_extract(doc, '$.status') = 'done' order by id desc limit 2`, task.id);
  const open = (r?: Review): Review['findings'] => (r?.findings ?? []).filter((f) => isBlocking(f) && !f.waivedBy);
  const lines = (r: Review | undefined, of: (f: Review['findings'][number]) => string): string => open(r).map((f) => `- ${f.file ? `${f.file}: ` : ''}${f.claim}${of(f)}`).join('\n');
  const answered = before && open(before).some((f) => f.answer) ? `What the builder answered the time before:\n${lines(before, (f) => (f.answer ? `\n  ${f.answer.kind === 'fixed' ? 'Says it is fixed' : 'Disagrees'}: ${f.answer.why}` : ''))}` : '';
  return [`What the reviewer says now:\n${lines(last, () => '')}`, answered].filter(Boolean).join('\n\n');
}

/** What a person chose, as one line for the agent. */
export function answerText(d: Decision): string {
  const label = d.options.find((o) => o.id === d.answer?.option)?.label;
  return [label, d.answer?.text].filter(Boolean).join('. ') || d.answer?.option || '';
}

/**
 * A held task: carries on when the reason is gone or a person has decided, and makes sure a person has been asked if not.
 * Works from the rows alone, so an answer given just before a crash still counts.
 */
export function settleHold(ctx: Ctx, task: Task): void {
  const hold = task.hold!;
  if (hold.kind === 'paused') return;
  if (hold.kind === 'limit') { if (!hold.until || Date.parse(hold.until) <= ctx.now()) release(ctx, task, 'same', 'The usage limit is over, so it carries on'); return; }
  const kind = DECISION[hold.kind]!;
  const asked = decisionsFor(ctx, task.id, kind).find((d) => d.createdAt >= hold.since);
  if (asked?.status === 'answered') return apply(ctx, task, asked);
  if (hold.kind === 'budget' && jobRoom(ctx, ctx.store.must('job', task.jobId)).ok) return release(ctx, task, 'same', 'There is budget again, so it carries on');
  if (hold.kind === 'environment' && asked?.payload?.engine && engineIsBack(ctx, task)) return release(ctx, task, 'same', 'The engine is ready again, so it carries on');
  if (hold.kind === 'dispute' && latestReview(ctx, task) && verdict(latestReview(ctx, task)!.findings) === 'clear') return release(ctx, task, 'same', 'The findings were let go, so it carries on');
  if (asked?.status === 'open') return;
  ctx.store.commit({ type: 'decision.requested', text: `Asked again: ${hold.reason}`, ...where(task) }, (w) => { const d = standard(ctx, task); if (d) raise(w, where(task), { candidateId: task.candidateId, ...d }); });
}

function release(ctx: Ctx, task: Task, to: 'same' | 'building', text: string, by?: Decision['answer'], patch: Partial<Task> = {}, words: Omit<Feedback, 'at'>[] = []): void {
  // Said along with a choice to go on as it is. It must not undo that choice by sending the work back.
  const handedIn = !['draft', 'ready', 'building'].includes(task.phase), feedback = to === 'same' && handedIn ? words.map((f) => ({ ...f, note: true as const })) : words;
  moveTask(ctx, task.id, { type: 'released', to, byPerson: Boolean(by) }, { type: 'task.released', text, ...(by ? { actor: actorOf(ctx, by.by) } : {}), patch, feedback });
}
export const actorOf = (ctx: Ctx, memberId: string) => personActor({ id: memberId, name: ctx.store.get('member', memberId)?.name ?? 'Someone' });

function engineIsBack(ctx: Ctx, task: Task): boolean {
  if (task.phase !== 'building' && task.phase !== 'ready') return false;
  const engine = engineRow(ctx.store, ctx.store.get('agent', task.builderId)?.engine ?? '');
  return Boolean(engine?.enabled && engine.probe?.installed && engine.probe.auth !== 'signed-out' && engine.probedAt && engine.probedAt >= task.hold!.since
    && !engine.limits.some((l) => l.status === 'reached' && l.resetsAt && Date.parse(l.resetsAt) > ctx.now()));
}

function apply(ctx: Ctx, task: Task, d: Decision): void {
  const { option, text } = d.answer!, by = d.answer;
  const words: Omit<Feedback, 'at'>[] = text ? [{ from: 'person', text }] : [];
  if (option === 'drop') { moveTask(ctx, task.id, { type: 'dropped' }, { type: 'task.dropped', text: `“${task.title}” was left out`, actor: actorOf(ctx, by!.by) }); return; }
  switch (d.kind) {
    case 'question':
      once(ctx, `told:${d.id}`);
      return release(ctx, task, 'same', 'The question was answered', by, {}, [{ from: 'person', text: `You asked: ${d.title}\nThe answer: ${answerText(d)}` }]);
    case 'permission': {
      const yes = option.startsWith('allow'), live = [...ctx.live.values()].find((l) => l.answers.has(d.id));
      const what = d.payload?.command ?? d.title;
      release(ctx, task, 'same', yes ? 'Permission was given' : 'Permission was refused', by, {}, live ? [] : [{ from: 'person', text: yes ? `You may do this now: ${what}` : `You may not do this: ${what}. ${text ?? 'Find another way.'}` }]);
      live?.answers.get(d.id)!(option, text);
      return;
    }
    case 'budget':
      allowMore(ctx, task.jobId, actorOf(ctx, by!.by));
      return release(ctx, task, 'same', 'It may use more, so it carries on', by, {}, words);
    case 'dispute': {
      const review = latestReview(ctx, task);
      if (option === 'builder' && review) {
        ctx.store.commit({ type: 'finding.waived', text: 'The findings were let go', actor: actorOf(ctx, by!.by), ...where(task) }, (w) => w.set('review', review, { findings: review.findings.map((f) => (isBlocking(f) ? { ...f, waivedBy: by!.by } : f)) }));
        return release(ctx, task, 'same', 'The builder’s way was chosen', by, {}, words);
      }
      return release(ctx, task, 'building', 'It goes back to the builder', by, {}, [...(option === 'reviewer' ? [{ from: 'person' as const, text: 'The person agrees with the reviewer. Fix every blocking finding.' }] : []), ...words]);
    }
    case 'environment': {
      const ids = (d.payload?.checkId ?? '').split(',').filter(Boolean);
      if (option !== 'fix') {
        // Whoever tries again has changed something, so what failed without the change is looked at afresh too.
        const base = ids.length && task.candidateId ? ctx.store.must('candidate', task.candidateId).baseSha : null;
        for (const r of base ? ctx.store.list('check_result', 'treeSha = ?', base) : []) if (ids.includes(r.checkId) && (r.status === 'fail' || r.status === 'timeout')) ctx.store.commit({ type: 'check.forgotten', text: '', ...where(task) }, (w) => w.set('check_result', r, { status: 'error' }));
        return release(ctx, task, 'same', 'Trying again', by, {}, words);
      }
      const project = ctx.store.must('project', task.projectId);
      const had = Math.max(0, ...task.contract.acceptance.map((c) => Number(/^F(\d+)$/.exec(c.id)?.[1] ?? 0)));
      const added = ids.filter((id) => !task.contract.acceptance.some((c) => c.proof === `check:${id}`))
        .map((id, i) => ({ id: `F${had + i + 1}`, text: `${project.checks.find((c) => c.id === id)?.name ?? 'The check'} passes again`, proof: `check:${id}` as const }));
      return release(ctx, task, 'building', 'The agent will fix the failing check too', by,
        { contract: { ...task.contract, acceptance: [...task.contract.acceptance, ...added] }, contractVersion: task.contractVersion + 1 }, [{ from: 'person', text: 'The check already failed before this change. Fix that too, as part of this task.' }, ...words]);
    }
    default: {
      // Only the merge itself was in trouble, not the work, so the merge is tried again.
      const same = task.phase === 'landing' && option === 'retry' && (task.counters.moved >= LIMITS.moved || !task.feedback.some((f) => !f.note));
      const gone = task.dependsOn.filter((id) => ctx.store.get('task', id)?.phase !== 'dropped');
      return release(ctx, task, same ? 'same' : 'building', option === 'hint' ? 'A hint was given' : 'Trying again', by, { dependsOn: gone }, words);
    }
  }
}

/** Answers to questions that didn't stop the work, passed on once. True when there was one that the builder has to hear. */
export function passOnLateAnswers(ctx: Ctx, task: Task, pass: (live: LiveRun, text: string) => void): boolean {
  let any = false;
  for (const d of decisionsFor(ctx, task.id, 'question')) {
    if (d.status !== 'answered' || wasDone(ctx, `told:${d.id}`)) continue;
    // The work was made with this answer in mind, so there is nothing to change.
    const assumed = task.phase !== 'building' && d.answer!.option === d.suggested && !d.answer!.text, text = `You asked: ${d.title}\nThe answer: ${answerText(d)}`;
    ctx.store.tx(() => {
      if (!once(ctx, `told:${d.id}`) || assumed) return;
      const now = ctx.store.must('task', task.id);
      ctx.store.commit({ type: 'question.answered', text: `Answered: ${oneLine(d.title)}`, actor: actorOf(ctx, d.answer!.by), ...where(now) }, (w) => w.set('task', now, { feedback: [...now.feedback, { from: 'person', at: ctx.store.now().toISOString(), text }] }));
      any = true;
    });
    const live = assumed ? undefined : liveFor(ctx, task.id);
    if (live && !live.stopping && !live.handedIn) pass(live, text);
  }
  return any;
}
