import { edit, swap } from './part.ts';
import type { Part } from './part.ts';

const WRONG = `  const [year, month, day] = date.split('-').map(Number);
  return \`\${year}-\${pad(month)}-\${pad(day + days)}\`;
`;
const RIGHT = `  const moved = utc(date);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
`;

export const monthEnd: Part = {
  key: 'fix', title: 'Fix dates at the end of a month',
  goal: 'The failing test shows that the day after 31 March comes out as 32 March. Adding days must carry over into the next month and year. This goes first, because nothing can be merged while a test fails.',
  about: /failing test|end of (a|the) month|month.?end|32 march/i,
  acceptance: [
    { id: 'A1', text: 'The day after the last day of a month is the first day of the next one', proof: 'check', seen: 'addDays now uses real calendar arithmetic, and the test for 31 March passes.' },
    { id: 'A2', text: 'Every test passes', proof: 'check', seen: 'I ran them all and they pass.' },
  ],
  outOfScope: ['Due dates themselves'], paths: ['src/dates.js'], risk: 'low',
  checklist: ['See the test fail', 'Find the cause', 'Fix it and run every test'],

  async state(look) {
    const dates = await look('src/dates.js');
    return dates?.includes(WRONG) ? 'fits' : dates?.includes(RIGHT) ? 'done' : 'no';
  },
  async build(agent, job) {
    await agent.say("I'll start by watching the test fail, so I know what I'm fixing.");
    await agent.run('node', ['--test']);
    await job.tick(1);
    await agent.read('src/dates.js');
    await agent.say('Found it. addDays adds to the day number as if every month went on forever, so 31 March plus one is "32 March". I\'ll let the calendar do the counting.');
    await job.tick(2);
    await edit(agent, 'src/dates.js', [[WRONG, RIGHT]]);
    await agent.run('node', ['--test']);
    await job.commit('Carry over to the next month when adding days', ['src/dates.js']);
    await job.tick(3);
    return {
      summary: 'Adding days now carries over into the next month, so "tomorrow" works on the last day of one. The failing test passes, and so do the others.',
      startHere: [{ path: 'src/dates.js', why: 'addDays is the only function that changed' }],
    };
  },
  async review() { return []; },
};

/** Checks can't pass while the old test fails, so any other script puts this right first, in a commit of its own. */
export const fixesMonthEnd = (dates: string | null): string | null => swap(dates, [[WRONG, RIGHT]]);
