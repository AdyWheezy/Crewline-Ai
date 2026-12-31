import type { Snapshot } from '@crewline/protocol';

/**
 * The last thing this browser saw, so the next visit has something to show before the server has answered.
 * It is only ever shown: a fresh page always asks for a whole new snapshot. Cleared on sign-out.
 */
const DB = 'crewline', STORE = 'last', KEY = 'snapshot-1';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('No storage'));
  });
}
async function use<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  try {
    const db = await open();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => { resolve(req.result); db.close(); };
      tx.onerror = tx.onabort = () => { reject(tx.error ?? new Error('No storage')); db.close(); };
    });
  } catch { return null; }
}
export const readCache = (): Promise<Snapshot | null> => use('readonly', (s) => s.get(KEY) as IDBRequest<Snapshot>).then((v) => v ?? null);
export const writeCache = (snapshot: Snapshot): Promise<unknown> => use('readwrite', (s) => s.put(snapshot, KEY));
export const clearCache = (): Promise<unknown> => use('readwrite', (s) => s.delete(KEY));
