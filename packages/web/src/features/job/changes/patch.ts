export type LineKind = 'same' | 'add' | 'del';
export interface PatchLine { kind: LineKind; text: string; /** Line numbers in the old and the new file. */ old: number | null; now: number | null }
export interface PatchPart { /** What git printed after the second @@, often the function it is in. */ about: string; /** Its first line in the new file. */ start: number; lines: PatchLine[] }

/** Reads the unified diff of one file. Never throws: a line it doesn't know is left out. */
export function parsePatch(patch: string): PatchPart[] {
  const parts: PatchPart[] = [];
  let old = 0, now = 0, left = 0, right = 0;
  for (const raw of patch.split('\n')) {
    const part = parts.at(-1);
    // Counting down is what tells a removed "-- text" from the header of a next file.
    if (left <= 0 && right <= 0) {
      const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(raw);
      if (at) { old = Number(at[1]); left = Number(at[2] ?? 1); now = Number(at[3]); right = Number(at[4] ?? 1); parts.push({ about: at[5] ?? '', start: now, lines: [] }); }
      continue;
    }
    const text = raw.slice(1).replace(/\r$/, '');
    if (raw[0] === '+') { part!.lines.push({ kind: 'add', text, old: null, now: now++ }); right--; }
    else if (raw[0] === '-') { part!.lines.push({ kind: 'del', text, old: old++, now: null }); left--; }
    else if (raw[0] === ' ' || raw === '') { part!.lines.push({ kind: 'same', text, old: old++, now: now++ }); left--; right--; }
  }
  return parts;
}
/** The first lines of a change, enough to see what it is about. `more` is how many are left. */
export function shorten(parts: PatchPart[], max: number): { parts: PatchPart[]; more: number } {
  const out: PatchPart[] = [];
  let room = max, all = 0;
  for (const p of parts) {
    all += p.lines.length;
    if (room > 0) out.push({ ...p, lines: p.lines.slice(0, room) });
    room -= p.lines.length;
  }
  return { parts: out, more: Math.max(0, all - max) };
}
/** A short mark for one version of a file's change, so "viewed" ends when the change does. */
export function markOf(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}.${h.toString(36)}`;
}
