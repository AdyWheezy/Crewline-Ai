import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DiskFiles, MAX_FILE_BYTES, cleanName, sniff } from '../src/files.ts';
import { Refused } from '../src/ports.ts';

const dir = mkdtempSync(join(tmpdir(), 'crewline files '));
after(() => rmSync(dir, { recursive: true, force: true }));
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);

test('a file comes back by its id, whatever it was called', async () => {
  const files = new DiskFiles(dir);
  const saved = await files.save('../../etc/passwd', 'image/png', bytes('hello'));
  assert.match(saved.id, /^fil_/);
  assert.deepEqual([saved.name, saved.mime, saved.size], ['passwd', 'text/plain', 5]);
  assert.equal(Buffer.from((await files.read(saved.id))!).toString(), 'hello');
  assert.deepEqual(readdirSync(join(dir, 'files')), [saved.id], 'nothing from outside is part of the path');
});

test('only an id can be read, never a path', async () => {
  const files = new DiskFiles(dir);
  writeFileSync(join(dir, 'secret.key'), 'x');
  for (const id of ['../secret.key', 'secret.key', '', 'fil_', 'fil_../../secret.key', 'fil_000000000000000000/..', 'FIL_000000000000000000', 'fil_000000000000000000']) assert.equal(await files.read(id), null, id);
});

test('empty and very large files are refused in plain words', async () => {
  const files = new DiskFiles(dir), refused = (words: RegExp) => (e: unknown) => e instanceof Refused && e.status === 422 && words.test(e.message);
  await assert.rejects(files.save('a.txt', '', new Uint8Array()), refused(/a\.txt is empty/));
  await assert.rejects(files.save('b.bin', '', new Uint8Array(MAX_FILE_BYTES + 1)), refused(/up to 10 MB/));
});

test('the type comes from what is in the file', () => {
  assert.equal(sniff(PNG, 'text/html'), 'image/png');
  assert.equal(sniff(bytes('<svg onload="x()"/>'), 'image/svg+xml'), 'text/plain');
  assert.equal(sniff(bytes('<script>x()</script>'), 'text/html'), 'text/plain');
  assert.equal(sniff(bytes('{"a":1}'), 'application/json; charset=utf-8'), 'application/json');
  assert.equal(sniff(Uint8Array.of(1, 0, 2)), 'application/octet-stream');
  assert.equal(sniff(Uint8Array.of(0xff, 0xfe, 0x41)), 'application/octet-stream');
});

test('names are safe to show', () => {
  assert.equal(cleanName('C:\\Users\\me\\shot 1.png'), 'shot 1.png');
  assert.equal(cleanName('a\u202Etxt.exe\u0000\n'), 'atxt.exe');
  assert.equal(cleanName('...'), 'file');
  assert.equal(cleanName(`${'x'.repeat(300)}.png`).length, 120);
  assert.match(cleanName(`${'x'.repeat(300)}.png`), /\.png$/);
});
