import { chosen } from '../brief.ts';
import { edit, lineOf } from './part.ts';
import type { Part } from './part.ts';

export const QUESTION = 'How should a due date look in the list?';
export const WORDS = 'In words, like "Tomorrow"', DATE = 'As a date, like "12 Mar"';

const EARLY = 'export const isOverdue = (due, today) => due <= today;';
const RIGHT = 'export const isOverdue = (due, today) => due < today;';
const TOP = `const SHORT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const at = (date) => new Date(\`\${date}T00:00:00Z\`);

/** A task is late once its day has passed. */
`;
const IN_WORDS = `
/** "Today", "Tomorrow" or "Friday" when it is close, and a date such as "12 Mar" when it isn't. */
export function describeDue(due, today) {
  const days = Math.round((at(due) - at(today)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  if (days > 1 && days < 7) return at(due).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  return SHORT.format(at(due));
}
`;
const AS_DATE = `
/** A short date, such as "12 Mar". */
export const describeDue = (due) => SHORT.format(at(due));
`;
const tests = (words: boolean): string => `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeDue, isOverdue } from '../src/due.js';
import { taskRow } from '../src/view.js';

const TODAY = '2026-03-10';
const task = { id: 1, title: 'Pay rent', done: false, due: '2026-03-09' };

${words ? `test('a date close by is shown in words', () => {
  assert.equal(describeDue('2026-03-10', TODAY), 'Today');
  assert.equal(describeDue('2026-03-11', TODAY), 'Tomorrow');
  assert.equal(describeDue('2026-03-13', TODAY), 'Friday');
  assert.equal(describeDue('2026-04-02', TODAY), '2 Apr');
});` : `test('a date is shown short', () => {
  assert.equal(describeDue('2026-03-12', TODAY), '12 Mar');
});`}

test('a task whose day has passed is overdue', () => {
  assert.equal(isOverdue('2026-03-09', TODAY), true);
  assert.equal(isOverdue('2026-03-11', TODAY), false);
  assert.match(taskRow(task, TODAY), /class="due late">Overdue/);
});

test('a finished task is never overdue, and a task without a date shows none', () => {
  assert.doesNotMatch(taskRow({ ...task, done: true }, TODAY), /Overdue/);
  assert.doesNotMatch(taskRow({ ...task, due: undefined }, TODAY), /class="due/);
});
`;
const TODAY_TEST = `
test('a task due today is not overdue yet', () => {
  assert.equal(isOverdue(TODAY, TODAY), false);
});
`;

