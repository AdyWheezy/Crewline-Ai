import type { SubmitWork } from '@crewline/protocol/agent-tools';
import { oneLine } from '../shared/index.ts';
import { testCheck } from './brief.ts';
import type { Brief } from './brief.ts';
import { remember } from './memory.ts';
import type { Memory } from './memory.ts';
import { fixesMonthEnd, monthEnd } from './parts/month-end.ts';
import type { Job, Made, Part } from './parts/part.ts';
import { notePath, ONLY_SCRIPTS } from './plan.ts';
import { partsFor } from './requests.ts';
import type { Stage } from './stage.ts';

export async function build(agent: Stage, brief: Brief): Promise<string> {
  const memory = await remember(agent);
  await startClean(agent, brief, memory);
  const look = (path: string): Promise<string | null> => agent.peek(path);
  const parts = partsFor(brief);
  const states = await Promise.all(parts.map((p) => p.state(look)));
  const scripted = parts.length > 0 && !states.includes('no');
  const left = scripted ? parts.filter((_, i) => states[i] !== 'done') : [];
  const checklist = left.length === 1 ? left[0]!.checklist : left.map((p) => p.title);
  const job: Job = {
    brief, careful: parts.length > 1,
    async tick(done) { if (parts.length === 1) await show(agent, checklist, done); },
    commit: (message, files) => commit(agent, message, files),
    async asked(question) { const had = memory.asked.includes(question); if (!had) { memory.asked.push(question); await memory.save(); } return had; },
  };

  if (left.length) {
    if (!brief.feedback.length && !brief.findings.length) await show(agent, checklist, 0);
    if (!parts.includes(monthEnd)) await repairMonthEnd(agent);
    const made: Made[] = [];
    for (const [i, part] of left.entries()) {
      const one = await part.build(agent, job);
      if (!one) return "I'll carry on as soon as you have chosen.";
      made.push(one);
      if (parts.length > 1) await show(agent, checklist, i + 1);
    }
    return handIn(agent, brief, memory, join(made));
  }

  // An answer to a question of its own is part of the script, not something new to write down.
  const ahead = memory.head !== memory.base, fromPerson = brief.feedback.filter((f) => f.from === 'person' && !f.text.startsWith('You asked: ')).at(-1);
  // Also when it was cut off between mending what came back and handing that in.
  if (ahead && !fromPerson && (memory.head !== memory.handed || (!brief.feedback.length && !brief.findings.length))) return handIn(agent, brief, memory, { summary: scripted ? parts.map((p) => p.goal).join(' ') : noteSummary(brief), startHere: [] });
  if (ahead && !fromPerson) return blocked(agent, brief);
  return writeDown(agent, brief, memory, fromPerson && ahead ? fromPerson.text : null, scripted);
}

/**
 * A script can't tell half a change from a whole one, so what it was writing when it was cut off is put back and written again.
 * The same when its work clashes with a newer version: it does its part again on top of that one.
 */
async function startClean(agent: Stage, brief: Brief, memory: Memory): Promise<void> {
  const newest = brief.feedback.map((f) => (f.from === 'landing' ? / as the branch (\S+)\. /.exec(f.text)?.[1] : undefined)).findLast(Boolean);
  const half = (await agent.quietly('git', ['status', '--porcelain'])).output.trim();
  if (!half && !newest) return;
  await agent.say(newest ? "Somebody else's work was merged first, and mine clashes with it. I'll do my part again on top of theirs." : "I was cut off in the middle of a change. I'll put the files back and do that part again.");
  const back = await agent.run('git', ['reset', '-q', '--hard', newest ?? 'HEAD']);
  if (back.code !== 0) throw new Error(`git could not put the files back. ${oneLine(back.output, 200)}`);
  await agent.run('git', ['clean', '-fdq']);
  if (!newest) return;
  memory.head = memory.base = (await agent.quietly('git', ['rev-parse', 'HEAD'])).output.trim();
  await memory.save();
}

async function show(agent: Stage, items: string[], done: number): Promise<void> {
  const steps = items.map((text, i) => ({ text, done: i < done }));
  agent.emit({ type: 'plan.updated', steps: steps.map((s, i) => ({ text: s.text, status: s.done ? 'done' : i === done ? 'active' : 'pending' })) });
  await agent.call('set_checklist', { items: steps });
}

async function commit(agent: Stage, message: string, files: string[]): Promise<void> {
  const as = ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false'];
  const added = await agent.run('git', ['add', '--', ...files]);
  if (added.code !== 0) throw new Error(`git could not add the files. ${oneLine(added.output, 200)}`);
  const done = await agent.run('git', [...as, 'commit', '-q', '-m', message], `git commit -m "${message}"`);
  // It also says no when there was nothing to commit, and that is fine.
  if (done.code !== 0 && (await agent.quietly('git', ['diff', '--cached', '--quiet'])).code !== 0) throw new Error(`git could not commit. ${oneLine(done.output, 200)}`);
}

async function repairMonthEnd(agent: Stage): Promise<void> {
  const fixed = fixesMonthEnd(await agent.peek('src/dates.js'));
  if (!fixed) return;
  await agent.say('A test was already failing before I started: adding a day to 31 March gives 32 March. Nothing can be merged while it fails, so I\'ll fix that first, in a commit of its own.');
  await agent.write('src/dates.js', fixed);
  await commit(agent, 'Carry over to the next month when adding days', ['src/dates.js']);
}

