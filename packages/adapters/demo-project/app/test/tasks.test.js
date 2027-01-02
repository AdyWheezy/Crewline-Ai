import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTask, countOpen, removeTask, sortTasks, toggleTask } from '../src/tasks.js';

const names = (tasks) => tasks.map((task) => task.title);

test('adding a task keeps the ones before it', () => {
  const tasks = addTask(addTask([], 'Buy milk'), '  Call Sam  ');
  assert.deepEqual(names(tasks), ['Buy milk', 'Call Sam']);
  assert.notEqual(tasks[0].id, tasks[1].id);
});

test('a task needs a name', () => {
  assert.deepEqual(addTask([], '   '), []);
});

test('finishing and removing a task', () => {
  const [first, second] = addTask(addTask([], 'Buy milk'), 'Call Sam');
  assert.equal(countOpen(toggleTask([first, second], first.id)), 1);
  assert.deepEqual(names(removeTask([first, second], first.id)), ['Call Sam']);
});

test('finished tasks go to the end', () => {
  const tasks = [
    { id: 1, title: 'Buy milk', done: true },
    { id: 2, title: 'Call Sam', done: false },
    { id: 3, title: 'Water the plants', done: false },
  ];
  assert.deepEqual(names(sortTasks(tasks)), ['Call Sam', 'Water the plants', 'Buy milk']);
});
