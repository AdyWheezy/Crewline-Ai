import type { SubmitPlan } from '@crewline/protocol/agent-tools';
import { oneLine } from '../shared/index.ts';
import { testCheck } from './brief.ts';
import type { Brief } from './brief.ts';
import { monthEnd } from './parts/month-end.ts';
import type { Part } from './parts/part.ts';
import { REQUESTS, requestFor, slug } from './requests.ts';
import type { Request } from './requests.ts';
import type { Stage } from './stage.ts';

type Criterion = SubmitPlan['acceptance'][number];

export const notePath = (request: string): string => `docs/requests/${slug(request)}.md`;
export const ONLY_SCRIPTS = 'Demo agents only follow scripts';
export const canAsk = (): string => REQUESTS.map((r) => `"${r.ask}"`).join(', ');

export async function plan(agent: Stage, brief: Brief): Promise<string> {
  const ask = brief.request || brief.goal || brief.title;
  await agent.say("I'll look around before I suggest anything.");
  if (await agent.peek('README.md') !== null) await agent.read('README.md');
  const request = await requestFor(ask, (path) => agent.peek(path));
  if (request && request.parts.length > 1) { await agent.read('src/tasks.js'); await agent.read('src/dates.js'); await agent.run('node', ['--test']); }
  if (request) await agent.think(request.thinking);
  const made = request ? planFor(request, testCheck(brief)) : notePlan(ask);
  await agent.say(request?.intro ?? `${ONLY_SCRIPTS}, and there is none for this request. I can write it down in the project, so nothing is lost and you can see how a change travels from here to your main branch. To see real changes, try ${canAsk()}.`);
  const reply = await agent.call('submit_plan', made);
  if (reply.isError) {
    // A plan that was refused twice in the same words would only go round in circles.
    await agent.call('report_blocked', { reason: 'The plan was not accepted, and I only have this one.', tried: [oneLine(reply.text, 380) || 'Handing in the plan'] });
    return 'My plan was not accepted, and as a demo agent I only have this one.';
  }
  return 'The plan is ready for you.';
}

export function planFor(request: Request, check: string | null): SubmitPlan {
  // Without a check that runs the tests, a test on its own proves nothing, so a person has to look.
  const criterion = (c: Part['acceptance'][number]): Criterion => ({ id: c.id, text: c.text, proof: !check ? 'person' : c.proof === 'check' ? `check:${check}` : c.proof });
  const only = request.parts.length === 1;
  return {
    title: request.title, goal: request.goal, decisions: request.decisions, notDoing: request.notDoing,
    acceptance: request.parts.flatMap((p) => p.acceptance.filter((c) => only || c.id !== 'A2' || p.key !== 'fix').map(criterion)).map((c, i) => ({ ...c, id: `J${i + 1}` })),
    tasks: request.parts.map((p, i) => ({
      key: p.key, title: p.title, goal: p.goal, acceptance: p.acceptance.map(criterion), outOfScope: p.outOfScope ?? [], expectedPaths: p.paths,
      provides: p.provides ?? [], consumes: [], // Everything waits for a failing test, because nothing can be merged while it fails.
      dependsOn: i > 0 && request.parts[0] === monthEnd ? [monthEnd.key] : [], risk: p.risk,
    })),
  };
}

function notePlan(ask: string): SubmitPlan {
  const path = notePath(ask);
  const acceptance: Criterion[] = [{ id: 'A1', text: `The request is written down in ${path}, and it says clearly that it has not been built`, proof: 'person' }];
  return {
    title: `Write down: ${oneLine(ask, 60)}`, goal: `Keep the request "${oneLine(ask, 200)}" in the project, without building it.`, acceptance: acceptance.map((c) => ({ ...c, id: 'J1' })),
    notDoing: ['Building it. Demo agents only follow scripts'], decisions: [],
    tasks: [{ key: 'note', title: `Write down: ${oneLine(ask, 100)}`, goal: `Write the request down in ${path}. The request: ${oneLine(ask, 3000)}`, acceptance, outOfScope: ['Building it'], expectedPaths: [path], provides: [], consumes: [], dependsOn: [], risk: 'low' }],
  };
}
