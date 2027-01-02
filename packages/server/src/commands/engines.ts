import type { Engine, EngineId } from '@crewline/protocol';
import { engineRowId } from '../engines.ts';
import { Refused, type Handlers, type Services } from '../ports.ts';
import { actor, engineRow, given } from './shared.ts';

const must = (s: Services, id: string): Engine => {
  const row = engineRow(s.store, id);
  if (!row) throw new Refused(404, "Crewline doesn't have that engine.");
  return row;
};

export const engines: Handlers = {
  async 'engine.check'(s, { engine }) {
    if (!must(s, engine).enabled) throw new Refused(409, 'That engine is turned off.');
    await s.engines.probe(engine as EngineId);
    s.supervisor.wake();
    return must(s, engine);
  },

  async 'engine.save'(s, { engine, enabled, label, ...config }, by) {
    const had = engineRow(s.store, engine), custom = engine.startsWith('acp:'), at = engine as EngineId;
    if (!had && !custom) throw new Refused(404, "Crewline doesn't have that engine.");
    if (!had && !config.command) throw new Refused(422, 'Enter the command that starts it.');
    if (!custom && config.command) throw new Refused(422, 'Only custom engines have a command of their own.');
    const name = label ?? had?.label ?? engine.slice(4);
    s.store.commit({ type: had ? 'engine.changed' : 'engine.added', text: `${had ? (had.enabled === enabled ? 'Changed' : enabled ? 'Turned on' : 'Turned off') : 'Added'} ${name}`, actor: actor(by) }, (w) => {
      if (had) w.set('engine', had, { enabled, ...(custom ? { label: name } : {}), config: { ...had.config, ...given(config) } });
      else w.add('engine', { id: engineRowId(at), engine: at, label: name, tier: 'experimental', enabled, config: given(config), setup: { install: '', docs: '' }, probe: null, probedAt: null, limits: [] });
    });
    s.engines.reload();
    if (enabled) await s.engines.probe(at);
    s.supervisor.wake();
    return must(s, engine);
  },
};
