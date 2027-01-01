import { createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { loadKey } from '../auth/vault.ts';

/** The header a page sends its key in. One that sends it when somebody signs in, with `new` if it has none yet, gets a key in the answer. */
export const PAGE_KEY = 'crewline-key';
/** What the secret of a sign-in that has a key starts with. It is part of the secret, so taking it off doesn't get anybody in. */
export const KEYED = 'k.';
/** What the socket speaks. A page can't add a header to one, so its key goes along as a second name, which is never answered. */
export const SPEAKS = 'crewline', KEY_PREFIX = 'key.';

/**
 * What a browser needs to be let in: a cookie, and a key kept by our own pages if they asked for one. Browsers send a cookie to every port of a
 * computer, so any other server a person opens on it, such as one an agent started, gets to see it. Pages are kept apart
 * by port, so that server never sees the key, and the cookie alone opens nothing but files whose names can't be guessed.
 */
export interface Pass { cookie: string; keyFor(secret: string): string; fits(secret: string | undefined, key: string | null | undefined): secret is string }

export function createPass(dataDir: string): Pass {
  const root = loadKey(join(dataDir, 'secret.key')), make = (what: string): Buffer => createHmac('sha256', root).update(what).digest();
  const keyFor = (secret: string): string => make(`page:${secret}`).toString('base64url');
  return {
    // Two Crewlines on one computer would otherwise sign each other out. In containers both can have the same data folder.
    cookie: `crewline_${make('cookie').toString('hex').slice(0, 8)}`,
    keyFor,
    fits(secret, key): secret is string {
      if (!secret?.startsWith(KEYED)) return !!secret;
      if (!key) return false;
      const want = Buffer.from(keyFor(secret)), got = Buffer.from(key);
      return want.length === got.length && timingSafeEqual(want, got);
    },
  };
}
/** The key among the names a socket asks for. */
export const keyIn = (protocols: string | undefined): string | undefined =>
  protocols?.split(',').map((p) => p.trim()).find((p) => p.startsWith(KEY_PREFIX))?.slice(KEY_PREFIX.length);
