import { edit } from './part.ts';
import type { Part } from './part.ts';

const PLAIN = '  return [...tasks].sort((a, b) => Number(a.done) - Number(b.done));';
const FIRST = '  return [...tasks].sort((a, b) => Number(a.done) - Number(b.done) || a.due.localeCompare(b.due));';
const FINAL = '  return [...tasks].sort((a, b) => Number(a.done) - Number(b.done) || lastDay(a).localeCompare(lastDay(b)));';
const HELPER = `/** Tasks without a date sort as if they were due at the end of time. */
const lastDay = (task) => task.due ?? '9999-12-31';

`;
const ABOVE_SORT = '/** Open tasks first, finished ones at the end. Otherwise the order stays as it was. */';
const TESTS = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTask, sortTasks } from '../src/tasks.js';

test('a task keeps its due date', () => {
  const [task] = addTask([], 'Pay rent', '2026-04-01');
  assert.equal(task.due, '2026-04-01');
});

test('a due date is optional', () => {
  const [task] = addTask([], 'Buy milk');
  assert.equal(task.due, null);
});

test('the nearest date comes first', () => {
  const tasks = addTask(addTask([], 'Pay rent', '2026-04-01'), 'Call Sam', '2026-03-12');
  assert.deepEqual(sortTasks(tasks).map((task) => task.title), ['Call Sam', 'Pay rent']);
});
`;
const MORE = `
test('tasks without a date come after the ones with a date', () => {
  const tasks = addTask(addTask([], 'Buy milk'), 'Call Sam', '2026-03-12');
  assert.deepEqual(sortTasks(tasks).map((task) => task.title), ['Call Sam', 'Buy milk']);
});

test('a list saved before there were dates still sorts', () => {
  const saved = [{ id: 1, title: 'Buy milk', done: false }, { id: 2, title: 'Call Sam', done: false }];
  assert.deepEqual(sortTasks(saved), saved);
});
`;

export const dueList: Part = {
  key: 'store', title: 'Keep a due date with each task',
  goal: 'Let a task carry an optional due date, and put the nearest dates first. addTask takes the date as its third argument.',
  about: /keep a due date|store.*due|due.*(store|sort)|sort.*due/i,
  acceptance: [
    { id: 'A1', text: 'A task can have a due date, or none', proof: 'test', seen: 'addTask keeps the date and falls back to null. Both cases have a test.' },
    { id: 'A2', text: 'Open tasks with the nearest date come first, and tasks without a date come after them', proof: 'test', seen: 'sortTasks compares dates and puts missing ones last. The tests cover both.' },
    { id: 'A3', text: 'A list saved before this change still opens', proof: 'test', seen: 'Tasks with no due field sort as having no date, and a test uses such a list.' },
  ],
  outOfScope: ['Anything on the page'], paths: ['src/tasks.js', 'test/due.test.js'], risk: 'normal',
  provides: [{ name: 'task.due', shape: "Text such as '2026-04-01', or null when there is no date" }],
  checklist: ['Keep the date with the task', 'Sort by date', 'Add tests'],

  async state(look) {
    const tasks = await look('src/tasks.js');
    return tasks?.includes(FINAL) ? 'done' : tasks?.includes(FIRST) ? 'begun' : tasks?.includes(PLAIN) ? 'fits' : 'no';
  },
  async build(agent, job) {
    if (await this.state((p) => agent.peek(p)) === 'begun') {
      await agent.say("A check failed. I'll run the whole suite here to see what I missed.");
      await agent.run('node', ['--test']);
      await agent.say("My mistake. I sorted by date as if every task had one, and I only ran my own new tests. An older test uses tasks without dates, and that's a real case: every list people have saved so far.");
      await edit(agent, 'src/tasks.js', [[FIRST, FINAL], [ABOVE_SORT, `${HELPER}/** Open tasks first and nearest date first, then finished ones. Otherwise the order stays as it was. */`]]);
      await agent.write('test/due.test.js', TESTS + MORE);
      await agent.run('node', ['--test']);
      await job.commit('Sort tasks without a due date last', ['src/tasks.js', 'test/due.test.js']);
      await job.tick(3);
      return {
        summary: 'Tasks can have a due date, and the nearest one comes first. Tasks without a date come after those, so lists saved before this change still work. I had missed that case the first time, and it now has a test.',
        startHere: [{ path: 'src/tasks.js', why: 'How tasks are sorted now' }, { path: 'test/due.test.js', why: 'The two cases I had missed' }],
        notes: ['Lists saved before due dates have no due field at all, so read it as task.due ?? null.'],
      };
    }
    await agent.read('src/tasks.js');
    await agent.read('test/tasks.test.js');
    await agent.say('Small and contained. addTask gets an optional date, and sortTasks puts the nearest one first.');
    const add: [string, string][] = [
      ['{ id, title, done }', '{ id, title, done, due }, where due is a date or null'],
      ['export function addTask(tasks, title) {', 'export function addTask(tasks, title, due = null) {'],
      ['title: name, done: false }', 'title: name, done: false, due }'],
    ];
    await edit(agent, 'src/tasks.js', job.careful
      ? [...add, [PLAIN, FINAL], [ABOVE_SORT, `${HELPER}/** Open tasks first and nearest date first, then finished ones. Otherwise the order stays as it was. */`]]
      : [...add, [PLAIN, FIRST]]);
    await job.tick(2);
    await agent.write('test/due.test.js', job.careful ? TESTS + MORE : TESTS);
    await agent.run('node', job.careful ? ['--test'] : ['--test', 'test/due.test.js']);
    await job.commit('Keep a due date with each task', ['src/tasks.js', 'test/due.test.js']);
    await job.tick(3);
    return {
      summary: job.careful ? 'Tasks can have a due date, and the nearest one comes first. Tasks without a date come after those.' : 'Tasks can have a due date, and the nearest one comes first. My new tests pass. I have not run the older ones yet.',
      startHere: [{ path: 'src/tasks.js', why: 'The date is added here, and the list is sorted by it' }],
    };
  },
  async review() { return []; },
};
