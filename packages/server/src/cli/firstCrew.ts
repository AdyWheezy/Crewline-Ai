import type { AgentRole, Engine, EngineId } from '@crewline/protocol';
import { accessFor } from '../commands/crew.ts';
import { isReady } from '../commands/system.ts';
import type { Services } from '../ports.ts';

/** Best supported first. */
const ORDER: readonly EngineId[] = ['claude', 'codex', 'opencode'];
const rank = (e: Engine): number => { const at = ORDER.indexOf(e.engine); return at < 0 ? ORDER.length : at; };

/** Who works on what in a new workspace. A second engine reviews if there is one, because it misses different things than the first. */
export function chooseEngines(engines: Engine[]): { builder: EngineId; reviewer: EngineId } | null {
  const ready = engines.filter((e) => e.engine !== 'demo' && isReady(e)).sort((a, b) => rank(a) - rank(b));
  const builder = ready[0], reviewer = ready[1] ?? builder;
  return builder && reviewer ? { builder: builder.engine, reviewer: reviewer.engine } : null;
}

const NAMES: Record<AgentRole, string> = { builder: 'Builder', reviewer: 'Reviewer', planner: 'Planner' };
/** Only ever once, in a workspace where nobody has added anyone. Does nothing until an engine is ready, so it can be tried again. */
export function addFirstCrew({ store }: Pick<Services, 'store'>): boolean {
  if (store.one('select 1 from agent')) return false;
  const pick = chooseEngines(store.list('engine'));
  if (!pick) return false;
  store.commit({ type: 'crew.started', text: 'Your first crew is ready' }, (w) => {
    for (const role of ['builder', 'reviewer', 'planner'] as const)
      w.add('agent', { name: NAMES[role], role, engine: role === 'reviewer' ? pick.reviewer : pick.builder, model: null, effort: null, instructions: '', access: accessFor(role), paused: false, archivedAt: null });
  });
  return true;
}
