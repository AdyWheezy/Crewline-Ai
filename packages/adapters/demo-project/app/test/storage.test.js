import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTasks, saveTasks } from '../src/storage.js';

function fakeStorage(start = {}) {
  const items = new Map(Object.entries(start));
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
}

test('what is saved comes back', () => {
  const storage = fakeStorage();
  saveTasks(storage, [{ id: 1, title: 'Buy milk', done: false }]);
  assert.deepEqual(loadTasks(storage), [{ id: 1, title: 'Buy milk', done: false }]);
});

test('a damaged list starts empty', () => {
  assert.deepEqual(loadTasks(fakeStorage({ 'todo.tasks': '{oops' })), []);
});
