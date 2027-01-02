import { edit, lineOf } from './part.ts';
import type { Part } from './part.ts';

const MOVE = `/** Moves a task one place up (-1) or down (1). Finished tasks stay at the end, whatever is moved. */
export function moveTask(tasks, id, step) {
  const order = sortTasks(tasks);
  const from = order.findIndex((task) => task.id === id);
  const to = from + step;
  if (from < 0 || !order[to]) return tasks;
  [order[from], order[to]] = [order[to], order[from]];
  return sortTasks(order);
}

`;
const TESTS = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTask, moveTask, toggleTask } from '../src/tasks.js';
import { taskRow } from '../src/view.js';

const names = (tasks) => tasks.map((task) => task.title);
const three = ['Buy milk', 'Call Sam', 'Pay rent'].reduce((tasks, title) => addTask(tasks, title), []);

test('a task moves up and down one place', () => {
  assert.deepEqual(names(moveTask(three, 3, -1)), ['Buy milk', 'Pay rent', 'Call Sam']);
  assert.deepEqual(names(moveTask(three, 1, 1)), ['Call Sam', 'Buy milk', 'Pay rent']);
});

test('the first task can not go up, nor the last one down', () => {
  assert.equal(moveTask(three, 1, -1), three);
  assert.equal(moveTask(three, 3, 1), three);
});

test('a finished task stays at the end', () => {
  const tasks = toggleTask(three, 3);
  assert.deepEqual(names(moveTask(tasks, 2, 1)), ['Buy milk', 'Call Sam', 'Pay rent']);
});

test('every task has buttons that say what they move', () => {
  assert.match(taskRow(three[0]), /data-do="up" aria-label="Move Buy milk up"/);
});
`;

export const reorder: Part = {
  key: 'reorder', title: 'Let people reorder tasks',
  goal: 'Let people move a task up or down in the list with buttons that also work from the keyboard. Finished tasks stay at the end.',
  about: /reorder|re-order|move tasks?|change the order/i,
  acceptance: [
    { id: 'A1', text: 'A task can be moved one place up or down', proof: 'test', seen: 'moveTask swaps neighbours in the order people see. Tested in both directions and at both ends.' },
    { id: 'A2', text: 'Finished tasks stay at the end', proof: 'test', seen: 'The result is sorted again, so a finished task can not climb. There is a test.' },
    { id: 'A3', text: 'The buttons work from the keyboard and say what they do', proof: 'test', seen: 'They are real buttons, and each one names its task.' },
  ],
  outOfScope: ['Dragging with the mouse'], paths: ['src/tasks.js', 'src/view.js', 'src/app.js', 'test/reorder.test.js'], risk: 'normal',
  checklist: ['Move a task in the list', 'Add the buttons', 'Add tests'],

  async state(look) {
    const tasks = await look('src/tasks.js');
    if (tasks?.includes('export function moveTask')) return 'done';
    return tasks?.includes('export function countOpen') && (await look('src/view.js'))?.includes('  const parts = [\n') && (await look('src/app.js'))?.includes("if (action === 'remove')") ? 'fits' : 'no';
  },
  async build(agent, job) {
    await agent.read('src/tasks.js');
    await agent.read('src/view.js');
    await agent.say("I'll use buttons rather than dragging. They work with a keyboard and on a phone, and dragging can still come later.");
    await edit(agent, 'src/tasks.js', [['export function countOpen', `${MOVE}export function countOpen`]]);
    await job.tick(1);
    await edit(agent, 'src/view.js', [['  const parts = [\n', `  const parts = [
    \`<button type="button" class="quiet" data-do="up" aria-label="Move \${title} up">↑</button>\`,
    \`<button type="button" class="quiet" data-do="down" aria-label="Move \${title} down">↓</button>\`,
`]]);
    await edit(agent, 'src/app.js', [
      ['countOpen, removeTask', 'countOpen, moveTask, removeTask'],
      ["  if (action === 'remove') change(removeTask(tasks, id));\n", "  if (action === 'remove') change(removeTask(tasks, id));\n  if (action === 'up') change(moveTask(tasks, id, -1));\n  if (action === 'down') change(moveTask(tasks, id, 1));\n"],
    ]);
    await job.tick(2);
    await agent.write('test/reorder.test.js', TESTS);
    await agent.run('node', ['--test']);
    await job.commit('Move tasks up and down', ['src/app.js', 'src/tasks.js', 'src/view.js', 'test/reorder.test.js']);
    await job.tick(3);
    return {
      summary: 'Every task has two small arrows that move it up or down, and the order is remembered. Finished tasks stay at the end. If you use due dates, tasks also stay in date order.',
      startHere: [{ path: 'src/tasks.js', why: 'moveTask holds all the rules' }],
    };
  },
  async review(look) {
    const app = await look('src/app.js');
    if (!app?.includes('moveTask(')) return [];
    return [{ severity: 'advice', file: 'src/app.js', line: lineOf(app, "if (action === 'up')"), claim: 'After moving a task with the keyboard, you have to find the button again to move it further.',
      why: 'The list is drawn again after each change, so the button that had the focus is gone. Giving the focus back to the same task would fix it.' }];
  },
};
