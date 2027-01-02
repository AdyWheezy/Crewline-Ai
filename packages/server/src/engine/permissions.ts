import { redactAll } from '../auth/redact.ts';
import { OPT } from './decisions.ts';
import type { Ctx, LiveRun } from './context.ts';
import { rule } from './policy.ts';
import { decisionsFor, moveTask, once } from './rows.ts';
import { clip } from './text.ts';
import type { Host, PermissionAnswer, PermissionRequest } from './types.ts';

/** For something without a rule, the title is only what the agent calls it. What it really asks for is in the input. */
const say = (req: PermissionRequest): string => req.command ?? req.url ?? (req.kind === 'other' ? [req.title, req.paths?.join(', '), req.input === undefined ? '' : JSON.stringify(req.input, null, 1)].filter(Boolean).join('\n') : req.paths?.join(', ') ?? req.title);

/** One run's gate. Policy first; a person only when it says "ask", and then one question at a time. */
export function hostFor(ctx: Ctx, live: LiveRun): Host {
  let turn: Promise<unknown> = Promise.resolve();
  return {
    decide(req, signal) {
      const ruling = rule(req, { cwd: live.cwd, access: live.access });
      if (ruling.do === 'allow') return Promise.resolve({ allow: true });
      if (ruling.do === 'refuse') return Promise.resolve({ allow: false, reason: ruling.why });
      if (live.run.kind !== 'build') return Promise.resolve({ allow: false, reason: `${ruling.why} Nobody can allow that in this kind of task. Go on without it.` });
      const next = turn.then(() => ask(ctx, live, req, ruling.why, signal));
      turn = next.catch(() => {});
      return next;
    },
  };
}

async function ask(ctx: Ctx, live: LiveRun, raw: PermissionRequest, reason: string, signal: AbortSignal): Promise<PermissionAnswer> {
  const { req, why } = redactAll((t) => ctx.s.vault.redact(t), { req: raw, why: reason }), taskId = live.run.taskId!, what = say(req);
  if (signal.aborted || live.stopping) return { allow: false, reason: 'The run is ending.' };
  if (allowedBefore(ctx, taskId, what)) return { allow: true };
  const task = ctx.store.must('task', taskId);
  if (task.phase !== 'building' || task.hold) return { allow: false, reason: 'This task is waiting for something else. Stop here.', stop: true };

  moveTask(ctx, taskId, { type: 'held', hold: 'permission', reason: why }, {
    type: 'task.held', text: `${live.agent.name} asks for permission`,
    decision: () => ({ kind: 'permission', runId: live.run.id, title: `Allow ${live.agent.name} to do this?`, detail: `${why}\n\n${clip(what, 2000)}`,
      options: [OPT.allow, OPT.allowTask, OPT.deny], allowText: true, payload: { command: what, cwd: live.cwd, ...(req.paths ? { paths: req.paths } : {}) } }),
  });
  const { id } = decisionsFor(ctx, taskId, 'permission')[0]!;
  let settle!: (answer: { option: string; text: string | null } | null) => void;
  const answered = new Promise<{ option: string; text: string | null } | null>((done) => { settle = done; });
  const timer = setTimeout(() => settle(null), ctx.time.permissionMs);
  signal.addEventListener('abort', () => settle(null), { once: true });
  live.answers.set(id, (option, text) => settle({ option, text }));
  live.waiting++;
  try {
    const answer = await answered;
    if (!answer) return { allow: false, reason: 'Nobody has answered yet. Stop here: you will be started again when they do.', stop: true };
    if (!answer.option.startsWith('allow')) return { allow: false, reason: answer.text ? `The person said no: ${answer.text}` : 'The person said no. Find another way, or ask them how to go on.' };
    once(ctx, `grant:${id}`);
    return { allow: true, ...(answer.option === 'allow_task' ? { remember: 'session' as const } : {}) };
  } finally { live.waiting--; live.answers.delete(id); clearTimeout(timer); }
}

/** A yes for the whole task counts for the same command again. A yes for once counts once, even after a restart. */
function allowedBefore(ctx: Ctx, taskId: string, what: string): boolean {
  return decisionsFor(ctx, taskId, 'permission').some((d) => d.status === 'answered' && d.payload?.command === what
    && (d.answer?.option === 'allow_task' || (d.answer?.option === 'allow' && once(ctx, `grant:${d.id}`))));
}
