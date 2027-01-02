import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskList, taskRow } from '../src/view.js';

test('a finished task is ticked', () => {
  assert.match(taskRow({ id: 1, title: 'Buy milk', done: true }), /class="task done".* checked/);
});

test('a title is shown as text, not as HTML', () => {
  const html = taskRow({ id: 1, title: '<b>Buy</b>', done: false });
  assert.ok(html.includes('&lt;b&gt;Buy&lt;/b&gt;'));
  assert.ok(!html.includes('<b>'));
});

test('an empty list says so', () => {
  assert.match(taskList([]), /Nothing to do/);
});
