import { AGENT_TOOLS, type AgentToolName, type SubmitPlan, type SubmitReview, type SubmitWork } from '@crewline/protocol/agent-tools';
import type { z } from 'zod';
import { redactAll } from '../auth/redact.ts';
import { briefFor } from './brief.ts';
import type { Ctx, LiveRun } from './context.ts';
import { OPT } from './decisions.ts';
import { planProblems } from './planRules.ts';
import { agentActor, moveTask, raise } from './rows.ts';
import { takeNotes } from './runs.ts';
import { refuse, submitWork, type Reply } from './submit.ts';
import { oneLine } from './text.ts';

/**
 * One call from an agent. The run and its epoch come from the token, never from what the agent writes, so an old run
 * that wakes up again is refused here. None of these can approve, merge or reach another agent. Secrets are taken out here,
 * once and from all of it, so whatever is done with it further on can't put one in an event, a plan or a decision.
 */
export async function agentCall(ctx: Ctx, runId: string, epoch: number, tool: string, input: unknown): Promise<Reply> {
  const live = ctx.live.get(runId), gone: Reply = { text: 'This run is over, so nothing was changed. Stop here.', isError: true, endTurn: true };
  if (!live || live.stopping || live.handedIn || live.run.epoch !== epoch) return gone;
  if (live.run.attemptId && ctx.store.get('attempt', live.run.attemptId)?.epoch !== epoch) return gone;
  if (!Object.hasOwn(AGENT_TOOLS, tool)) return refuse(`There is no tool called ${oneLine(tool, 40)}.`);
  const def = AGENT_TOOLS[tool as AgentToolName];
  if (!(def.kinds as readonly string[]).includes(live.run.kind)) return refuse(`${tool} isn't for this kind of work.`);
  const parsed = def.input.safeParse(input ?? {});
  if (!parsed.success) return refuse(`That wasn't understood, so nothing was changed:\n${parsed.error.issues.slice(0, 8).map((i) => `- ${i.path.join('.') || 'input'}: ${i.message}`).join('\n')}`);
  live.handing = tool.startsWith('submit');
  const reply = await handle(ctx, live, tool as AgentToolName, redactAll((t) => ctx.s.vault.redact(t), parsed.data)).finally(() => { live.handing = false; });
  if (reply.endTurn) live.finishSoon();
  // Any answer is a chance to pass on what a person said while the agent was busy.
  else if (live.notes.length) { const said = takeNotes(ctx, live); reply.text += `\n\n${said.text}`; reply.images = [...(reply.images ?? []), ...said.images]; }
  return reply;
}

async function handle(ctx: Ctx, live: LiveRun, tool: AgentToolName, data: unknown): Promise<Reply> {
  switch (tool) {
    case 'get_brief': { const brief = briefFor(ctx, live); for (const f of brief.feedback) live.told.add(f.text); return { text: JSON.stringify(brief, null, 1) }; }
    case 'set_checklist': return checklist(ctx, live, (data as z.output<typeof AGENT_TOOLS.set_checklist.input>).items);
    case 'ask': return ask(ctx, live, data as z.output<typeof AGENT_TOOLS.ask.input>);
    case 'report_blocked': return blocked(ctx, live, data as z.output<typeof AGENT_TOOLS.report_blocked.input>);
    case 'submit': return submitWork(ctx, live, data as SubmitWork);
    case 'submit_plan': return plan(ctx, live, data as SubmitPlan);
    case 'submit_review': live.review = data as SubmitReview; return { text: 'Thank you. That is all.', endTurn: true };
  }
}

function plan(ctx: Ctx, live: LiveRun, input: SubmitPlan): Reply {
  if (live.notes.length) return refuse('Read this first, and call submit_plan again with a plan that fits it.');
  const problems = planProblems(input, ctx.store.must('project', live.run.projectId));
  if (!problems.length) { live.plan = input; return { text: 'Thank you. The plan is in.', endTurn: true }; }
  if (live.planTries++) return { text: `The plan still doesn't hold together:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nStop here.`, isError: true, endTurn: true };
  return refuse(`The plan doesn't hold together yet:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nFix that and call submit_plan once more.`);
}

