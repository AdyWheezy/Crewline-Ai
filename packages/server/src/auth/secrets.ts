import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

export const newSecret = (): string => randomBytes(32).toString('base64url');
/** Secrets are long and random, so a plain hash is enough to store. Passwords are not: see hashPassword. */
export const digest = (secret: string): string => createHash('sha256').update(secret).digest('hex');
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Read off a terminal and typed in, so no letters that look alike. 60 bits. */
export function newCode(): string {
  const c = Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}
export const plainCode = (typed: string): string => typed.toUpperCase().replace(/[^A-Z0-9]/g, '');

const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 2 ** 20 };
const derive = (password: string, salt: Buffer, cost = COST): Promise<Buffer> =>
  new Promise((done, fail) => { scrypt(password.normalize('NFKC'), salt, 32, cost, (err, key) => (err ? fail(err) : done(key))); });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${COST.N}$${COST.r}$${COST.p}$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`;
}
/** Takes as long for an unknown account as for a known one, so the time says nothing about who has an account. */
export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  const [, n, r, p, salt, key] = (stored ?? `scrypt$${COST.N}$${COST.r}$${COST.p}$AAAAAAAAAAAAAAAAAAAAAA==$${'A'.repeat(43)}=`).split('$');
  const want = Buffer.from(key ?? '', 'base64');
  const got = await derive(password, Buffer.from(salt ?? '', 'base64'), { ...COST, N: Number(n), r: Number(r), p: Number(p) });
  return want.length === got.length && timingSafeEqual(want, got) && stored !== null;
}
