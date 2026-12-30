import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { HttpError } from './store.ts';

/**
 * Tokens entered in the app (GitHub, for now).
 *
 * They are stored AES-256-GCM encrypted. The key lives in a file outside the database, readable
 * only by the server's user, so a database dump alone doesn't reveal them, and agents (which run
 * as another user) can't read the key. Tokens never go back to the browser: only a hint, the last
 * four characters.
 */

export type SecretInfo = { set: boolean; hint: string; updated: number | null };

const GITHUB_TOKEN = /^(github_pat_|ghp_|gho_|ghu_|ghs_)[A-Za-z0-9_]{20,255}$/;
export const workspaceGithubKey = 'github_token';
export const projectGithubKey = (projectId: string) => `github_token:${projectId}`;

export class Secrets {
  private db: Db;
  private cfg: Config;
  private key: Buffer;

  constructor(db: Db, cfg: Config) {
    this.db = db;
    this.cfg = cfg;
    this.key = loadKey(cfg.secretKeyFile);
  }

  async get(name: string): Promise<string | null> {
    const rows = await this.db.query<{ value: string }>('select value from secrets where name = $1', [name]);
    if (!rows[0]) return null;
    try {
      return this.decrypt(rows[0].value);
    } catch {
      console.error(`Can't decrypt the saved secret "${name}". Was the key file replaced? Save it again in the app.`);
      return null;
    }
  }

  async info(name: string): Promise<SecretInfo> {
    const rows = await this.db.query<{ hint: string; updated_at: Date }>('select hint, updated_at from secrets where name = $1', [name]);
    return rows[0] ? { set: true, hint: rows[0].hint, updated: new Date(rows[0].updated_at).getTime() } : { set: false, hint: '', updated: null };
  }

  async set(name: string, value: string | null): Promise<void> {
    if (!value) {
      await this.db.query('delete from secrets where name = $1', [name]);
      return;
    }
    await this.db.query(
      `insert into secrets (name, value, hint, updated_at) values ($1, $2, $3, now())
       on conflict (name) do update set value = excluded.value, hint = excluded.hint, updated_at = now()`,
      [name, this.encrypt(value), value.slice(-4)],
    );
  }

  /** The token to use for a project: its own, else the workspace's, else the server's .env. */
  async githubTokenFor(projectId: string | null): Promise<string> {
    if (projectId) {
      const own = await this.get(projectGithubKey(projectId));
      if (own) return own;
    }
    return (await this.get(workspaceGithubKey)) ?? this.cfg.githubToken;
  }

  /** What the browser may know: whether tokens are set, never the tokens. */
  async githubStatus(projectIds: string[]) {
    const [workspace, ...infos] = await Promise.all([workspaceGithubKey, ...projectIds.map(projectGithubKey)].map((key) => this.info(key)));
    const projects: Record<string, SecretInfo> = Object.fromEntries(projectIds.map((id, i) => [id, infos[i]]));
    return { workspace, fromEnv: !!this.cfg.githubToken, projects };
  }

  /** Checks the format, and with GitHub that the token works. */
  async checkGithubToken(token: string): Promise<void> {
    if (!GITHUB_TOKEN.test(token)) {
      throw new HttpError(400, "That doesn't look like a GitHub token. Fine-grained tokens start with github_pat_.");
    }
    if (!this.cfg.verifyGithubTokens) return;
    let res: Response;
    try {
      res = await fetch('https://api.github.com/user', {
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'crewline' },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return; // GitHub unreachable: save it anyway; Test access will tell.
    }
    if (res.status === 401) throw new HttpError(400, "GitHub didn't accept this token. It may have expired or been revoked.");
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
  }

  private decrypt(stored: string): string {
    const [version, iv, tag, data] = stored.split(':');
    if (version !== 'v1') throw new Error('unknown secret format');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }
}

function loadKey(file: string): Buffer {
  if (file === ':memory:') return randomBytes(32);
  const full = path.resolve(file);
  if (!existsSync(full)) {
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, randomBytes(32).toString('base64') + '\n', { mode: 0o600 });
  }
  try {
    chmodSync(full, 0o600);
  } catch {
    // not supported on every filesystem
  }
  const key = Buffer.from(readFileSync(full, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error(`The key file ${full} is not a 32-byte base64 key. Remove it to create a new one (saved tokens will need entering again).`);
  return key;
}
