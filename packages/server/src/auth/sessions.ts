import type { Member } from '@crewline/protocol';
import type { Store } from '../store/store.ts';
import { digest, newSecret } from './secrets.ts';

const DAY = 86_400_000;
const LASTS = 30 * DAY, TOUCH = 10 * 60_000, SEEN = 60 * 60_000;

export interface Session { hash: string; member: Member; createdAt: string }
/** Which sessions just ended: one, or all of a person's. */
export type Ended = { hash?: string; memberId?: string; except?: string };

/** Sign-ins. The browser holds the secret, the database only its hash. */
export class Sessions {
  readonly #store: Store;
  #listeners = new Set<(e: Ended) => void>();
  constructor(store: Store) { this.#store = store; }

  create(memberId: string, start = ''): string {
    const secret = start + newSecret(), now = this.#store.now(), at = now.toISOString();
    this.#store.tx(() => {
      this.#store.run('delete from session where expiresAt <= ?', at);
      this.#store.run('insert into session (hash, memberId, createdAt, expiresAt, lastSeenAt) values (?, ?, ?, ?, ?)', digest(secret), memberId, at, new Date(now.getTime() + LASTS).toISOString(), at);
    });
    return secret;
  }

  find(secret: string | undefined): Session | null {
    if (!secret || secret.length > 100) return null;
    const session = this.byHash(digest(secret));
    if (session) this.#touch(session);
    return session;
  }

  byHash(hash: string): Session | null {
    const row = this.#store.one<{ memberId: string; createdAt: string; expiresAt: string }>('select memberId, createdAt, expiresAt from session where hash = ?', hash);
    if (!row || row.expiresAt <= this.#store.now().toISOString()) return null;
    const member = this.#store.get('member', row.memberId);
    return member && !member.disabledAt ? { hash, member, createdAt: row.createdAt } : null;
  }

  /** Keeps a session in use alive. Written rarely, because this runs on every request. */
  #touch({ hash, member }: Session): void {
    const now = this.#store.now(), at = now.toISOString();
    const stale = this.#store.run('update session set lastSeenAt = ?, expiresAt = ? where hash = ? and lastSeenAt < ?', at, new Date(now.getTime() + LASTS).toISOString(), hash, new Date(now.getTime() - TOUCH).toISOString());
    if (stale && (!member.lastSeenAt || Date.parse(member.lastSeenAt) < now.getTime() - SEEN))
      this.#store.commit({ type: 'member.seen', text: '' }, (w) => w.set('member', this.#store.must('member', member.id), { lastSeenAt: at }));
  }

  end(hash: string): void { this.#store.run('delete from session where hash = ?', hash); this.#tell({ hash }); }
  endAll(memberId: string, except = ''): void {
    this.#store.run('delete from session where memberId = ? and hash != ?', memberId, except);
    this.#tell({ memberId, except });
  }
  onEnd(fn: (e: Ended) => void): () => void { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  #tell(e: Ended): void { for (const l of this.#listeners) l(e); }
}
