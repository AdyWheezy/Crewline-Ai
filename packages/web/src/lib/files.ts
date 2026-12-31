export interface Attached { key: number; name: string; mime: string; size: number; data: string; preview: string | null }
export const MAX_FILES = 8, MAX_BYTES = 10 * 1024 * 1024;
let key = 0;

function read(file: File): Promise<Attached> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error ?? new Error('unreadable'));
    r.onload = () => {
      const url = String(r.result), mime = file.type || 'application/octet-stream';
      // Pasted pictures all arrive with the same name.
      resolve({ key: ++key, name: file.name || `picture-${key}.png`, mime, size: file.size, data: url.slice(url.indexOf(',') + 1), preview: /^image\/(png|jpeg|gif|webp|avif)$/.test(mime) ? url : null });
    };
    r.readAsDataURL(file);
  });
}
/** Reads what was pasted, dropped or chosen. `problem` is a sentence for the person when something was left out. */
export async function attach(files: readonly File[], have: number): Promise<{ added: Attached[]; problem: string | null }> {
  const small = files.filter((f) => f.size > 0 && f.size <= MAX_BYTES), fit = small.slice(0, Math.max(0, MAX_FILES - have));
  const added = await Promise.all(fit.map(read)).catch((): Attached[] => []);
  const problem = small.length < files.length ? 'Each file can be up to 10 MB.' : fit.length < small.length ? `You can add up to ${MAX_FILES} files.` : added.length < fit.length ? "That file couldn't be read." : null;
  return { added, problem };
}
