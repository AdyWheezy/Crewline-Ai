import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, describe, it } from 'node:test';
import type { TurnOutcome } from '@crewline/protocol';
import { createProviders } from '../src/index.ts';
import { crashed, guessFailure } from '../src/shared/failure.ts';
import { readJsonLines } from '../src/shared/lines.ts';
import { findProgram, parseVersion, versionIn } from '../src/shared/program.ts';
import { Turn } from '../src/shared/turn.ts';
import { isoTime, tokens } from '../src/shared/usage.ts';

async function lines(chunks: (string | Buffer)[], max?: number): Promise<unknown[]> {
  const stream = new PassThrough(), seen: unknown[] = [];
  const ended = new Promise<void>((done) => readJsonLines(stream, { value: (v) => seen.push(v), bad: (why) => seen.push(why), end: done }, max));
  for (const c of chunks) stream.write(c);
  stream.end();
  await ended;
  return seen;
}

describe('Reading JSON lines', () => {
  it('puts pieces together, even half a character', async () => {
    const bytes = Buffer.from('{"a":"é"}\r\n{"b":1}');
    assert.deepEqual(await lines([bytes.subarray(0, 7), bytes.subarray(7, 8), bytes.subarray(8)]), [{ a: 'é' }, { b: 1 }]);
  });
  it('skips what it cannot read and goes on', async () => {
    assert.deepEqual(await lines(['nope\n', '\n', '[1]\n', '{"a":1}\n']), ['malformed', 'malformed', { a: 1 }]);
    assert.deepEqual(await lines([`{"a":"${'x'.repeat(50)}`, 'x'.repeat(50), '"}\n{"b":2}\n'], 40), ['too-long', { b: 2 }]);
  });
  it('reads a very long line quickly', async () => {
    const started = performance.now(), piece = 'x'.repeat(64 * 1024);
    const [v] = await lines(['{"a":"', ...Array.from({ length: 320 }, () => piece), '"}\n']);
    assert.equal((v as { a: string }).a.length, 320 * piece.length);
    assert.ok(performance.now() - started < 2000);
  });
});

describe('A turn', () => {
  it('ends once, whatever happens', async () => {
    const turn = new Turn(), seen: string[] = [];
    setTimeout(() => { turn.push({ type: 'message.delta', id: '1', text: 'a' }); turn.finish({ status: 'stopped' }); turn.finish({ status: 'done', text: '' }); turn.push({ type: 'message.delta', id: '1', text: 'b' }); }, 1);
    for await (const e of turn) seen.push(e.type);
    assert.deepEqual(seen, ['message.delta', 'turn.completed']);
  });
  it('says when the reader has left early, but not when it read to the end', async () => {
    let left = 0;
    const early = new Turn(() => { left++; });
    early.push({ type: 'message.delta', id: '1', text: 'a' });
    for await (const _ of early) break;
    const whole = new Turn(() => { left++; });
    whole.finish({ status: 'stopped' });
    for await (const _ of whole);
    assert.equal(left, 1);
  });
});

describe('Finding a program', () => {
  const root = mkdtempSync(join(tmpdir(), 'crewline find ')), bin = join(root, 'my bin');
  after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(bin, 'node_modules', 'tool'), { recursive: true });
  const script = join(bin, 'node_modules', 'tool', 'cli.js');
  writeFileSync(script, '');
  if (process.platform === 'win32') {
    it('looks inside the file npm makes', () => {
      writeFileSync(join(bin, 'tool.cmd'), '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*\r\n');
      const found = findProgram('tool', { Path: bin });
      assert.deepEqual(found?.args, [script]);
      assert.match(found.file, /node\.exe$/i);
    });
    it('knows the shape of npm and npx themselves', () => {
      const cli = join(bin, 'node_modules', 'npm', 'bin');
      mkdirSync(cli, { recursive: true });
      for (const file of ['npm-prefix.js', 'npx-cli.js']) writeFileSync(join(cli, file), '');
      writeFileSync(join(bin, 'npx.cmd'), 'SET "NODE_EXE=%~dp0\\node.exe"\r\nSET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"\r\nSET "NPX_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npx-cli.js"\r\n"%NODE_EXE%" "%NPX_CLI_JS%" %*\r\n');
      assert.deepEqual(findProgram('npx', { PATH: bin })?.args, [join(cli, 'npx-cli.js')]);
    });
    it('does not run other batch files', () => { writeFileSync(join(bin, 'other.cmd'), 'echo hi'); assert.equal(findProgram('other', { PATH: bin }), null); });
    it('prefers a real program', () => { writeFileSync(join(bin, 'real.exe'), ''); writeFileSync(join(bin, 'real.cmd'), ''); assert.deepEqual(findProgram('real', { PATH: bin }), { file: join(bin, 'real.exe'), args: [] }); });
  } else {
    it('wants a file that may be run', () => {
      writeFileSync(join(bin, 'tool'), '');
      assert.equal(findProgram('tool', { PATH: bin }), null);
      chmodSync(join(bin, 'tool'), 0o755);
      assert.deepEqual(findProgram('tool', { PATH: bin }), { file: join(bin, 'tool'), args: [] });
    });
  }
  it('never looks in the current folder', () => assert.equal(findProgram('package', { PATH: '.' }), null));
  it('compares versions', () => {
    assert.equal(parseVersion('codex-cli 0.180.0-beta.1'), '0.180.0-beta.1');
    assert.ok(versionIn('2.1.302', '2.1.302', '2.2.0') && !versionIn('2.1.99', '2.1.302', '2.2.0') && !versionIn('2.2.0', '2.1.302', '2.2.0'));
  });
});

describe('Counting and explaining', () => {
  it('never counts cached input twice', () => {
    const raw = { input: 100, cacheRead: 60, cacheWrite: 30, output: 5 };
    assert.equal(tokens('m', 'call', raw, 'inside').input, 10);
    assert.equal(tokens('m', 'call', raw, 'apart').input, 100);
    assert.equal(tokens('m', 'call', { input: 1, cacheRead: 5, output: NaN }, 'inside').input, 0);
  });
  it('reads times in seconds, milliseconds and text', () => {
    assert.equal(isoTime(1893456000), isoTime(1893456000000));
    assert.equal(isoTime('2030-01-01'), '2030-01-01T00:00:00.000Z');
    assert.equal(isoTime('soon'), undefined);
  });
  it('explains a crash in one friendly sentence', () => {
    const say = (stderr: string): Extract<TurnOutcome, { status: 'failed' }> => crashed('Codex', { code: 1, signal: null }, stderr);
    assert.deepEqual(say('starting\nError: out of cheese\nat x.js'), { status: 'failed', code: 'crashed', message: 'Codex stopped unexpectedly. It said: Error: out of cheese' });
    assert.equal(say('error: Not logged in').code, 'auth');
    assert.match(say('').message, /exit code 1/);
    assert.equal(guessFailure('all fine'), 'unknown');
  });
});

describe('The list of engines', () => {
  it('has each engine once, with the built-in ones first', () => {
    const ids = createProviders([{ engine: 'acp:mine', label: 'Mine', command: 'mine', args: [] }], { demoSpeed: 0 }).map((p) => p.id);
    assert.deepEqual(ids.slice(0, 2), ['claude', 'codex']);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes('demo'));
  });
});
