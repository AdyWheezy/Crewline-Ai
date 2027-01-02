import type { Attachment } from '@crewline/protocol';
import { sniff } from '../files.ts';
import type { Services } from '../ports.ts';

/** A file somebody attached. Whatever is in it, it can't run anything in this app: pictures are shown, the rest is only ever saved. */
export async function attachment({ files, store }: Pick<Services, 'files' | 'store'>, id: string): Promise<Response | null> {
  if (!/^fil_[A-Za-z0-9]{1,60}$/.test(id)) return null;
  const bytes = await files.read(id);
  if (!bytes) return null;
  const type = sniff(bytes), picture = type.startsWith('image/');
  const headers: Record<string, string> = { 'content-type': picture ? type : 'application/octet-stream', 'content-security-policy': `default-src 'none'; sandbox`, 'cache-control': 'private, max-age=31536000, immutable' };
  if (!picture) {
    const known = ['message', 'job'].map((t) => store.one<{ doc: string }>(`select a.value as doc from ${t} t, json_each(t.doc, '$.attachments') a where json_extract(a.value, '$.id') = ?`, id)).find(Boolean);
    const name = known ? (JSON.parse(known.doc) as Attachment).name : id;
    headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
  }
  return new Response(new Uint8Array(bytes), { headers });
}
