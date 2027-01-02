import type { SubmitReview } from '@crewline/protocol/agent-tools';
import { oneLine } from '../shared/index.ts';
import type { Brief } from './brief.ts';
import { matching } from './build.ts';
import type { Raised } from './parts/part.ts';
import { partsFor } from './requests.ts';
import { Denied } from './stage.ts';
import type { Stage } from './stage.ts';

/** Looks at what is really in the folder. A fixed problem is gone the next time without anybody having to remember it. */
export async function review(agent: Stage, brief: Brief): Promise<string> {
  const look = (path: string): Promise<string | null> => agent.peek(path);
  const known = partsFor(brief), states = await Promise.all(known.map((p) => p.state(look)));
  const parts = known.filter((_, i) => states[i] === 'done' || states[i] === 'begun');

  await agent.say("I'll read the change first, then run the tests myself.");
  await agent.run('git', ['show', '--stat', '--format=%s', 'HEAD']).catch(skipDenied);
  const files = [...new Set(parts.flatMap((p) => p.paths))].filter((p) => /\.(js|html)$/.test(p)).slice(0, 3);
  for (const file of files) await agent.read(file);
  const ran = parts.length ? await agent.run('node', ['--test']).catch(skipDenied) : null;
  const passed = ran?.code === 0;

  const raised: Raised[] = (await Promise.all(parts.map((p) => p.review(look)))).flat();
  const blocking = raised.filter((r) => r.severity === 'blocking');
  const broken = new Set<string>();
  const findings = raised.map((r): SubmitReview['findings'][number] => {
    const own = parts.flatMap((p) => p.acceptance).find((a) => a.id === r.criterion);
    const id = r.criterion ? brief.criteria.find((c) => c.text === own?.text)?.id ?? brief.criteria.find((c) => c.id === r.criterion)?.id : undefined;
    if (id && r.severity === 'blocking') broken.add(id);
    return { severity: r.severity, topic: 'correctness', file: r.file, line: r.line, claim: r.claim, evidence: id ? { kind: 'criterion', detail: `${id} ${r.why}` } : { kind: 'reasoning', detail: r.why } };
  });
  const criteria = brief.criteria.slice(0, 20).map((c) => {
    const seen = matching(parts, c)?.seen;
    if (broken.has(c.id)) return { id: c.id, met: false, evidence: 'Not for a task that is due today. See the finding.' };
    return { id: c.id, met: Boolean(seen) || !parts.length, evidence: seen ?? (parts.length ? 'My script says nothing about this one, so please look at it yourself.' : 'The change only writes the request down, and says it has not been built.') };
  });

  if (blocking.length) await agent.say(`Mostly good, with one real problem. ${blocking[0]!.claim}`);
  else if (raised.length) await agent.say(`This does what was asked. One thing for later: ${lower(raised[0]!.claim)}`);
  else await agent.say(parts.length ? `This does what was asked${passed ? ', and every test passes here too' : ''}. I have nothing to add.` : 'A short note and nothing else. It is honest about not having built anything.');
  const reply = await agent.call('submit_review', { criteria, findings } satisfies SubmitReview);
  return reply.isError ? `My review was not accepted. It said: ${oneLine(reply.text, 200)}` : 'That is my review.';
}

function skipDenied(err: unknown): null { if (err instanceof Denied) return null; throw err; }
const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);
