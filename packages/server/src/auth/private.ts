import { chmodSync, closeSync, openSync } from 'node:fs';

/** Makes a file that only the server's own user can open, before anything is written to it. On Windows the person's own folder already keeps others out. */
export function keepPrivate(file: string): void {
  closeSync(openSync(file, 'a', 0o600));
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}
/** The files SQLite puts beside a database get its permissions, but not ones that were there before. */
export function keepDatabasePrivate(file: string): void {
  keepPrivate(file);
  if (process.platform !== 'win32') for (const more of ['-wal', '-shm', '-journal']) try { chmodSync(file + more, 0o600); } catch { /* not there */ }
}
