import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Limiter } from '../src/auth/limiter.ts';
import { checkPassword, hashPassword } from '../src/auth/secrets.ts';
import { open, type Reply } from './harness.ts';

const GOOD = 'correct horse battery';
const cookieOf = (r: Reply): string => r.headers['set-cookie']!.split(';')[0]!;

test('a sign-in link works once, and the cookie is locked down', async () => {
  const s = await open();
  try {
    const me = s.front.accounts.ensureOwner(), { secret } = s.front.accounts.signInLink(me.id);
    assert.equal((await s.send('GET', '/api/me')).body.next, 'link');
    const first = await s.post('/auth/link', { secret });
    assert.equal(first.status, 200);
    assert.equal(first.body.member.id, me.id);
    assert.match(first.headers['set-cookie']!, /; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    const again = await s.post('/auth/link', { secret });
    assert.equal(again.status, 403);
    assert.match(again.body.error, /already used/);
    assert.equal((await s.post('/auth/link', { secret: 'x'.repeat(43) })).status, 403);

    const cookie = cookieOf(first), stored = JSON.stringify([s.store.all('select * from session'), s.store.all('select * from link'), s.store.eventsSince(0)]);
    assert.ok(!stored.includes(secret) && !stored.includes(cookie.split('=')[1]!), 'neither secret is stored');
    assert.equal((await s.send('GET', '/api/me', { headers: { cookie } })).status, 200);
    assert.equal((await s.post('/auth/sign-out', {}, cookie)).status, 200);
    assert.equal((await s.send('GET', '/api/me', { headers: { cookie } })).status, 401);
  } finally { await s.close(); }
});

test('two people racing for one link: one gets in', async () => {
  const s = await open();
  try {
    const { secret } = s.front.accounts.signInLink(s.front.accounts.ensureOwner().id);
    const got = await Promise.all(Array.from({ length: 6 }, () => s.post('/auth/link', { secret })));
    assert.equal(got.filter((r) => r.status === 200).length, 1);
  } finally { await s.close(); }
});

test('an unclaimed server needs the code from its log', async () => {
  const s = await open({ edition: 'team' });
  try {
    const { secret: code } = s.front.accounts.links.make({ kind: 'setup' });
    assert.equal((await s.send('GET', '/api/me')).body.next, 'setup');
    const claim = { name: 'Sam', email: 'Sam@Example.com', password: GOOD };
    assert.equal((await s.post('/auth/setup', { ...claim, code: 'AAAA-BBBB-CCCC' })).status, 403);
    assert.equal((await s.post('/auth/setup', { ...claim, code, password: 'short' })).status, 400);
    const ok = await s.post('/auth/setup', { ...claim, code: code.toLowerCase().replaceAll('-', ' ') });
    assert.equal(ok.body.member.role, 'owner');
    assert.equal((await s.post('/auth/setup', { ...claim, code })).status, 409, 'there is only one owner');
    assert.equal((await s.send('GET', '/api/me')).body.next, 'password');

    const right = await s.post('/auth/password', { email: 'sam@example.com', password: GOOD });
    assert.equal(right.status, 200);
    const wrong = await s.post('/auth/password', { email: 'sam@example.com', password: 'wrong' }), nobody = await s.post('/auth/password', { email: 'no@example.com', password: 'wrong' });
    assert.deepEqual(wrong.body, nobody.body, 'the answer does not say who has an account');
  } finally { await s.close(); }
});

test('guessing a password is slowed down', async () => {
  const s = await open({ edition: 'team' });
  try {
    s.front.accounts.ensureOwner();
    let last: Reply | null = null;
    for (let i = 0; i < 9; i++) last = await s.post('/auth/password', { email: 'sam@example.com', password: 'guess' });
    assert.equal(last!.status, 429);
    assert.ok(last!.body.retryAfter > 500);
  } finally { await s.close(); }
});

test('open invites can be seen and cancelled, and say nothing that opens them', async () => {
  const s = await open({ edition: 'team' });
  try {
    const owner = s.person('owner'), admin = s.person('admin'), member = s.person('member');
    const { url } = await s.call('member.invite', { role: 'member', label: 'Kim' }, admin.cookie), secret = url.split('#join=')[1]!, join = { secret, name: 'Kim', email: 'kim@example.com', password: GOOD };
    const { url: other } = await s.call('member.invite', { role: 'viewer', label: 'Lee' }, admin.cookie);
    const { invites } = await s.call('member.invites', {}, owner.cookie), kim = invites.find((i) => i.label === 'Kim')!;
    assert.deepEqual([invites.length, kim.role, kim.by], [2, 'member', admin.member.id]); assert.ok(!JSON.stringify(invites).includes(secret));
    for (const [name, input] of [['member.invites', {}], ['member.cancelInvite', { id: kim.id }]] as const) assert.equal((await s.post(`/api/${name}`, input, member.cookie)).status, 403);
    await s.call('member.cancelInvite', { id: kim.id }, admin.cookie);
    assert.equal((await s.post('/auth/join', join)).status, 403);
    assert.equal((await s.post('/api/member.cancelInvite', { id: kim.id }, admin.cookie)).status, 404);
    assert.equal((await s.post('/auth/join', { ...join, secret: other.split('#join=')[1]! })).status, 200, 'the others still work');
    assert.equal((await s.call('member.invites', {}, owner.cookie)).invites.length, 0);
    const { url: high } = await s.call('member.invite', { role: 'admin' }, owner.cookie), [boss] = (await s.call('member.invites', {}, admin.cookie)).invites;
    assert.ok(high); assert.equal(boss!.role, 'admin');
  } finally { await s.close(); }
});

test('an invite makes one person with the role it was made for', async () => {
  const s = await open({ edition: 'team' });
  try {
    const owner = s.person('owner'), admin = s.person('admin'), viewer = s.person('viewer');
    const { url } = await s.call('member.invite', { role: 'member', label: 'Kim' }, admin.cookie), secret = url.split('#join=')[1]!;
    assert.ok(url.startsWith(`${s.url}/#join=`));
    const join = { secret, name: 'Kim', email: 'kim@example.com', password: GOOD };
    assert.equal((await s.post('/auth/join', { ...join, role: 'owner' })).body.member.role, 'member', 'asking for more gives nothing');
    assert.equal((await s.post('/auth/join', join)).status, 403);
    assert.equal((await s.post('/auth/link', { secret })).status, 403, 'an invite is not a sign-in link');

    const kim = s.store.list('member').find((m) => m.name === 'Kim')!;
    assert.equal((await s.post('/api/member.invite', { role: 'viewer' }, viewer.cookie)).body.code, 'not-allowed');
    assert.equal((await s.post('/api/member.invite', { role: 'owner' }, owner.cookie)).status, 400);
    for (const id of [owner.member.id, admin.member.id]) {
      assert.notEqual((await s.post('/api/member.signInLink', { id }, admin.cookie)).status, 200, 'an admin cannot become the owner');
      assert.notEqual((await s.post('/api/member.setRole', { id, role: 'viewer' }, admin.cookie)).status, 200);
      assert.notEqual((await s.post('/api/member.disable', { id, disabled: true }, admin.cookie)).status, 200);
    }

    const kims = s.cookieFor(kim.id);
    await s.call('member.disable', { id: kim.id, disabled: true }, admin.cookie);
    assert.equal((await s.send('GET', '/api/me', { headers: { cookie: kims } })).status, 401, 'being removed takes effect at once');
    assert.equal((await s.post('/auth/password', { email: 'kim@example.com', password: GOOD })).status, 403);
  } finally { await s.close(); }
});

test('whoever is removed or may do less takes along what they handed out', async () => {
  const s = await open({ edition: 'team' });
  try {
    const owner = s.person('owner'), kim = s.person('viewer');
    let n = 0;
    const join = (url: string) => s.post('/auth/join', { secret: url.split('#join=')[1], name: 'Back again', email: `b${++n}@example.com`, password: GOOD });
    const ends = { removed: { name: 'member.disable', input: { disabled: true } }, 'made a viewer': { name: 'member.setRole', input: { role: 'viewer' } } } as const;
    for (const [how, { name, input }] of Object.entries(ends)) {
      const admin = s.person('admin'), { url } = await s.call('member.invite', { role: 'admin' }, admin.cookie), { url: lesser } = await s.call('member.invite', { role: 'viewer' }, admin.cookie);
      const link = await s.call('member.signInLink', { id: kim.member.id }, admin.cookie);
      await s.call(name, { id: admin.member.id, ...input }, owner.cookie);
      for (const u of [url, lesser]) assert.equal((await join(u)).status, 403, how);
      assert.equal((await s.post('/auth/link', { secret: link.url.split('#link=')[1] })).status, 403, 'nor can they come in as somebody else');
      if (how === 'removed') { await s.call('member.disable', { id: admin.member.id, disabled: false }, owner.cookie); assert.equal((await join(url)).status, 403, 'coming back does not bring old invites back'); }
    }
    // One made before Crewline kept track of this.
    const old = s.person('admin'), { secret } = s.front.accounts.links.make({ kind: 'join', role: 'admin', label: '', by: old.member.id });
    s.store.commit({ type: 't', text: '' }, (w) => w.set('member', s.store.must('member', old.member.id), { role: 'member' }));
    assert.equal((await join(`#join=${secret}`)).status, 403);
    assert.ok(!s.store.list('member').some((m) => m.name === 'Back again'));
    assert.equal((await join((await s.call('member.invite', { role: 'admin' }, owner.cookie)).url)).status, 200);
  } finally { await s.close(); }
});

test('a new password ends every other session', async () => {
  const s = await open({ edition: 'team' });
  try {
    const { secret: code } = s.front.accounts.links.make({ kind: 'setup' });
    const here = cookieOf(await s.post('/auth/setup', { code, name: 'Sam', email: 'sam@example.com', password: GOOD }));
    const there = cookieOf(await s.post('/auth/password', { email: 'sam@example.com', password: GOOD }));
    assert.equal((await s.post('/auth/new-password', { password: 'another good one' }, here)).status, 403, 'the current one is needed');
    assert.equal((await s.post('/auth/new-password', { current: GOOD, password: 'another good one' }, here)).status, 200);
    assert.equal((await s.send('GET', '/api/me', { headers: { cookie: here } })).status, 200);
    assert.equal((await s.send('GET', '/api/me', { headers: { cookie: there } })).status, 401);

    const { secret } = s.front.accounts.signInLink(s.front.accounts.owner()!.id), back = cookieOf(await s.post('/auth/link', { secret }));
    assert.equal((await s.post('/auth/new-password', { password: 'forgot the old one' }, back)).status, 200, 'someone let in by a link may not know the old one');
  } finally { await s.close(); }
});

test('someone who may only look cannot change anything', async () => {
  const s = await open({ edition: 'team' });
  try {
    const { cookie } = s.person('viewer'), before = s.store.seq;
    const { COMMANDS } = await import('@crewline/protocol/commands');
    for (const [name, def] of Object.entries(COMMANDS)) if (def.role !== 'viewer') assert.equal((await s.post(`/api/${name}`, {}, cookie)).body.code, 'not-allowed', name);
    assert.equal(s.store.seq, before);
  } finally { await s.close(); }
});

test('passwords and limits', async () => {
  const stored = await hashPassword(GOOD);
  assert.ok(await checkPassword(GOOD, stored));
  assert.ok(!(await checkPassword('no', stored)));
  assert.ok(!(await checkPassword('', null)));
  const limit = new Limiter(2, 1000);
  assert.deepEqual([limit.take('a', 0), limit.take('a', 10), limit.take('a', 20), limit.take('b', 20), limit.take('a', 1005)], [0, 0, 1, 0, 0]);
});
