const NEWLINE = 0x0a;
/** Agents send whole files and pictures on one line, so this is generous. It only stops a runaway line filling memory. */
export const MAX_LINE = 64 * 1024 * 1024;

export interface JsonLineHandlers {
  value(message: Record<string, unknown>): void;
  /** A line that is not a JSON object. The stream goes on: one bad line never ends a run. */
  bad(why: 'malformed' | 'too-long', start: string): void;
  end?(): void;
}

/** Reads one JSON object per line. Splits on bytes, so a character cut in two between chunks comes out whole. */
export function readJsonLines(stream: NodeJS.ReadableStream, on: JsonLineHandlers, maxLine = MAX_LINE): void {
  let parts: Buffer[] = [], size = 0, skipping = false, ended = false;

  const flush = (): void => {
    const line = Buffer.concat(parts, size);
    parts = []; size = 0;
    if (skipping) { skipping = false; return; }
    const text = line.toString('utf8').trim();
    if (!text) return;
    let value: unknown;
    try { value = JSON.parse(text); } catch { return on.bad('malformed', text.slice(0, 200)); }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return on.bad('malformed', text.slice(0, 200));
    on.value(value as Record<string, unknown>);
  };
  const add = (piece: Buffer): void => {
    if (skipping || !piece.length) return;
    parts.push(piece); size += piece.length;
    if (size <= maxLine) return;
    on.bad('too-long', Buffer.concat(parts, size).toString('utf8', 0, 200));
    parts = []; size = 0; skipping = true;
  };
  const end = (): void => { if (ended) return; ended = true; if (size) flush(); on.end?.(); };

  stream.on('data', (data: Buffer | string) => {
    const chunk = typeof data === 'string' ? Buffer.from(data) : data;
    let from = 0;
    for (let at = chunk.indexOf(NEWLINE); at >= 0; at = chunk.indexOf(NEWLINE, from)) {
      add(chunk.subarray(from, at));
      flush();
      from = at + 1;
    }
    add(chunk.subarray(from));
  });
  stream.on('end', end);
  stream.on('close', end);
  stream.on('error', end);
}

/** Writes one JSON object as a line. A closed pipe is not an error here: the exit of the process tells the story. */
export function writeJsonLine(stream: NodeJS.WritableStream, message: unknown): void {
  if (stream.writable) stream.write(`${JSON.stringify(message)}\n`);
}
