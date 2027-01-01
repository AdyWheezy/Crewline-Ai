import type { Ctx } from './context.ts';
import { clip } from './text.ts';
import type { Attachment, PromptPart } from './types.ts';

/** Pictures go along as pictures, text as text. Anything else is only named. */
export async function attachmentParts(ctx: Ctx, files: Attachment[]): Promise<PromptPart[]> {
  const parts = await Promise.all(files.map(async (f): Promise<PromptPart> => {
    const data = await ctx.s.files.read(f.id).catch(() => null);
    if (data && /^image\/(?:png|jpeg|gif|webp)$/.test(f.mime)) return { type: 'image', mime: f.mime, data: Buffer.from(data).toString('base64') };
    if (data && /^(?:text\/|application\/json)/.test(f.mime)) return { type: 'text', text: `Attached file ${f.name}:\n${clip(Buffer.from(data).toString('utf8'), 30_000)}` };
    return { type: 'text', text: `A file called ${f.name} (${f.mime}) is attached to the request, but it can't be shown here.` };
  }));
  return parts;
}
export const files = (parts: PromptPart[]): string => parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n');
export const pictures = (parts: PromptPart[]): Extract<PromptPart, { type: 'image' }>[] => parts.filter((p) => p.type === 'image');