export const duePage: Part = {
  key: 'page', title: 'Show due dates on the page',
  goal: 'Let people type a due date when they add a task, show it in the list, and point out the ones that are overdue. Dates are typed in words and read by parseDate.',
  about: /due dates? (on|in) the (page|list)|show.*due|due.*(page|overdue)/i,
  acceptance: [
    { id: 'A1', text: 'You can type a date such as "tomorrow" when you add a task', proof: 'person', seen: 'The form has a date field that goes through parseDate, and it explains itself when it can\'t read the date. I read the code but have not used the page.' },
    { id: 'A2', text: 'Every task with a date shows it in the list', proof: 'test', seen: 'taskRow adds the date, and leaves it out when there is none. Both are tested.' },
    { id: 'A3', text: 'A task is marked as overdue only once its day has passed', proof: 'test', seen: 'isOverdue compares with today, and there is a test for a task due today.' },
  ],
  outOfScope: ['Changing the date of a task that is already in the list'], paths: ['src/due.js', 'src/view.js', 'src/app.js', 'index.html', 'styles.css', 'test/due-view.test.js'], risk: 'normal',
  checklist: ['Agree how dates look', 'Add the date field', 'Show dates and mark late ones', 'Add tests'],

  async state(look) {
    const due = await look('src/due.js'), view = await look('src/view.js');
    if (due) return due.includes(EARLY) ? 'begun' : due.includes(RIGHT) ? 'done' : 'no';
    return view?.includes('export function taskRow(task) {') && (await look('index.html'))?.includes('<input id="title"') ? 'fits' : 'no';
  },
  async build(agent, job) {
    if (await this.state((p) => agent.peek(p)) === 'begun') {
      await agent.read('src/due.js');
      await agent.say("The reviewer is right. I compared with <=, so a task due today already counts as late. You still have all day for it. I'll fix that and add the test that would have caught it.");
      await edit(agent, 'src/due.js', [[EARLY, RIGHT]]);
      await agent.write('test/due-view.test.js', (await agent.peek('test/due-view.test.js') ?? '') + TODAY_TEST);
      await agent.run('node', ['--test']);
      await job.commit('Give people until the end of the day', ['src/due.js', 'test/due-view.test.js']);
      return {
        summary: 'You can type a due date in words when you add a task, and the list shows it. Late tasks stand out in red. A task due today no longer counts as late, and a test now makes sure of that.',
        startHere: [{ path: 'src/due.js', why: 'When a task counts as late' }, { path: 'src/view.js', why: 'Where the date is shown' }],
        fixed: [{ about: /due today|overdue|<=/i, why: 'isOverdue now uses <, and there is a test for a task that is due today.' }],
      };
    }
    let look = chosen(job.brief, [WORDS, DATE]);
    if (!look && !job.careful) {
      await agent.read('index.html');
      await agent.read('src/view.js');
      if (!await job.asked(QUESTION)) {
        await agent.say('One thing here is a matter of taste, so I would rather ask than guess.');
        await agent.call('ask', { question: QUESTION, options: [WORDS, DATE], suggested: WORDS, blocking: true,
          why: 'Words are quicker to read when the day is close. A plain date never changes from one day to the next.' });
        return null;
      }
    }
    look ??= WORDS;
    const words = look === WORDS;
    await agent.say(words ? "Dates in words, then. A date further away than a week still shows as a date, because \"in 23 days\" helps nobody." : 'Short dates, then.');
    await job.tick(1);
    await edit(agent, 'index.html', [['autocomplete="off" required />\n', 'autocomplete="off" required />\n        <input id="due" placeholder="When? Try tomorrow" aria-label="Due date" autocomplete="off" />\n']]);
    await edit(agent, 'src/app.js', [
      ['{ formatDay, today }', '{ formatDay, parseDate, today }'],
      ['taskList(sortTasks(tasks))', 'taskList(sortTasks(tasks), today())'],
      ["  change(addTask(tasks, $('title').value));\n", `  const when = $('due').value.trim();
  const due = when ? parseDate(when, today()) : null;
  if (when && !due) {
    $('due').setCustomValidity('Try "tomorrow", "friday", "in 3 days" or 2026-04-01');
    $('due').reportValidity();
    return;
  }
  change(addTask(tasks, $('title').value, due));
`],
      ["$('list').addEventListener", "$('due').addEventListener('input', () => $('due').setCustomValidity(''));\n\n$('list').addEventListener"],
    ]);
    await job.tick(2);
    await agent.write('src/due.js', TOP + (job.careful ? RIGHT : EARLY) + '\n' + (words ? IN_WORDS : AS_DATE));
    await edit(agent, 'src/view.js', [
      ['const ENTITIES', "import { describeDue, isOverdue } from './due.js';\n\nconst ENTITIES"],
      ['export function taskRow(task) {', 'export function taskRow(task, today) {'],
      ['    `<span class="title">${title}</span>`,\n', '    `<span class="title">${title}</span>`,\n    dueLabel(task, today),\n'],
      ['export function taskList(tasks) {', `function dueLabel(task, today) {
  if (!task.due) return '';
  const late = !task.done && isOverdue(task.due, today);
  return \`<span class="due\${late ? ' late' : ''}">\${late ? 'Overdue: ' : ''}\${describeDue(task.due, today)}</span>\`;
}

export function taskList(tasks, today) {`],
      ['taskRow(task)).join', 'taskRow(task, today)).join'],
    ]);
    await edit(agent, 'styles.css', [['  text-decoration: line-through;\n}\n', '  text-decoration: line-through;\n}\n\n.due {\n  color: var(--muted);\n  font-size: 0.85rem;\n  white-space: nowrap;\n}\n\n.due.late {\n  color: var(--alert);\n  font-weight: 600;\n}\n']]);
    await job.tick(3);
    await agent.write('test/due-view.test.js', tests(words) + (job.careful ? TODAY_TEST : ''));
    await agent.run('node', ['--test']);
    await job.commit('Show due dates on the page', ['index.html', 'styles.css', 'src/app.js', 'src/due.js', 'src/view.js', 'test/due-view.test.js']);
    await job.tick(4);
    return {
      summary: `You can type a due date in words when you add a task, and the list shows it ${words ? 'in words when it is close' : 'as a short date'}. Late tasks stand out in red. If a date can't be read, the field says what to try.`,
      startHere: [{ path: 'src/due.js', why: 'How a date is written, and when it counts as late' }, { path: 'src/app.js', why: 'How the new field is read' }],
    };
  },
  async review(look) {
    const due = await look('src/due.js');
    if (!due?.includes(EARLY)) return [];
    return [{ severity: 'blocking', criterion: 'A3', file: 'src/due.js', line: lineOf(due, EARLY),
      claim: 'A task that is due today is already shown as overdue. With today at 2026-03-10, a task due on 2026-03-10 gets the red label.',
      why: 'isOverdue compares with <=, so the day itself counts as passed. None of the tests uses a task that is due today.' }];
  },
};
