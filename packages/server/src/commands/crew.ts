import type { Agent, AgentRole, EngineId } from '@crewline/protocol';
import { Refused, type Handlers } from '../ports.ts';
import { actor, engineRow } from './shared.ts';

/** Only a builder may change files. */
export const accessFor = (role: AgentRole): Agent['access'] => (role === 'builder' ? 'workspace-write' : 'read-only');

export const crew: Handlers = {
  'agent.save'(s, { id, ...input }, by) {
    const { store, config } = s, engine = input.engine as EngineId;
    if (!engineRow(store, engine)) throw new Refused(422, "Crewline doesn't have that engine.");
    if (config.demo !== (engine === 'demo')) throw new Refused(422, config.demo ? 'In the demo, everyone follows a script. Real engines work once you start Crewline on your own project.' : 'The scripted engine only works in the demo.');
    if (store.list('agent').some((a) => a.id !== id && !a.archivedAt && a.name.toLowerCase() === input.name.toLowerCase())) throw new Refused(409, `There is already someone called ${input.name}.`);
    const next = { ...input, engine, access: accessFor(input.role) };
    const had = id ? store.must('agent', id) : null;
    if (had && had.role !== input.role && openWork(s.store, had.id)) throw new Refused(409, `${had.name} still has open work. Change the role when it's done.`);
    const agent = store.commit({ type: had ? 'agent.changed' : 'agent.added', text: had ? `Changed ${input.name}` : `${input.name} joined the crew`, actor: actor(by) },
      (w) => (had ? w.set('agent', had, next) : w.add('agent', { ...next, paused: false, archivedAt: null })));
    s.supervisor.wake();
    return agent;
  },

  'agent.pause'(s, { id, paused }, by) {
    const had = s.store.must('agent', id);
    const agent = s.store.commit({ type: 'agent.changed', text: paused ? `Paused ${had.name}` : `${had.name} carries on`, actor: actor(by) }, (w) => w.set('agent', had, { paused }));
    s.supervisor.wake();
    return agent;
  },

  'agent.archive'(s, { id, archived }, by) {
    const { store } = s, had = store.must('agent', id);
    if (archived && openWork(store, id)) throw new Refused(409, `${had.name} still has open work. Give it to someone else first.`);
    if (archived && had.role === 'builder' && !store.list('agent').some((a) => a.id !== id && a.role === 'builder' && !a.archivedAt)) throw new Refused(409, `${had.name} is your only builder. Add another first.`);
    const agent = store.commit({ type: 'agent.changed', text: archived ? `${had.name} left the crew` : `${had.name} is back on the crew`, actor: actor(by) }, (w) => {
      if (archived) for (const p of store.list('project')) {
        const was = { builderId: p.builderId, reviewerId: p.reviewerId, plannerId: p.plannerId };
        if (Object.values(was).includes(id)) w.set('project', p, Object.fromEntries(Object.entries(was).map(([k, v]) => [k, v === id ? null : v])));
      }
      return w.set('agent', had, { archivedAt: archived ? store.now().toISOString() : null });
    });
    s.supervisor.wake();
    return agent;
  },
};

const openWork = (store: { one(sql: string, ...a: string[]): unknown }, agentId: string): boolean =>
  !!store.one(`select 1 from task where phase not in ('done', 'dropped') and ? in (json_extract(doc, '$.builderId'), json_extract(doc, '$.reviewerId'))`, agentId)
  || !!store.one(`select 1 from run where agentId = ? and status != 'ended'`, agentId);
