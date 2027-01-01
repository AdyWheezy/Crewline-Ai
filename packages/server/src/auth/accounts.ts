import { RANK, type AuthStep, type AuthSteps, type Member, type Role } from '@crewline/protocol';
import { z } from 'zod';
import type { Config } from '../ports.ts';
import { Refused } from '../ports.ts';
import type { Store } from '../store/store.ts';
import { Limiter } from './limiter.ts';
import { Links, type LinkDoc } from './links.ts';
import { checkPassword, hashPassword } from './secrets.ts';
import { Sessions, type Session } from './sessions.ts';

const secret = z.string().min(10).max(100), name = z.string().trim().min(1).max(60);
const email = z.email().max(200).transform((e) => e.toLowerCase()), password = z.string().min(12, 'Use at least 12 characters.').max(200);
export const STEP_INPUT = {
  link: z.object({ secret }),
  password: z.object({ email: z.string().trim().max(200).transform((e) => e.toLowerCase()), password: z.string().min(1).max(200) }),
  setup: z.object({ code: z.string().min(4).max(40), name, email: email.optional(), password: password.optional() }),
  join: z.object({ secret, name, email, password }),
  'new-password': z.object({ current: z.string().max(200).optional(), password }),
  'sign-out': z.object({ everywhere: z.boolean().optional() }),
} satisfies { [K in AuthStep]: z.ZodType<AuthSteps[K], unknown> };

