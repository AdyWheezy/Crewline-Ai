import type { AgentProvider } from '@crewline/protocol';
import { readBrief } from './brief.ts';
import { build } from './build.ts';
import { canAsk, ONLY_SCRIPTS, plan } from './plan.ts';
import { review } from './review.ts';
import { createScriptedProvider } from './scripted.ts';
import type { Script } from './scripted.ts';
import { Denied } from './stage.ts';
import { oneLine } from '../shared/index.ts';

export { createDemoProject } from '../../demo-project/create.ts';
export { REQUESTS as DEMO_REQUESTS } from './requests.ts';
export { createScriptedProvider } from './scripted.ts';
export type { Script, ScriptedOptions } from './scripted.ts';
export { Denied, Stopped } from './stage.ts';
export type { Stage } from './stage.ts';

/**
 * The scripted engine behind the demo. No AI and no network, but everything it does is real: files, commits, test runs and
 * calls to Crewline. `speed` is 1 for a pace that is pleasant to watch, more for faster, and 0 for no waiting at all.
 */
export function createDemoProvider(speed: number): AgentProvider {
  return createScriptedProvider('demo', act, {
    label: 'Demo', speed, tier: 'demo',
    setup: { install: 'Nothing to install. Demo agents follow scripts and use no AI.', docs: '' },
  });
}

const act: Script = async (agent) => {
  const reply = await agent.call('get_brief');
  if (reply.isError) throw new Error(`There was no brief. ${reply.text}`.trim());
  const brief = readBrief(reply.text, agent.prompt);
  try {
    if (brief.kind === 'plan') return await answered(agent, await plan(agent, brief));
    if (brief.kind === 'review') return await answered(agent, await review(agent, brief));
    if (brief.kind === 'chat') return `I'm a demo agent. ${ONLY_SCRIPTS}, so I can't really talk this through. What I can do is ${canAsk()}.`;
    return await answered(agent, await build(agent, brief));
  } catch (err) {
    if (!(err instanceof Denied) || brief.kind === 'review') throw err;
    await agent.call('report_blocked', { reason: `I wasn't allowed to do something my script needs: ${oneLine(err.message, 600)}`, tried: [] });
    return "I wasn't allowed to do that, so I stopped.";
  }
};

/** Words that came in along the way get an honest answer, not silence. */
async function answered(agent: Parameters<Script>[0], last: string): Promise<string> {
  const notes = agent.notes.splice(0);
  return notes.length ? `${last} I also saw your note, "${oneLine(notes.at(-1)!, 80)}". ${ONLY_SCRIPTS}, so I couldn't act on it.` : last;
}
