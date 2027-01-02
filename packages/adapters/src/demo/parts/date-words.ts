import type { Part } from './part.ts';

const TESTS = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDate } from '../src/dates.js';

const FRIDAY = '2026-03-06';

test('a day of the week is the next one', () => {
  assert.equal(parseDate('Monday', FRIDAY), '2026-03-09');
  assert.equal(parseDate(' thursday ', FRIDAY), '2026-03-12');
});

test('naming today\\'s weekday means a week from now', () => {
  assert.equal(parseDate('friday', FRIDAY), '2026-03-13');
});

test('counts days ahead, also into the next month and year', () => {
  assert.equal(parseDate('in 1 day', FRIDAY), '2026-03-07');
  assert.equal(parseDate('in 30 days', FRIDAY), '2026-04-05');
  assert.equal(parseDate('in 3 days', '2026-12-30'), '2027-01-02');
});

test('takes a plain date, but not one that does not exist', () => {
  assert.equal(parseDate('2028-02-29', FRIDAY), '2028-02-29');
  assert.equal(parseDate('2026-02-29', FRIDAY), null);
  assert.equal(parseDate('2026-13-01', FRIDAY), null);
});

test('says so when it does not understand', () => {
  for (const words of ['', 'someday', 'in many days', '12/03/2026']) assert.equal(parseDate(words, FRIDAY), null);
});
`;

export const dateWords: Part = {
  key: 'date-tests', title: 'Test the date parser',
  goal: 'Cover the parts of parseDate that no test touches yet: days of the week, "in 3 days", plain dates, and words it does not know.',
  about: /tests?\b.*(date|pars)|(date|pars).*\btests?\b/i,
  acceptance: [
    { id: 'A1', text: 'Days of the week, "in 3 days" and plain dates are tested', proof: 'test', seen: 'Each has its own test, with fixed dates, so they give the same result on any day.' },
    { id: 'A2', text: 'Dates that do not exist and unknown words are tested', proof: 'test', seen: '29 February in a normal year, month 13 and four phrases it should refuse.' },
  ],
  outOfScope: ['Changing how the parser works'], paths: ['test/date-words.test.js'], risk: 'low',
  checklist: ['See what is covered', 'Write the missing tests'],

  async state(look) {
    if (await look('test/date-words.test.js')) return 'done';
    return (await look('src/dates.js'))?.includes('export function parseDate') ? 'fits' : 'no';
  },
  async build(agent, job) {
    await agent.read('src/dates.js');
    await agent.read('test/dates.test.js');
    await agent.say('Only "today" and "tomorrow" are tested. Days of the week, counting ahead and bad input are not, so that is where I\'ll look.');
    await job.tick(1);
    await agent.write('test/date-words.test.js', TESTS);
    await agent.run('node', ['--test']);
    await job.commit('Test the rest of the date parser', ['test/date-words.test.js']);
    await job.tick(2);
    return {
      summary: 'Five new tests cover what the date parser had no test for: days of the week, counting ahead, plain dates, and input it should refuse. They found nothing wrong.',
      startHere: [{ path: 'test/date-words.test.js', why: 'Each test names one thing the parser promises' }],
    };
  },
  async review() { return []; },
};