/** The script has done its part, and what came back is not in it. Saying so beats handing in the same thing again. */
async function blocked(agent: Stage, brief: Brief): Promise<string> {
  const why = brief.feedback.at(-1)?.text ?? brief.findings.at(-1)?.claim ?? 'It came back.';
  await agent.call('report_blocked', { reason: `${ONLY_SCRIPTS}, and mine doesn't cover this. It came back with: ${oneLine(why, 600)}`, tried: ['Everything in my script'] });
  return "I'm stuck. This isn't in my script, and I'd rather say so than guess.";
}

/** For anything there is no script for: a small, true change that can go all the way through. */
async function writeDown(agent: Stage, brief: Brief, memory: Memory, wish: string | null, known: boolean): Promise<string> {
  const words = wish ?? (brief.request || brief.goal || brief.title);
  const said = /The request: ([\s\S]+)$/.exec(brief.goal)?.[1] ?? words;
  const path = brief.words.map((w) => /docs\/requests\/[a-z0-9-]+\.md/.exec(w)?.[0]).find(Boolean) ?? notePath(said);
  await repairMonthEnd(agent);
  await agent.say(wish ? `I've read what you said. ${ONLY_SCRIPTS}, so I can't make that change. I'll write it down next to the work, so it isn't lost.`
    : known ? "This is already in the project, so there is nothing left to build. I'll note that you asked for it again."
    : `${ONLY_SCRIPTS}, and there is none for this. I'll write the request down, and say plainly that it hasn't been built.`);
  const quote = said.trim().split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
  const before = await agent.peek(path);
  const text = wish && before?.includes(quote) ? before : wish && before !== null ? `${before.trimEnd()}\n\nLater, somebody added:\n\n${quote}\n`
    : `# ${oneLine(said, 80)}\n\n**${known && !wish ? 'Already in the project' : 'Not built yet'}.** Somebody asked for this in the demo:\n\n${quote}\n\nThe demo agents follow scripts and do not use AI, so they only wrote it down.\nA real agent can pick it up from here.\n`;
  await agent.write(path, text);
  await commit(agent, wish ? 'Write down what was asked for' : `Write down a request: ${oneLine(said, 50)}`, [path]);
  return handIn(agent, brief, memory, { summary: known && !wish ? `This was in the project already, so there was nothing left to build. I noted in ${path} that you asked for it again.` : noteSummary(brief, path), startHere: [{ path, why: 'The request, in your own words' }] });
}
const noteSummary = (brief: Brief, path = notePath(brief.request || brief.goal)): string => `I wrote the request down in ${path}. Nothing was built: ${ONLY_SCRIPTS.toLowerCase()}, and there is none for this one. Connect a real agent to have it done.`;

function join(made: Made[]): Made {
  return { summary: made.map((m) => m.summary).join(' '), startHere: made.flatMap((m) => m.startHere).slice(0, 3), notes: made.flatMap((m) => m.notes ?? []).slice(0, 3), fixed: made.flatMap((m) => m.fixed ?? []) };
}

async function handIn(agent: Stage, brief: Brief, memory: Memory, made: Made): Promise<string> {
  const changed = memory.base ? (await agent.quietly('git', ['diff', '--name-only', memory.base, 'HEAD'])).output.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const tests = changed.filter((f) => /(^|\/)test\//.test(f)).slice(0, 20), check = testCheck(brief);
  const work: SubmitWork = {
    summary: made.summary, startHere: made.startHere, notes: made.notes ?? [],
    claims: brief.criteria.slice(0, 20).map((c) => {
      const named = c.proof.startsWith('check:') ? c.proof.slice(6) : null;
      return { criterionId: c.id, checkId: named ?? (c.proof === 'test' ? check : null), files: c.proof === 'test' ? tests : [], note: c.proof === 'person' ? 'This one is for you to judge.' : '' };
    }),
    answers: brief.findings.slice(0, 40).map((f) => {
      const fix = made.fixed?.find((x) => x.about.test(f.claim));
      return { findingId: f.id, answer: fix ? 'fixed' as const : 'disputed' as const, why: fix?.why ?? `${ONLY_SCRIPTS}, and mine doesn't cover this. A person should look at it.` };
    }),
  };
  const head = (await agent.quietly('git', ['rev-parse', 'HEAD'])).output.trim(), reply = await agent.call('submit', work);
  memory.handed = head;
  await memory.save();
  if (!reply.isError) return 'Handed in. The checks are next.';
  await agent.call('report_blocked', { reason: `My work was not accepted: ${oneLine(reply.text, 700)}`, tried: ['Committing everything and handing it in'] });
  return 'My work was not accepted, and I have no other way to do this.';
}

/** Which of a part's own criteria a criterion in the brief stands for. */
export const matching = (parts: Part[], c: { id: string; text: string }): Part['acceptance'][number] | undefined =>
  parts.flatMap((p) => p.acceptance).find((a) => a.text === c.text) ?? (parts.length === 1 ? parts[0]!.acceptance.find((a) => a.id === c.id) : undefined);
