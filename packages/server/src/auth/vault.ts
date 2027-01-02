import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Vault } from '../ports.ts';
import type { Store } from '../store/store.ts';
import { redactor } from './redact.ts';

const V1 = 1, IV = 12, TAG = 16;

/**
 * Keys people store in the app. They are sealed with AES-256-GCM, and the key for that is a file of its own, so a copy
 * of the database alone reveals nothing. Each is tied to its connection, so a sealed value can't be moved to another one.
 */
export class FileVault implements Vault {
  readonly #store: Store;
  readonly #key: Buffer;
  #redact: ((text: string) => string) | null = null;

  constructor(store: Store, dataDir: string) { this.#store = store; this.#key = loadKey(join(dataDir, 'secret.key')); }

  put(connectionId: string, secret: string): void {
    const iv = randomBytes(IV), cipher = createCipheriv('aes-256-gcm', this.#key, iv).setAAD(Buffer.from(connectionId));
    const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    this.#store.run('insert or replace into secret (id, sealed) values (?, ?)', connectionId, Buffer.concat([Buffer.of(V1), iv, cipher.getAuthTag(), data]));
    this.#redact = null;
  }
  /** Null when there is none, and when it can't be opened because the key file was replaced: either way it has to be entered again. */
  get(connectionId: string): string | null {
    const row = this.#store.one<{ sealed: Uint8Array }>('select sealed from secret where id = ?', connectionId);
    return row && this.#open(connectionId, Buffer.from(row.sealed));
  }
  remove(connectionId: string): void {
    this.#store.run('delete from secret where id = ?', connectionId);
    this.#redact = null;
  }
  redact(text: string): string {
    this.#redact ??= redactor(this.#store.all<{ id: string; sealed: Uint8Array }>('select id, sealed from secret').map((r) => this.#open(r.id, Buffer.from(r.sealed))).filter((s) => s !== null));
    return this.#redact(text);
  }

  #open(id: string, sealed: Buffer): string | null {
    if (sealed[0] !== V1 || sealed.length < 1 + IV + TAG) return null;
    try {
      const opener = createDecipheriv('aes-256-gcm', this.#key, sealed.subarray(1, 1 + IV), { authTagLength: TAG }).setAAD(Buffer.from(id)).setAuthTag(sealed.subarray(1 + IV, 1 + IV + TAG));
      return Buffer.concat([opener.update(sealed.subarray(1 + IV + TAG)), opener.final()]).toString('utf8');
    } catch { return null; }
  }
}

/** The one secret everything else is made from. Made the first time. */
export function loadKey(file: string): Buffer {
  mkdirSync(dirname(file), { recursive: true });
  try { writeFileSync(file, `${randomBytes(32).toString('base64')}\n`, { flag: 'wx', mode: 0o600, flush: true }); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
  // Not every disk supports this, and on Windows the person's own folder already keeps others out.
  try { chmodSync(file, 0o600); } catch { /* carry on */ }
  const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error(`The key file ${file} is damaged. Put back a copy, or delete it and enter your saved keys again.`);
  return key;
}