function checklist(ctx: Ctx, live: LiveRun, items: { text: string; done: boolean }[]): Reply {
  const { store } = ctx, task = store.must('task', live.run.taskId!);
  if (JSON.stringify(items) !== JSON.stringify(task.checklist))
    store.commit({ type: 'task.checklist', text: `${live.agent.name} updated the checklist`, actor: agentActor(live.agent), projectId: task.projectId, jobId: task.jobId, taskId: task.id }, (w) => w.set('task', task, { checklist: items }));
  return { text: 'Noted.' };
}

function ask(ctx: Ctx, live: LiveRun, q: { question: string; options: string[]; suggested: string | null; why: string; blocking: boolean }): Reply {
  const { store } = ctx, { run } = live, scope = { projectId: run.projectId, jobId: run.jobId, taskId: run.taskId };
  const options = q.options.map((label, i) => ({ id: `a${i + 1}`, label })), suggested = options[q.options.findIndex((o) => o === q.suggested)]?.id ?? null;
  const title = q.question;
  const decision = { kind: 'question' as const, runId: run.id, title, options, suggested, allowText: true,
    detail: [q.why, q.blocking ? '' : `${live.agent.name} carries on meanwhile${q.suggested ? `, assuming: ${q.suggested}` : ''}.`].filter(Boolean).join('\n\n') };
  const again = store.list('decision', `jobId = ? and status = 'open'`, run.jobId).some((d) => d.kind === 'question' && d.taskId === run.taskId && d.title === title);
  if (again && !q.blocking) return { text: 'That was asked already. Carry on for now.' };
  if (q.blocking && run.kind === 'build') {
    const task = store.must('task', run.taskId!);
    if (task.phase !== 'building' || task.hold) return refuse('This task is waiting for something else already. Stop here.');
    moveTask(ctx, task.id, { type: 'held', hold: 'question', reason: title }, { type: 'question.asked', text: `${live.agent.name} asks: ${oneLine(title, 200)}`, actor: agentActor(live.agent), decision: () => decision });
  } else {
    store.commit({ type: 'question.asked', text: `${live.agent.name} asks: ${oneLine(title, 200)}`, actor: agentActor(live.agent), ...scope }, (w) => raise(w, scope, decision));
  }
  return q.blocking ? { text: 'The person has been asked. Stop here: you will be started again with the answer.', endTurn: true }
    : { text: `The person has been asked. Carry on${q.suggested ? ` with “${q.suggested}”` : ' with your best guess'}. The answer is passed on if it comes in time, and your assumption is shown when the work is approved.` };
}

function blocked(ctx: Ctx, live: LiveRun, b: { reason: string; tried: string[] }): Reply {
  const { store } = ctx, { run } = live, detail = [b.reason, b.tried.length ? `Already tried:\n${b.tried.map((t) => `- ${t}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
  const reply: Reply = { text: 'The person will have a look. Stop here: you will be started again when there is news.', endTurn: true };
  if (run.kind === 'plan') {
    const scope = { projectId: run.projectId, jobId: run.jobId };
    store.commit({ type: 'question.asked', text: `${live.agent.name} can't plan this yet`, actor: agentActor(live.agent), ...scope }, (w) => raise(w, scope, { kind: 'question', runId: run.id, title: `${live.agent.name} can't plan this yet. What should it know?`, detail, options: [], allowText: true }));
    return reply;
  }
  const task = store.must('task', run.taskId!);
  if (task.phase !== 'building' || task.hold) return refuse('This task is waiting for something else already. Stop here.');
  moveTask(ctx, task.id, { type: 'held', hold: 'stuck', reason: oneLine(detail, 300) }, { type: 'task.blocked', text: `${live.agent.name} can't go on: ${oneLine(b.reason, 200)}`, actor: agentActor(live.agent),
    decision: () => ({ kind: 'stuck', runId: run.id, title: `${live.agent.name} can't go on with “${task.title}”`, detail, options: [OPT.hint, OPT.retry, OPT.drop], suggested: 'hint', allowText: true }) });
  return reply;
}
