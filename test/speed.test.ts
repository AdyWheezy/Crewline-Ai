import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Slots } from '../server/checks.ts';
import { IdleBrowsers, browserPids, parsePs } from '../server/idleBrowser.ts';
import { MODELS } from '../server/models.ts';
import { browserLimits } from '../server/runners.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('only the browser an agent drives is paused, never its own test runs or another agent\'s', () => {
  const procs = parsePs([
    '    1     0     0 node server/index.ts',
    '   10     1 20007 /app/node_modules/claude --output-format stream-json',
    '   11    10 20007 /usr/local/bin/node /app/node_modules/@playwright/mcp/cli.js --headless',
    '   12    11 20007 /usr/lib/chromium/chromium --headless',
    '   13    12 20007 /usr/lib/chromium/chromium --type=gpu-process',
    '   14     1 20007 /usr/lib/chromium/chromium --headless',
    '   21     1 20008 /usr/local/bin/node /app/node_modules/@playwright/mcp/cli.js --headless',
    '   22    21 20008 /usr/lib/chromium/chromium --headless',
    'nonsense',
  ].join('\n'));
  assert.equal(procs.length, 8);
  assert.deepEqual(browserPids(procs, 20007).sort(), [12, 13]);
  assert.deepEqual(browserPids(procs, 20008), [22]);
  assert.deepEqual(browserPids(procs, 20009), []);
});

test('a browser is paused once unused, and awake again before the next call starts', async () => {
  const sent: string[] = [];
  const idle = new IdleBrowsers(async (uid, s) => { await wait(5); sent.push(`${uid} ${s}`); }, 30);
  await idle.begin(1); idle.end(1);
  await idle.begin(1);
  await wait(60);
  assert.deepEqual(sent, [], 'not while a call is running');
  await idle.begin(1); idle.end(1);
  await wait(60);
  assert.deepEqual(sent, [], 'one of two calls still runs');
  idle.end(1);
  await wait(60);
  assert.deepEqual(sent, ['1 SIGSTOP']);
  await idle.begin(1);
  assert.deepEqual(sent, ['1 SIGSTOP', '1 SIGCONT'], 'awake by the time the call may start');
  idle.end(1);
  idle.forget(1);
  await wait(60);
  assert.equal(sent.length, 2, 'nothing is sent once the agent has finished');
});

test('browsers share half of the cores, and only where that can be set', () => {
  assert.deepEqual(browserLimits(4, 4, 'linux'), ['taskset', '-c', '2-3', 'nice', '-n', '5']);
  assert.deepEqual(browserLimits(2, 2, 'linux'), ['taskset', '-c', '1-1', 'nice', '-n', '5']);
  assert.deepEqual(browserLimits(1, 1, 'linux'), ['nice', '-n', '5']);
  assert.deepEqual(browserLimits(8, 2, 'linux'), ['nice', '-n', '5'], 'which cores are ours is not known');
  assert.deepEqual(browserLimits(4, 4, 'win32'), []);
});

test('checks wait for a free slot, in order, and a stopped run gives up its place', async () => {
  const slots = new Slots(1);
  const first = await slots.take();
  const order: string[] = [];
  const second = slots.take().then((r) => { order.push('second'); return r; });
  const stop = new AbortController();
  const gone = slots.take(stop.signal);
  const third = slots.take().then((r) => { order.push('third'); return r; });
  stop.abort();
  await assert.rejects(gone, /Stopped/);
  await wait(5);
  assert.deepEqual(order, []);
  first(); first();
  (await second)();
  (await third)();
  assert.deepEqual(order, ['second', 'third']);
  (await slots.take())();
});

test('the current models are offered', () => {
  assert.deepEqual(MODELS.map((m) => m.id), ['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
});
