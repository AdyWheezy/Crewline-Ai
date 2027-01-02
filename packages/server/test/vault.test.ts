import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lineRedactor, redactor } from '../src/auth/redact.ts';
import { FileVault } from '../src/auth/vault.ts';
import { Store } from '../src/store/store.ts';

const inFolder = (fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'crewline vault '));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
// Put together here, so that no scanner takes this file for a leak.
const token = (start: string, n = 36): string => start + 'a1B2c3D4e5F6g7H8i9J0'.repeat(5).slice(0, n);

test('a key comes back after a restart, and the database alone gives nothing away', () => inFolder((dir) => {
  const store = new Store(':memory:'), vault = new FileVault(store, dir), secret = 'correct horse battery é';
  vault.put('con_1', secret);
  assert.equal(new FileVault(store, dir).get('con_1'), secret);
  const { sealed } = store.one<{ sealed: Uint8Array }>('select sealed from secret')!;
  assert.equal(Buffer.from(sealed).includes('horse'), false);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'secret.key')).mode & 0o777, 0o600);

  store.run('insert into secret (id, sealed) values (?, ?)', 'con_2', sealed);
  assert.equal(vault.get('con_2'), null, 'a sealed key only opens under its own connection');
  const bent = Buffer.from(sealed); bent[bent.length - 1]! ^= 1;
  store.run('update secret set sealed = ? where id = ?', bent, 'con_1');
  assert.equal(vault.get('con_1'), null);
  assert.equal(vault.get('con_9'), null);
  store.close();
}));

test('a replaced key file means entering keys again, and a damaged one is said', () => inFolder((dir) => {
  const store = new Store(':memory:');
  new FileVault(store, dir).put('con_1', 'something-long');
  rmSync(join(dir, 'secret.key'));
  const vault = new FileVault(store, dir);
  assert.equal(vault.get('con_1'), null);
  assert.equal(vault.redact('fine'), 'fine');
  writeFileSync(join(dir, 'secret.key'), readFileSync(join(dir, 'secret.key'), 'utf8').slice(0, 10));
  assert.throws(() => new FileVault(store, dir), /is damaged/);
  store.close();
}));

test('stored keys are hidden in every form they turn up in, until they are removed', () => inFolder((dir) => {
  const store = new Store(':memory:'), vault = new FileVault(store, dir), secret = 'p@ss/word+with"quote';
  vault.put('con_1', secret);
  vault.put('con_2', 'short');
  for (const form of [secret, encodeURIComponent(secret), JSON.stringify(secret), Buffer.from(secret).toString('base64')]) {
    const out = vault.redact(`before ${form} after`);
    assert.match(out, /^before "?\[hidden\]"?=* after$/, form);
  }
  assert.equal(vault.redact('a short word'), 'a short word');
  vault.remove('con_1');
  assert.equal(vault.redact(secret), secret);
  store.close();
}));

test('anything that looks like a credential is hidden, and ordinary words are not', () => {
  const redact = redactor([]);
  for (const t of [token('sk-ant-api03-'), token('sk-proj-'), token('sk-'), token('sk_live_'), token('ghp_'), token('github_pat_'), token('glpat-'), token('xoxb-'), token('npm_'), token('AIza', 35), `AKIA${'ABCD1234EFGH5678'}`,
    `${token('eyJ')}.${token('eyJ')}.${token('x')}`]) assert.equal(redact(`key: ${t}, next`), 'key: [hidden], next', t);
  assert.equal(redact('git clone https://me:letmein@example.com/x.git'), 'git clone https://[hidden]@example.com/x.git');
  assert.equal(redact('Authorization: Bearer abcdefgh1234'), 'Authorization: Bearer [hidden]');
  const pem = `-----BEGIN RSA PRIVATE KEY-----\nMIIabc-def\nxyz=\n-----END RSA PRIVATE KEY-----`;
  assert.equal(redact(`a\n${pem}\nb`), 'a\n[hidden]\nb');
  assert.equal(redact(`a\n${pem.slice(0, 60)}`), 'a\n[hidden]');
  for (const fine of ['class="sk-loading-indicator-large-primary"', 'task-force-of-many-people-in-one-room-1', 'http://localhost:3000/a@b', 'commit 3f2a9c81d0e4b7a6c5f3e2d1c0b9a8f7e6d5c4b3', 'npm_config_cache']) assert.equal(redact(fine), fine);
});

test('a secret cut in two by streaming is still hidden', () => {
  const t = token('ghp_'), whole = `one\ntoken ${t} here\n-----BEGIN PRIVATE KEY-----\nabc\ndef\n-----END PRIVATE KEY-----\nlast`;
  for (const size of [1, 7, 50]) {
    const lines = lineRedactor(redactor([]));
    let out = '';
    for (let i = 0; i < whole.length; i += size) out += lines.push(whole.slice(i, i + size));
    assert.equal(out + lines.end(), 'one\ntoken [hidden] here\n[hidden]\nlast', `in pieces of ${size}`);
  }
  const endless = lineRedactor(redactor([]));
  assert.ok(endless.push('word '.repeat(10_000)).length > 40_000, 'one endless line is not held for ever');
});

test('hiding keeps up with a very talkative program', () => {
  const redact = redactor(Array.from({ length: 10 }, (_, i) => `stored-secret-number-${i}`));
  const worst = ['sk-'.repeat(700_000), '-----BEGIN '.repeat(190_000), '://a:'.repeat(400_000), 'eyJ'.repeat(700_000), 'authorization '.repeat(150_000), `-----BEGIN PRIVATE KEY-----${'-'.repeat(2_000_000)}`, 'a normal line of test output, nothing to see\n'.repeat(45_000)];
  for (const text of worst) {
    const began = performance.now();
    redact(text);
    const ms = performance.now() - began;
    assert.ok(ms < 1000, `${text.slice(0, 20)}: ${ms.toFixed(0)} ms for 2 MB`);
  }
});
