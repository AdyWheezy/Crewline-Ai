import type { Role } from '@crewline/protocol';
import type { Store } from '../store/store.ts';
import { digest, newCode, newSecret, plainCode } from './secrets.ts';

export type LinkDoc = { kind: 'link'; memberId: string; by?: string } | { kind: 'join'; role: Exclude<Role, 'owner'>; label: string; by: string } | { kind: 'setup' };
const LASTS = { link: 15 * 60_000, join: 7 * 86_400_000, setup: 86_400_000 };

/** Links and codes that work once. Only their hash is kept. */
export class Links {
  readonly #store: Store;
  constructor(store: Store) { this.#store = store; }

  make(doc: LinkDoc, lasts = LASTS[doc.kind]): { secret: string; expiresAt: string } {
    const secret = doc.kind === 'setup' ? newCode() : newSecret();
    const now = this.#store.now(), expiresAt = new Date(now.getTime() + lasts).toISOString();
    this.#store.tx(() => {
      // Used ones are kept for a while, so that a second try can be told why it didn't work.
      this.#store.run('delete from link where expiresAt <= ?', new Date(now.getTime() - 7 * 86_400_000).toISOString());
      if (doc.kind === 'setup') this.#store.run(`delete from link where kind = 'setup'`);
      this.#store.run('insert into link (hash, kind, doc, expiresAt, usedAt) values (?, ?, ?, ?, null)', this.#hash(doc.kind, secret), doc.kind, JSON.stringify(doc), expiresAt);
    });
    return { secret, expiresAt };
  }

  #hash(kind: LinkDoc['kind'], secret: string): string { return digest(kind === 'setup' ? plainCode(secret) : secret); }

  /** Spends the link and does the work in one step, so two people can't use it at once and a failure doesn't waste it. */
  use<K extends LinkDoc['kind'], T>(kind: K, secret: string, then: (doc: Extract<LinkDoc, { kind: K }>) => T): { ok: true; value: T } | { ok: false; why: 'used' | 'expired' | 'unknown' } {
    const hash = this.#hash(kind, secret), at = this.#store.now().toISOString();
    return this.#store.tx(() => {
      const row = this.#store.one<{ doc: string; expiresAt: string; usedAt: string | null }>('select doc, expiresAt, usedAt from link where hash = ? and kind = ?', hash, kind);
      if (!row) return { ok: false, why: 'unknown' } as const;
      if (row.usedAt) return { ok: false, why: 'used' } as const;
      if (row.expiresAt <= at) return { ok: false, why: 'expired' } as const;
      this.#store.run('update link set usedAt = ? where hash = ?', at, hash);
      return { ok: true, value: then(JSON.parse(row.doc) as Extract<LinkDoc, { kind: K }>) } as const;
    });
  }
  /** Whether a link could still be used, without spending it. Lets a slow password hash happen first. */
  usable(kind: LinkDoc['kind'], secret: string): boolean {
    return !!this.#store.one('select 1 from link where hash = ? and kind = ? and usedAt is null and expiresAt > ?', this.#hash(kind, secret), kind, this.#store.now().toISOString());
  }
  dropFor(memberId: string): void { this.#store.run(`delete from link where kind = 'link' and json_extract(doc, '$.memberId') = ?`, memberId); }
  /** Invites that still work. The id is the start of the hash, which says nothing about the secret. */
  invites(): { id: string; role: Exclude<Role, 'owner'>; label: string; by: string; expiresAt: string }[] {
    return this.#store.all<{ hash: string; doc: string; expiresAt: string }>(`select hash, doc, expiresAt from link where kind = 'join' and usedAt is null and expiresAt > ? order by expiresAt`, this.#store.now().toISOString())
      .map(({ hash, doc, expiresAt }) => { const { role, label, by } = JSON.parse(doc) as Extract<LinkDoc, { kind: 'join' }>; return { id: hash.slice(0, 16), role, label, by, expiresAt }; });
  }
  cancelInvite(id: string): void { this.#store.run(`delete from link where kind = 'join' and usedAt is null and substr(hash, 1, 16) = ?`, id); }
  /** Everything this person handed out that nobody has used yet. */
  dropBy(memberId: string): void { this.#store.run(`delete from link where usedAt is null and json_extract(doc, '$.by') = ?`, memberId); }
}
