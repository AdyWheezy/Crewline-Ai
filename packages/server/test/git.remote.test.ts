import assert from 'node:assert/strict';
import { chmodSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { createGit } from '../src/git/index.ts';
import { createPulls } from '../src/git/pulls.ts';
import { githubHost, parseAddress, reach } from '../src/git/access.ts';
import { TOKEN, commit, host, hosted, join, kit, local, put, sh, tipOf, work, type Host, type Kit } from './gitKit.ts';

let k: Kit, h: Host;
before(async () => { k = kit((name) => (name === h.host ? { token: TOKEN, api: `${h.url}/api/v3` } : null)); h = await host(k); });
after(async () => { await h.close(); k.close(); });

/** One repository on the host for each test. */
async function shop(name: string, files: Record<string, string> = { 'a.txt': 'one\n' }) {
  const { p, bare, seed } = await hosted(k, h, name, files), hook: Host['hook'][string] = (h.hook[name] = {});
  const tip = (branch = 'main'): Promise<string> => tipOf(k, bare, branch);
  const ready = async (id: string, made: Record<string, string>): Promise<{ sha: string; base: string; head: string }> => {
    await sh(k, seed, 'fetch', '-q', bare, '+refs/heads/main:refs/remotes/host/main'); await sh(k, seed, 'checkout', '-q', '-B', id, 'refs/remotes/host/main');
    const head = await commit(k, seed, made); await sh(k, seed, 'push', '-q', bare, `${id}:refs/heads/work/${id}`);
    const c = await k.git.combine(p, head, `Merge ${id}`);
    assert.ok(c.ok);
    return { sha: c.sha, base: c.base, head };
  };
  /** Somebody else pushes straight to the host. */
  const someone = async (file: string, branch = 'main'): Promise<string> => {
    await sh(k, seed, 'fetch', '-q', bare, '+refs/heads/*:refs/remotes/host/*'); await sh(k, seed, 'checkout', '-q', '-B', 'tmp', `refs/remotes/host/${branch}`);
    const sha = await commit(k, seed, { [file]: file }); await sh(k, seed, 'push', '-q', bare, `HEAD:refs/heads/${branch}`);
    return sha;
  };
  return { p, bare, seed, hook, tip, ready, someone, url: `${h.url}/acme/${name}` };
}
const isPush = (url: string): boolean => url.endsWith('/git-receive-pack');

describe('a project on a host', { concurrency: true }, () => {
test('a remote project, from first look to merged', async () => {
  const { p, tip, url } = await shop('shop', { 'a.txt': 'one\n', 'go.mod': 'module x\n' });
  const seen = await k.git.inspect(url);
  assert.deepEqual([seen.ok, seen.name, seen.kind, seen.defaultBranch, seen.setup, seen.checks[0]?.command], [true, 'shop', 'remote', 'main', 'go mod download', 'go test ./...']);
  const w = await work(k, p, 'att_1', { 'b.txt': 'b\n' }), s = await k.git.submit(p, w.path, w.base), c = await k.git.combine(p, s.headSha, 'Merge it');
  assert.ok(c.ok); assert.deepEqual(s.problems, []);
  assert.deepEqual(await k.git.push(p, c.sha, 'main', c.base), { ok: true });
  assert.equal(await tip(), c.sha);
  assert.equal(await k.git.contains(p, 'main', s.headSha), true);
});

test('the answer to a push gets lost, or nobody wrote it down: it still counts once', async () => {
  const { p, tip, ready, someone, hook } = await shop('lost');
  const r = await ready('att_2', { 'c.txt': 'c\n' });
  hook.after = (url) => { if (!isPush(url)) return; hook.after = undefined; return 'drop'; };
  assert.deepEqual(await k.git.push(p, r.sha, 'main', r.base), { ok: true });
  assert.equal(hook.after, undefined, 'the answer should have been dropped');
  assert.equal(await tip(), r.sha);
  assert.deepEqual(await k.git.push(p, r.sha, 'main', r.base), { ok: true });
  // A server that starts again knows nothing, and others have pushed on top since.
  const later = await someone('later.txt'), again = createGit({ dataDir: k.data, github: () => ({ token: TOKEN, api: `${h.url}/api/v3` }), log: () => {} });
  assert.deepEqual(await again.push(p, r.sha, 'main', r.base), { ok: true });
  const c = await again.combine(p, r.head, 'Again');
  assert.ok(c.ok); assert.deepEqual([c.sha, await tip()], [later, later]);
});

test('the push never went out: the branch is where it was, and trying again works', async () => {
  const { p, tip, ready, hook } = await shop('never');
  const r = await ready('att_3', { 'd.txt': 'd\n' });
  hook.before = (url) => (isPush(url) ? 'drop' : undefined);
  const lost = await k.git.push(p, r.sha, 'main', r.base);
  hook.before = undefined;
  assert.ok(!lost.ok); assert.equal(lost.reason, 'offline'); assert.equal(await tip(), r.base);
  assert.deepEqual(await k.git.push(p, r.sha, 'main', r.base), { ok: true });
});

test('somebody else pushes first, even at the very last moment: theirs stays', async () => {
  const { p, bare, seed, tip, ready, someone, hook } = await shop('race');
  const r = await ready('att_4', { 'e.txt': 'e\n' }), early = await someone('early.txt'), no = await k.git.push(p, r.sha, 'main', r.base);
  assert.ok(!no.ok); assert.equal(no.reason, 'moved'); assert.equal(await tip(), early);
  const c = await k.git.combine(p, r.head, 'Again'); assert.ok(c.ok);
  // Between our last look and the host's own check.
  const next = await sh(k, seed, 'commit-tree', '-p', early, '-m', 'last moment', `${early}^{tree}`); await sh(k, seed, 'push', '-q', bare, `${next}:refs/heads/side`);
  const { execFileSync } = await import('node:child_process');
  hook.before = (url) => { if (isPush(url)) { hook.before = undefined; execFileSync('git', ['update-ref', 'refs/heads/main', next], { cwd: bare }); } };
  const race = await k.git.push(p, c.sha, 'main', c.base);
  assert.ok(!race.ok); assert.equal(race.reason, 'moved'); assert.equal(await tip(), next);
});

test('a host that says no is quoted, and secrets never are', async () => {
  const { p, bare, ready, url } = await shop('strict');
  const r = await ready('att_5', { 'f.txt': 'f\n' });
  put(bare, { 'hooks/pre-receive': '#!/bin/sh\necho "main needs a review"\nexit 1\n' }); chmodSync(join(bare, 'hooks', 'pre-receive'), 0o755);
  const no = await k.git.push(p, r.sha, 'main', r.base);
  put(bare, { 'hooks/pre-receive': '#!/bin/sh\nexit 0\n' });
  assert.ok(!no.ok); assert.equal(no.reason, 'rejected'); assert.match(no.detail, /didn't let main change \(pre-receive hook declined\)\. It said: main needs a review If the branch is protected/);
  const wrong = createGit({ dataDir: join(k.dir, 'other'), github: () => ({ token: 'wrong-token-value', api: `${h.url}/api/v3` }), log: () => {} });
  await assert.rejects(wrong.sync(p), (e: Error) => /didn't accept the token/.test(e.message) && !e.message.includes('wrong-token'));
  const none = createGit({ dataDir: join(k.dir, 'none'), github: () => null, log: () => {} });
  assert.match((await none.inspect(url)).problem!, /wants you to sign in/);
  assert.ok(h.seen.some((s) => s.url.startsWith('/acme/strict') && !s.auth));
  // The token was used, and written nowhere.
  assert.ok(h.seen.some((s) => s.auth?.startsWith('Basic ')));
  const forms = [TOKEN, Buffer.from(`x-access-token:${TOKEN}`).toString('base64')];
  const walk = (dir: string): void => { for (const e of readdirSync(dir, { withFileTypes: true })) { const f = join(dir, e.name); if (e.isDirectory()) walk(f); else if (statSync(f).size < 1e6) { const text = readFileSync(f, 'latin1'); assert.ok(!forms.some((x) => text.includes(x)), `the token is in ${f}`); } } };
  walk(k.data);
  assert.ok(!k.logs.join().includes(TOKEN));
});

test('a token goes to its own host only, and never over plain http by accident', () => {
  const look = (name: string) => (name === 'github.com' ? { token: 't0ken', api: 'https://api.github.com' } : null);
  assert.equal(reach(parseAddress('http://github.com/a/b'), look).signedIn, false);
  assert.equal(reach(parseAddress('https://github.com.evil.example/a/b'), look).signedIn, false);
  const r = reach(parseAddress('git@github.com:a/b.git'), look);
  assert.deepEqual([r.url, r.options.config![0]![0]], ['https://github.com/a/b.git', 'http.https://github.com/.extraheader']);
  assert.deepEqual([null, 'https://code.example.com', 'https://code.example.com/api/v3/', 'https://acme.ghe.com', 'https://api.github.com'].map((u) => Object.values(githubHost(u))),
    [['github.com', 'https://api.github.com'], ['code.example.com', 'https://code.example.com/api/v3'], ['code.example.com', 'https://code.example.com/api/v3'], ['acme.ghe.com', 'https://api.acme.ghe.com'], ['github.com', 'https://api.github.com']]);
});

test('a task branch replaces our own earlier push, and nobody else\'s', async () => {
  const { p, tip, someone } = await shop('branches');
  const w = await work(k, p, 'att_6', { 'g.txt': 'g\n' }), first = await k.git.submit(p, w.path, w.base);
  assert.deepEqual(await k.git.pushBranch(p, first.headSha, 'crewline/shop-6'), { ok: true });
  await sh(k, w.path, 'commit', '-q', '--amend', '-m', 'Better');
  const second = await k.git.submit(p, w.path, w.base);
  assert.deepEqual(await k.git.pushBranch(p, second.headSha, 'crewline/shop-6'), { ok: true });
  const theirs = await someone('h.txt', 'crewline/shop-6'), no = await k.git.pushBranch(p, first.headSha, 'crewline/shop-6');
  assert.ok(!no.ok); assert.equal(no.reason, 'moved'); assert.equal(await tip('crewline/shop-6'), theirs);
  await assert.rejects(k.git.pushBranch(p, first.headSha, 'main'), /Refusing/);
});

test('a merged task branch leaves nothing behind on the host', async () => {
  const { p, bare, ready } = await shop('tidy');
  const r = await ready('att_7', { 'i.txt': 'i\n' });
  await k.git.pushBranch(p, r.head, 'crewline/shop-7'); await k.git.push(p, r.sha, 'main', r.base);
  await new Promise((done) => setTimeout(done, 1100));
  await k.git.prune(p, 0);
  assert.equal(await sh(k, bare, 'branch', '--list', 'crewline/shop-7'), '');
});

test('a pull request is opened once, whatever happens in between', async () => {
  const { p, hook, url } = await shop('pulls');
  const pulls = createPulls({ github: (name) => (name === h.host ? { token: TOKEN, api: `${h.url}/api/v3` } : null), remoteOf: (x) => k.git.remoteOf(x), log: () => {} }), pr = { ...p, landing: 'pull_request' as const };
  assert.equal(await pulls.available(pr), true);
  hook.after = (url) => { if (!url.endsWith('/pulls')) return; hook.after = undefined; return 'drop'; };
  await assert.rejects(pulls.open(pr, 'crewline/x', 'main', 'Title', 'Body', '<!-- crewline:t1 -->'), /couldn't reach/);
  const one = await pulls.open(pr, 'crewline/x', 'main', 'Title', 'Body', '<!-- crewline:t1 -->');
  assert.deepEqual([one.number, h.pulls.length, h.pulls[0]!.body, (h.pulls[0]!.base as { ref: string }).ref], [1, 1, 'Body\n\n<!-- crewline:t1 -->', 'main']);
  assert.deepEqual(await pulls.state(pr, one.url), { state: 'open', sha: 'f'.repeat(40) });
  Object.assign(h.pulls[0]!, { state: 'closed', merged_at: 'now', merge_commit_sha: 'a'.repeat(40) });
  assert.deepEqual(await pulls.state(pr, one.url), { state: 'merged', sha: 'a'.repeat(40) });
  assert.equal((await pulls.open(pr, 'crewline/renamed', 'main', 'Title', 'Body', '<!-- crewline:t1 -->')).number, 1);
  // Closed by a person without merging: a new one is a new one.
  Object.assign(h.pulls[0]!, { merged_at: null });
  assert.deepEqual([(await pulls.state(pr, one.url)).state, (await pulls.open(pr, 'crewline/x', 'main', 'Title', 'Body', '<!-- crewline:t1 -->')).number], ['closed', 2]);
  await assert.rejects(pulls.state(pr, 'https://evil.example/acme/pulls/pull/1'), /isn't a pull request in this project/);
  await assert.rejects(pulls.state(pr, `${url}er/pull/1`), /isn't a pull request in this project/);
});

test('a folder that uses pull requests follows its host, and says so when it has none', async () => {
  const { seed, tip, url } = await shop('folder');
  await sh(k, seed, 'checkout', '-q', '-f', 'main');
  const q = local(seed, { landing: 'pull_request' }), w = await work(k, q, 'att_1', { 'j.txt': 'j\n' }), s = await k.git.submit(q, w.path, w.base);
  const no = await k.git.pushBranch(q, s.headSha, 'crewline/j');
  assert.ok(!no.ok); assert.match(no.detail, /isn't connected to a host/);
  await sh(k, seed, 'remote', 'add', 'origin', `${url}.git`);
  assert.equal(await k.git.sync(q), await tip());
  assert.deepEqual(await k.git.pushBranch(q, s.headSha, 'crewline/j'), { ok: true });
  assert.equal(await tip('crewline/j'), s.headSha);
});


test('offline is said plainly', async () => {
  const { p, ready } = await shop('offline');
  const r = await ready('att_8', { 'z.txt': 'z\n' });
  // A port nobody listens on.
  const gone = { ...p, source: { kind: 'remote' as const, url: 'http://127.0.0.1:9/acme/offline.git' } }, no = await k.git.push(gone, r.sha, 'main', r.base);
  assert.ok(!no.ok); assert.equal(no.reason, 'offline'); assert.match(no.detail, /couldn't reach 127\.0\.0\.1/);
  await assert.rejects(k.git.sync(gone), /couldn't reach/);
});
});
