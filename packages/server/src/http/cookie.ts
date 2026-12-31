import { createHash } from 'node:crypto';
import type { Config } from '../ports.ts';

/** Browsers share cookies between ports of one computer, so each data folder has its own name: the demo doesn't sign you out of the real one. */
export const cookieName = (config: Pick<Config, 'dataDir'>): string => `crewline_${createHash('sha256').update(config.dataDir).digest('hex').slice(0, 8)}`;
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) { const at = part.indexOf('='); if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim(); }
  return undefined;
}
export const sessionCookie = (name: string, value: string | null, secure: boolean): string =>
  `${name}=${value ?? ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? 30 * 86_400 : 0}${secure ? '; Secure' : ''}`;
