import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { newId } from '@crewline/protocol';
import { Refused, type Files } from './ports.ts';

const MB = 1024 * 1024;
export const MAX_FILE_BYTES = 10 * MB;
const ID = /^fil_[0-9A-HJKMNP-TV-Z]{18}$/;

const has = (b: Uint8Array, at: number, ...bytes: number[]): boolean => bytes.every((x, i) => b[at + i] === x);
const SIGNS: [string, (b: Uint8Array) => boolean][] = [
  ['image/png', (b) => has(b, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)],
  ['image/jpeg', (b) => has(b, 0, 0xff, 0xd8, 0xff)],
  ['image/gif', (b) => has(b, 0, 0x47, 0x49, 0x46, 0x38)],
  ['image/webp', (b) => has(b, 0, 0x52, 0x49, 0x46, 0x46) && has(b, 8, 0x57, 0x45, 0x42, 0x50)],
  ['application/pdf', (b) => has(b, 0, 0x25, 0x50, 0x44, 0x46, 0x2d)],
  ['application/zip', (b) => has(b, 0, 0x50, 0x4b, 0x03, 0x04)],
];
/** Kinds of text that no browser would ever run, so the sender's word for them is harmless. */
const TEXT = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);

/** What a file is, judged by what is in it. A page or an SVG comes out as plain text, because both can hold scripts. */
export function sniff(data: Uint8Array, claimed = ''): string {
  const known = SIGNS.find(([, is]) => is(data));
  if (known) return known[0];
  if (data.includes(0)) return 'application/octet-stream';
  try { new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return 'application/octet-stream'; }
  const said = claimed.split(';')[0]!.trim().toLowerCase();
  return TEXT.has(said) ? said : 'text/plain';
}

/** A name to show, never a path to use: what is stored is named after its id. */
export function cleanName(name: string): string {
  const last = name.toWellFormed().normalize('NFC').split(/[\\/]/).at(-1)!;
  // Control and direction marks can make "exe.txt" out of "txt.exe".
  const clean = last.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"|?*]/gu, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  if (clean.length <= 120) return clean || 'file';
  const ending = clean.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? '';
  return clean.slice(0, 120 - ending.length).toWellFormed() + ending;
}

/** Files people attach. Kept outside the database, each under an id Crewline made up. */
export class DiskFiles implements Files {
  readonly #dir: string;
  constructor(dataDir: string) { this.#dir = join(dataDir, 'files'); }

  async save(name: string, mime: string, data: Uint8Array): Promise<{ id: string; name: string; mime: string; size: number }> {
    if (!data.length) throw new Refused(422, `${cleanName(name)} is empty.`);
    if (data.length > MAX_FILE_BYTES) throw new Refused(422, `${cleanName(name)} is too large. Files can be up to ${MAX_FILE_BYTES / MB} MB.`);
    const id = newId('file');
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    await writeFile(join(this.#dir, id), data, { flag: 'wx', mode: 0o600 });
    return { id, name: cleanName(name), mime: sniff(data, mime), size: data.length };
  }
  async read(id: string): Promise<Uint8Array | null> {
    if (!ID.test(id)) return null;
    try { return await readFile(join(this.#dir, id)); } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }
}