/** Too many tries. Says how long to wait. */
export class SlowDown extends Error {
  readonly seconds: number;
  constructor(seconds: number) { super(`Too many tries. Wait ${seconds < 90 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`} and try again.`); this.seconds = seconds; }
}

const STALE = { used: 'That link was already used. Ask for a new one.', expired: 'That link is too old. Ask for a new one.', unknown: "That link doesn't work. Ask for a new one." };
const TEN_MINUTES = 10 * 60_000;

/** Who may come in, and how. Knows nothing about HTTP. */
export class Accounts {
  readonly sessions: Sessions;
  readonly links: Links;
  readonly #store: Store;
  readonly #config: Pick<Config, 'edition'>;
  #byAddress = new Limiter(20, TEN_MINUTES);
  #byBoth = new Limiter(8, TEN_MINUTES);
  /** Higher, because reaching it locks the real person out too. */
  #byEmail = new Limiter(50, TEN_MINUTES);
  /** A code is short enough to type, so guesses count against the server as a whole. Links are too long to guess. */
  #codes = new Limiter(60, TEN_MINUTES);

  constructor(store: Store, config: Pick<Config, 'edition'>) { this.#store = store; this.#config = config; this.sessions = new Sessions(store); this.links = new Links(store); }

  owner(): Member | null { return this.#store.list('member', `json_extract(doc, '$.role') = 'owner'`)[0] ?? null; }
  /** What the sign-in screen should show. */
  next(): 'setup' | 'password' | 'link' { return !this.owner() ? 'setup' : this.#config.edition === 'team' ? 'password' : 'link'; }

  addMember(row: { name: string; email: string | null; role: Role }): Member {
    return this.#store.commit({ type: 'member.joined', text: `${row.name} joined` }, (w) => w.add('member', { ...row, disabledAt: null, lastSeenAt: this.#store.now().toISOString() }));
  }
  /** On a computer that only its owner can reach, being able to start Crewline is proof enough. */
  ensureOwner(name = 'You'): Member { return this.owner() ?? this.addMember({ name, email: null, role: 'owner' }); }

  /** `by` is who made it for somebody else, so that it goes when they do. */
  signInLink(memberId: string, by?: string): { secret: string; expiresAt: string } { return this.links.make({ kind: 'link', memberId, ...(by ? { by } : {}) }); }

  #slow(address: string, code = false): void {
    const wait = this.#byAddress.take(address) || (code ? this.#codes.take('all') : 0);
    if (wait) throw new SlowDown(wait);
  }
  #spend<K extends LinkDoc['kind'], T>(kind: K, value: string, then: (doc: Extract<LinkDoc, { kind: K }>) => T): T {
    const got = this.links.use(kind, value, then);
    if (!got.ok) throw new Refused(403, kind === 'setup' ? "That code doesn't work. Look for the newest one where Crewline is running." : STALE[got.why]);
    return got.value;
  }

  link({ secret: value }: AuthSteps['link'], address: string): Member {
    this.#slow(address);
    return this.#spend('link', value, ({ memberId }) => {
      const member = this.#store.get('member', memberId);
      if (!member || member.disabledAt) throw new Refused(403, 'This account is turned off.');
      return member;
    });
  }

  async password({ email: typed, password: given }: AuthSteps['password'], address: string): Promise<Member> {
    if (this.#config.edition !== 'team') throw new Refused(403, 'Passwords are only used in the team version. Here you sign in with a link.');
    const wait = this.#byAddress.take(address) || this.#byBoth.take(`${address} ${typed}`) || this.#byEmail.take(typed);
    if (wait) throw new SlowDown(wait);
    const login = this.#store.one<{ memberId: string; passwordHash: string }>('select memberId, passwordHash from login where email = ?', typed);
    const right = await checkPassword(given, login?.passwordHash ?? null);
    const member = login && this.#store.get('member', login.memberId);
    if (!right || !member || member.disabledAt) throw new Refused(403, "That email and password don't match.");
    this.#byBoth.clear(`${address} ${typed}`);
    this.#byEmail.clear(typed);
    return member;
  }

  async setup(input: AuthSteps['setup'], address: string): Promise<Member> {
    this.#slow(address, true);
    if (this.owner()) throw new Refused(409, 'This Crewline already has an owner.');
    const team = this.#config.edition === 'team';
    if (team && !(input.email && input.password)) throw new Refused(422, 'Enter an email and a password.');
    if (!this.links.usable('setup', input.code)) return this.#spend('setup', input.code, (): never => { throw new Error('unreachable'); });
    const hash = team ? await hashPassword(input.password!) : null;
    return this.#spend('setup', input.code, () => {
      if (this.owner()) throw new Refused(409, 'This Crewline already has an owner.');
      const member = this.addMember({ name: input.name, email: input.email ?? null, role: 'owner' });
      if (hash) this.#saveLogin(member.id, input.email!, hash);
      return member;
    });
  }

  async join(input: AuthSteps['join'], address: string): Promise<Member> {
    this.#slow(address);
    if (this.#config.edition !== 'team') throw new Refused(403, 'Invites are only used in the team version.');
    if (!this.links.usable('join', input.secret)) return this.#spend('join', input.secret, (): never => { throw new Error('unreachable'); });
    const hash = await hashPassword(input.password);
    return this.#spend('join', input.secret, (doc) => {
      // An invite is worth no more than the person who made it is now.
      const by = this.#store.get('member', doc.by);
      if (!by || by.disabledAt || RANK[by.role] < Math.max(RANK.admin, RANK[doc.role])) throw new Refused(403, STALE.unknown);
      if (this.#store.one('select 1 from login where email = ?', input.email)) throw new Refused(409, 'Someone already uses that email here. Sign in instead.');
      const member = this.addMember({ name: input.name, email: input.email, role: doc.role });
      this.#saveLogin(member.id, input.email, hash);
      return member;
    });
  }

  /** Every other session ends: whoever else had the old password is out. */
  async newPassword({ member, hash, createdAt }: Session, input: AuthSteps['new-password'], address: string): Promise<void> {
    if (this.#config.edition !== 'team' || !member.email) throw new Refused(403, "This account doesn't use a password.");
    const wait = this.#byAddress.take(address);
    if (wait) throw new SlowDown(wait);
    const login = this.#store.one<{ passwordHash: string }>('select passwordHash from login where memberId = ?', member.id);
    if (!this.#cameByLink.has(hash) || Date.parse(createdAt) < this.#store.now().getTime() - TEN_MINUTES) {
      if (!(await checkPassword(input.current ?? '', login?.passwordHash ?? null))) throw new Refused(403, "Your current password isn't right.");
    }
    const next = await hashPassword(input.password);
    this.#store.tx(() => { this.#saveLogin(member.id, member.email!, next); this.links.dropFor(member.id); });
    this.#cameByLink.delete(hash);
    this.sessions.endAll(member.id, hash);
  }
  /** Sessions that began with a one-time link, whose owner may have forgotten the old password. */
  #cameByLink = new Set<string>();
  markLinkSession(hash: string): void { this.#cameByLink.add(hash); if (this.#cameByLink.size > 1000) this.#cameByLink.delete(this.#cameByLink.values().next().value!); }

  #saveLogin(memberId: string, mail: string, passwordHash: string): void {
    this.#store.run('insert into login (memberId, email, passwordHash) values (?, ?, ?) on conflict (memberId) do update set email = excluded.email, passwordHash = excluded.passwordHash', memberId, mail.toLowerCase(), passwordHash);
  }
}
