import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.ts';

export const SESSION_COOKIE = 'crewline_session';

export type User = { id: string; email: string; name: string; role: string; color: string };

function scryptAsync(password: string, salt: Buffer, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, length, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, salt, expected] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !expected) return false;
  const want = Buffer.from(expected, 'hex');
  const got = await scryptAsync(password, Buffer.from(salt, 'hex'), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

export const newId = (prefix: string): string => prefix + randomBytes(9).toString('base64url');
export const newToken = (): string => randomBytes(32).toString('base64url');
/** Only a hash of the session token is stored, so a database leak doesn't hand out live sessions. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export async function createSession(db: Db, userId: string, days: number): Promise<string> {
  const token = newToken();
  await db.query(
    `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + ($3 || ' days')::interval)`,
    [hashToken(token), userId, String(days)],
  );
  return token;
}

export async function userForToken(db: Db, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const rows = await db.query<User>(
    `select u.id, u.email, u.name, u.role, u.color
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and u.role = 'owner'`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

/** Of these session hashes, the ones still signed in: not signed out, reset or expired. */
export async function liveSessions(db: Db, hashes: string[]): Promise<Set<string>> {
  if (!hashes.length) return new Set();
  const rows = await db.query<{ token_hash: string }>(
    `select s.token_hash from sessions s join users u on u.id = s.user_id
      where s.token_hash = any($1) and s.expires_at > now() and u.role = 'owner'`,
    [hashes],
  );
  return new Set(rows.map((r) => r.token_hash));
}

/**
 * A single-use sign-in link token for the owner, valid for 24 hours, for when they forget their password.
 * It cancels any earlier one. Only a hash is stored. Null when there is no owner yet.
 */
export async function createSigninLink(db: Db): Promise<{ token: string; email: string } | null> {
  const owner = (await db.query<{ id: string; email: string }>(`select id, email from users where role = 'owner' order by created_at limit 1`))[0];
  if (!owner) return null;
  const token = newToken();
  await db.query('update password_resets set used_at = now() where user_id = $1 and used_at is null', [owner.id]);
  await db.query(
    `insert into password_resets (token_hash, user_id, created_by, expires_at) values ($1, $2, null, now() + interval '24 hours')`,
    [hashToken(token), owner.id],
  );
  return { token, email: owner.email };
}

export async function deleteSession(db: Db, token: string | undefined): Promise<void> {
  if (token) await db.query('delete from sessions where token_hash = $1', [hashToken(token)]);
}

export async function pruneSessions(db: Db): Promise<void> {
  await db.query('delete from sessions where expires_at <= now()');
}

/** A tiny in-memory limiter for sign-in attempts: `max` tries per `windowMs` per key. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();
  private max: number;
  private windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  allow(key: string): boolean {
    const now = Date.now();
    const hit = this.hits.get(key);
    if (!hit || hit.reset <= now) {
      if (this.hits.size > 10_000) this.hits.clear();
      this.hits.set(key, { count: 1, reset: now + this.windowMs });
      return true;
    }
    hit.count++;
    return hit.count <= this.max;
  }
}
