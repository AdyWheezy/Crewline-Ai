/** Too big to accept. */
export class TooLarge extends Error { constructor() { super("That's too large to send."); } }

/** Reads a body, and stops as soon as it goes over the limit, whatever its declared length was. */
export async function readBody(request: Request, max: number): Promise<Uint8Array> {
  if (Number(request.headers.get('content-length') ?? 0) > max) throw new TooLarge();
  if (!request.body) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.byteLength;
    if (size > max) throw new TooLarge();
    parts.push(part);
  }
  return Buffer.concat(parts);
}
