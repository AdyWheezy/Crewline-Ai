import type { Member } from '@crewline/protocol';
import { Refused, type Services, type Supervisor } from '../ports.ts';
import { TIMING, type Ctx, type Timing } from './context.ts';
import { undo } from './frozen.ts';
import { recover } from './recovery.ts';
import { moveTask, personActor } from './rows.ts';
import { say } from './say.ts';
import { tick } from './scheduler.ts';
import { agentCall } from './tools.ts';
import { oneLine, problem } from './text.ts';

export { createDoor, type Door } from './door.ts';
export { TIMING, type Timing } from './context.ts';
export { tidyUp } from './tidy.ts';

/**
 * The supervisor. `services` may be filled in after this returns (it and the door need each other), but has to be
 * complete before start().
 */
export function createSupervisor(services: Omit<Services, 'supervisor'>, timing: Partial<Timing> = {}): Supervisor {
  const s = services as Services, time = { ...TIMING, ...timing };
  let soon: NodeJS.Immediate | null = null, timer: NodeJS.Timeout | null = null, started = false, stopListening: (() => void) | null = null;
  const ctx: Ctx = {
    s, store: services.store, time, ops: new Map(), live: new Map(), notBefore: new Map(), errors: new Map(), orphans: new Map(), stopping: false,
    now: () => services.store.now().getTime(),
    wake() {
      if (!started || ctx.stopping || soon) return;
      soon = setImmediate(() => { soon = null; look(); });
    },
  };
  let alarm: NodeJS.Timeout | null = null;
  const look = (): void => {
    if (ctx.stopping) return;
    try { tick(ctx); } catch (err) { s.log('error', 'The supervisor could not look at everything', { error: err instanceof Error ? err.stack : problem(err) }); }
    // Come back exactly when the next wait is over, not only at the next regular look.
    const now = ctx.now();
    for (const [key, at] of ctx.notBefore) if (at <= now) ctx.notBefore.delete(key);
    const next = Math.min(...ctx.notBefore.values(), ...ctx.store.list('task', `phase not in ('done', 'dropped')`).flatMap((t) => (t.hold?.until && Date.parse(t.hold.until) > now ? [Date.parse(t.hold.until)] : [])));
    if (alarm) clearTimeout(alarm);
    alarm = Number.isFinite(next) && next - now < time.tickMs ? setTimeout(ctx.wake, next - now + 5) : null;
    alarm?.unref();
  };

  return {
    async start() {
      if (started) return;
      ctx.stopping = false;
      await recover(ctx);
      started = true;
      stopListening = ctx.store.onEvent((e) => {
        // What the supervisor and the agents write can't surprise it. What people write can.
        if (e.actor.kind === 'person' || /^(?:task\.|decision\.|candidate\.|landing\.|project\.|plan\.|attempt\.exhausted|question\.)/.test(e.type) && e.type !== 'task.activity') ctx.wake();
      });
      timer = setInterval(ctx.wake, time.tickMs);
      timer.unref();
      ctx.wake();
    },
    async stop() {
      ctx.stopping = true;
      started = false;
      stopListening?.();
      if (timer) clearInterval(timer);
      if (alarm) clearTimeout(alarm);
      if (soon) { clearImmediate(soon); soon = null; }
      for (const l of ctx.live.values()) l.stop('interrupted', 'Crewline was closed.');
      for (const o of ctx.ops.values()) if (o.kind !== 'build') o.abort.abort();
      await Promise.all([...ctx.ops.values()].map((o) => o.done));
    },
    wake: () => ctx.wake(),
    async stopRun(runId, by) {
      const run = ctx.store.must('run', runId), live = ctx.live.get(runId);
      if (run.taskId) {
        const actor = personActor(by), task = ctx.store.must('task', run.taskId);
        if (task.hold?.kind === 'permission') moveTask(ctx, task.id, { type: 'released', to: 'same', byPerson: true }, { type: 'task.released', text: 'The request is dropped', actor });
        const now = ctx.store.must('task', run.taskId);
        // A new builder or a paused job has its own reason to wait, or none.
        if (now.phase === 'building' && !now.hold && now.builderId === run.agentId && !ctx.store.must('job', now.jobId).paused) moveTask(ctx, now.id, { type: 'held', hold: 'paused', reason: `${by.name} stopped it.` }, { type: 'task.stopped', text: `${by.name} stopped “${now.title}”`, actor, patch: { activity: 'Stopped. The work is kept', activityAt: ctx.store.now().toISOString() } });
      }
      live?.stop('cancelled', `${by.name} stopped it.`);
      await [...ctx.ops.values()].find((o) => o.kind === 'build' && o.subject === run.taskId)?.done;
      ctx.wake();
    },
    say: (jobId, taskId, messageId) => say(ctx, jobId, taskId, messageId),
    agentCall: (runId, epoch, tool, input) => agentCall(ctx, runId, epoch, tool, input).catch((err: unknown) => {
      if (err instanceof Refused) return { text: err.message, isError: true };
      s.log('error', 'An agent tool failed', { tool, error: err instanceof Error ? err.stack : problem(err) });
      return { text: `Something went wrong inside Crewline, and nothing was changed: ${oneLine(problem(err), 200)} Try once more.`, isError: true };
    }),
    revert: (landingId: string, by: Member) => undo(ctx, landingId, by),
  };
}
