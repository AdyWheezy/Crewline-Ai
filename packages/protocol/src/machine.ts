import type { Counters, HoldKind, Phase, Task } from './domain.ts';

/**
 * How a task moves. Pure: no clock, no database, no model.
 * A model's words never move a task. Only one of these events does, and only code sends them.
 * After every automatic step backwards a counter goes up, and only a person puts counters back to zero,
 * so with nobody watching a task always ends in done, a decision or a hold.
 */
export const LIMITS: Counters = { attempts: 2, repairs: 3, reviews: 2, ejects: 2, moved: 5, infra: 3 };
export const ZERO: Counters = { attempts: 0, repairs: 0, reviews: 0, ejects: 0, moved: 0, infra: 0 };

export type TaskEvent =
  | { type: 'approved' }
  | { type: 'slot.granted' }
  | { type: 'candidate.submitted'; candidateId: string }
  | { type: 'run.infra' }
  | { type: 'attempt.exhausted'; reason: string }
  | { type: 'checks.passed'; review: boolean; autoLand: boolean }
  | { type: 'checks.failed' }
  | { type: 'checks.unrunnable'; reason: string }
  | { type: 'review.clear'; autoLand: boolean }
  | { type: 'review.blocking' }
  | { type: 'person.approved'; candidateId: string }
  | { type: 'person.requested_changes' }
  /** A person changed the checks, so what was proved before says nothing about the checks as they are now. */
  | { type: 'proof.stale' }
  /** It was going to merge by itself, but the project no longer allows that. */
  | { type: 'approval.needed' }
  | { type: 'landed' }
  | { type: 'ejected'; reason: string }
  | { type: 'base.moved' }
  | { type: 'held'; hold: HoldKind; reason: string; until?: string }
  | { type: 'released'; to: 'same' | 'building'; byPerson: boolean }
  | { type: 'dropped' };

export type Move = { phase: Phase; hold: { kind: HoldKind; reason: string; until: string | null } | null; counters: Counters; candidateId: string | null };
export class IllegalMove extends Error {
  constructor(task: Pick<Task, 'phase' | 'hold'>, event: TaskEvent) {
    super(`A task that is ${task.phase}${task.hold ? ` (held: ${task.hold.kind})` : ''} can't take "${event.type}".`);
    this.name = 'IllegalMove';
  }
}

type State = Pick<Task, 'phase' | 'counters' | 'candidateId'> & { hold: { kind: HoldKind; reason: string; until: string | null } | null };
const CLOSED: readonly Phase[] = ['done', 'dropped'];

