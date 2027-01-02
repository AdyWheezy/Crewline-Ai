import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AlreadyRunning, claimFolder, clearDemo, findRunning, isRunning, takeInstance } from '../src/cli/instance.ts';
import { createServer } from '../src/index.ts';
import { crewline, enter, folder, kill } from './programKit.ts';

test('one server for each folder, and the demo never touches real work', () => {
  const dir = folder(), first = takeInstance(dir);
  first.announce({ url: 'http://127.0.0.1:1', pid: 1 });
  assert.ok(isRunning(dir));
  assert.throws(() => takeInstance(dir), (e) => e instanceof AlreadyRunning && e.running?.url === 'http://127.0.0.1:1');
  first.release();
  assert.ok(!isRunning(dir));

  writeFileSync(join(dir, 'thesis.txt'), 'mine');
  assert.throws(() => claimFolder({ dataDir: dir, demo: true }), /has other things in it/);
  clearDemo(dir);
  assert.ok(existsSync(join(dir, 'thesis.txt')), 'a folder that is not the demo\'s is never cleared');
  const demo = folder();
  claimFolder({ dataDir: demo, demo: true });
  assert.throws(() => claimFolder({ dataDir: demo, demo: false }), /belongs to the demo/);
});

test('the demo starts, lets one person in per link, and survives being killed', async () => {
  const data = folder(), args = ['demo', '--no-open', '--port', '0', '--speed', '1000', '--data', data];
  const { out, child } = await crewline(args, /Ctrl\+C/);
  const { url, status, me, headers } = await enter(out);
  assert.equal(status, 200);
  assert.deepEqual([me.demo, me.edition, me.member.role], [true, 'solo', 'owner']);
  assert.equal((await enter(out)).status, 403, 'the link works once');
  const ask = (name: string, input: object) => fetch(`${url}/api/${name}`, { method: 'POST', headers: { origin: url, ...headers, 'content-type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal((await ask('project.create', { name: 'Mine', source: data })).status, 403);

  const again = await crewline(args);
  assert.equal(again.code, 0);
  assert.match(again.out, /already running/);
  assert.equal((await enter(again.out)).status, 200);
  const link = await crewline(['link', '--demo', '--data', data]);
  assert.equal((await enter(link.out)).status, 200);

  const copy = join(data, 'copy of it.db');
  assert.equal((await crewline(['backup', copy, '--data', data])).code, 0);
  assert.equal(readFileSync(copy).subarray(0, 15).toString(), 'SQLite format 3');
  assert.match((await crewline(['backup', copy, '--data', data])).out, /already exists/);

  await kill(child);
  assert.equal(findRunning(data)?.url, url, 'nothing was tidied up');
  assert.match((await crewline(['link', '--demo', '--data', data])).out, /isn't running/);
  const back = await crewline(args, /Ctrl\+C/);
  const second = await enter(back.out);
  assert.equal((await fetch(`${second.url}/api/me`, { headers })).status, 200, 'people stay signed in over a restart');
});

test('several that start at the same moment each find a port', async () => {
  const all = await Promise.all([1, 2, 3].map(() => crewline(['demo', '--no-open', '--data', folder()], /Ctrl\+C/)));
  assert.deepEqual(all.map((c) => /Running at \S+:(\d+)/.exec(c.out)?.[1] !== undefined), [true, true, true], all.map((c) => c.out).join('\n'));
});

test('it starts and stops cleanly, and tells open tabs', async () => {
  const dataDir = folder(), server = await createServer({ demo: true, dataDir, port: 0 }, { log: () => {} });
  await assert.rejects(createServer({ demo: true, dataDir, port: 0 }, { log: () => {} }), AlreadyRunning);
  await server.ready;
  const { store } = server.services;
  assert.deepEqual(store.list('agent').map((a) => a.role).sort(), ['builder', 'builder', 'planner', 'reviewer']);
  assert.equal(store.list('project')[0]!.isDemo, true);
  assert.equal(store.list('engine').length > 0 && (await fetch(`${server.url}/health`)).status, 200);
  await Promise.all([server.close(), server.close()]);
  await assert.rejects(fetch(`${server.url}/health`));
  assert.ok(!isRunning(dataDir));
});
