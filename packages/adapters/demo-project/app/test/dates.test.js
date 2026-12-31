import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDay, parseDate, today } from '../src/dates.js';

test('reads today and tomorrow', () => {
  assert.equal(parseDate('Today', '2026-03-10'), '2026-03-10');
  assert.equal(parseDate('tomorrow', '2026-03-10'), '2026-03-11');
});

test('tomorrow works on the last day of a month', () => {
  assert.equal(parseDate('tomorrow', '2026-03-31'), '2026-04-01');
});

test('writes today and a long date', () => {
  assert.equal(today(new Date(2026, 2, 6)), '2026-03-06');
  assert.equal(formatDay('2026-03-06'), 'Friday 6 March');
});