export function move(task: State, event: TaskEvent): Move {
  const now: Move = { phase: task.phase, hold: task.hold, counters: task.counters, candidateId: task.candidateId };
  const no = (): never => { throw new IllegalMove(task as Task, event); };
  const to = (phase: Phase, patch: Partial<Move> = {}): Move => ({ ...now, phase, hold: null, ...patch });
  const hold = (kind: HoldKind, reason: string, until: string | null = null): Move => ({ ...now, hold: { kind, reason, until } });
  /** One counted step back to the builder, or a hold when the count is used up. */
  const back = (key: 'repairs' | 'reviews' | 'ejects', kind: HoldKind, reason: string): Move =>
    task.counters[key] < LIMITS[key]
      ? to('building', { counters: { ...task.counters, [key]: task.counters[key] + 1 } })
      : hold(kind, reason);

  if (CLOSED.includes(task.phase)) return no();
  if (event.type === 'dropped') return to('dropped');
  if (event.type === 'released') {
    if (!task.hold) return no();
    const counters = event.byPerson ? ZERO_KEEP_ATTEMPT(task.counters) : task.counters;
    const early = task.phase === 'draft' || task.phase === 'ready';
    return to(event.to === 'building' && !early ? 'building' : task.phase, { counters });
  }
  if (event.type === 'held') return task.hold ? no() : hold(event.hold, event.reason, event.until ?? null);
  if (task.hold) return no();
  // A person can want something else for as long as it isn't merged. Nothing they said is left behind.
  if (event.type === 'person.requested_changes' && ['proving', 'reviewing', 'approving', 'landing'].includes(task.phase)) return to('building', { counters: ZERO_KEEP_ATTEMPT(task.counters) });
  if (event.type === 'proof.stale' && ['reviewing', 'approving', 'landing'].includes(task.phase)) return to('proving');

  switch (task.phase) {
    case 'draft':
      if (event.type === 'approved') return to('ready');
      return no();
    case 'ready':
      if (event.type === 'slot.granted') return to('building', { counters: { ...task.counters, attempts: task.counters.attempts + 1 } });
      return no();
    case 'building':
      if (event.type === 'candidate.submitted') return to('proving', { candidateId: event.candidateId, counters: { ...task.counters, infra: 0 } });
      if (event.type === 'run.infra')
        return task.counters.infra < LIMITS.infra
          ? to('building', { counters: { ...task.counters, infra: task.counters.infra + 1 } })
          : hold('stuck', 'The agent kept failing to run.');
      if (event.type === 'attempt.exhausted')
        return task.counters.attempts < LIMITS.attempts
          ? to('building', { counters: { ...task.counters, attempts: task.counters.attempts + 1 } })
          : hold('stuck', event.reason);
      return no();
    case 'proving':
      if (event.type === 'checks.passed') return to(event.review ? 'reviewing' : event.autoLand ? 'landing' : 'approving');
      if (event.type === 'checks.failed') return back('repairs', 'stuck', 'The checks still fail after three repairs.');
      if (event.type === 'checks.unrunnable') return hold('environment', event.reason);
      return no();
    case 'reviewing':
      if (event.type === 'review.clear') return to(event.autoLand ? 'landing' : 'approving');
      if (event.type === 'review.blocking') return back('reviews', 'dispute', 'The builder and the reviewer still disagree after two rounds.');
      return no();
    case 'approving':
      if (event.type === 'person.approved') return event.candidateId === task.candidateId ? to('landing') : no();
      return no();
    case 'landing':
      if (event.type === 'landed') return to('done');
      if (event.type === 'approval.needed') return to('approving');
      if (event.type === 'ejected') return back('ejects', 'stuck', event.reason);
      if (event.type === 'base.moved')
        return task.counters.moved < LIMITS.moved
          ? to('landing', { counters: { ...task.counters, moved: task.counters.moved + 1 } })
          : hold('stuck', 'The branch kept moving while this was being merged.');
      return no();
    default:
      return no();
  }
}

/** A person stepping in clears every count. The attempt itself carries on, so it counts as the first. */
function ZERO_KEEP_ATTEMPT(c: Counters): Counters { return { ...ZERO, attempts: Math.min(c.attempts, 1) }; }

/** The five words a person sees. Worked out, never stored. */
export type Face = 'waiting' | 'working' | 'needs_you' | 'done' | 'stopped';
export function face(task: { phase: Phase; hold: { kind: HoldKind } | null }): Face {
  if (task.phase === 'done') return 'done';
  if (task.phase === 'dropped') return 'stopped';
  if (task.hold) return task.hold.kind === 'paused' ? 'stopped' : task.hold.kind === 'limit' ? 'waiting' : 'needs_you';
  if (task.phase === 'approving') return 'needs_you';
  if (task.phase === 'draft' || task.phase === 'ready') return 'waiting';
  return 'working';
}

/** Where a strand has reached, 0 to 4: plan, build, check, merge, on main. */
export function reach(task: Pick<Task, 'phase'>): number {
  switch (task.phase) {
    case 'draft': case 'ready': return 0.5;
    case 'building': return 1.5;
    case 'proving': return 2.3;
    case 'reviewing': return 2.7;
    case 'approving': return 3;
    case 'landing': return 3.5;
    case 'done': return 4;
    case 'dropped': return 0;
  }
}
