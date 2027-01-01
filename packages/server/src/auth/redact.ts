/** Shapes that are almost certainly a credential, whoever they belong to. Every repeat has a limit or a single way to match, so long output stays quick. */
const SHAPES = new RegExp([
  // What an agent shows Crewline to use its tools.
  String.raw`\bcrewrun_[\w-]{20,}`,
  String.raw`\bsk-(?=[\w-]{0,60}\d)[\w-]{20,}`,
  String.raw`\b[sr]k_(?:live|test)_\w{16,}`,
  String.raw`\bgh[pousr]_\w{20,}`,
  String.raw`\bgithub_pat_\w{20,}`,
  String.raw`\bglpat-[\w-]{20,}`,
  String.raw`\bxox[abeoprs]-[\w-]{10,}`,
  String.raw`\bnpm_[A-Za-z0-9]{36}\b`,
  String.raw`\bhf_[A-Za-z0-9]{30,}`,
  String.raw`\bAIza[\w-]{35}`,
  String.raw`\b(?:AKIA|ASIA)[A-Z0-9]{16}\b`,
  String.raw`\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}`,
  // The end may be missing when the text was cut, and then everything after the start goes.
  String.raw`-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----(?:[^-]|-(?!----))*(?:-----END[A-Z ]{0,40}-{0,5})?`,
].join('|'), 'g');
/** A quick look first: most output has none of these, and one short scan is far cheaper than the full patterns. */
const HINT = /crewrun_|sk[-_]|rk_|gh[pousr]_|github_pat_|glpat-|xox|npm_|hf_|AIza|AKIA|ASIA|eyJ|PRIVATE KEY/;
const IN_URL = /(:\/\/)[^\s/:@"']{0,200}:[^\s/@"']{1,400}@/g;
const IN_HEADER = /\b(authorization["']?\s{0,4}[:=]\s{0,4}["']?(?:bearer|basic|token)\s{1,4})[^\s"']{8,}/gi;

export const HIDDEN = '[hidden]';

/** Builds a redactor for these exact secrets, in the forms they usually turn up in, plus anything that looks like a credential. */
export function redactor(secrets: readonly string[]): (text: string) => string {
  const forms = new Set(secrets.flatMap((s) => [s, ...s.split(/\r?\n/)]).map((s) => s.trim())
    // Something this short would hide ordinary words.
    .filter((s) => s.length >= 8).flatMap((s) => [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1), Buffer.from(s).toString('base64').replace(/=+$/, '')]));
  const known = forms.size ? new RegExp([...forms].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|'), 'g') : null;
  return (text) => {
    let out = known ? text.replace(known, HIDDEN) : text;
    if (HINT.test(out)) out = out.replace(SHAPES, HIDDEN);
    if (out.includes('://')) out = out.replace(IN_URL, `$1${HIDDEN}@`);
    if (/authorization/i.test(out)) out = out.replace(IN_HEADER, `$1${HIDDEN}`);
    return out;
  };
}

/** The same for everything inside a value, so that nothing in it can be forgotten. */
export function redactAll<T>(redact: (text: string) => string, value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => redactAll(redact, v)) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [redact(k), redactAll(redact, v)])) as T;
}

const LONGEST = 16_000;
/**
 * For text that arrives in pieces, where a secret can be cut in two. Passes on whole lines only,
 * and keeps a private key back until it has ended.
 */
export function lineRedactor(redact: (text: string) => string): { push(chunk: string): string; end(): string } {
  let held = '';
  const take = (n: number): string => { const out = redact(held.slice(0, n)); held = held.slice(n); return out; };
  return {
    push(chunk) {
      held += chunk;
      let upTo = Math.max(held.lastIndexOf('\n'), held.lastIndexOf('\r')) + 1;
      const key = held.lastIndexOf('-----BEGIN ', upTo);
      if (key !== -1 && key < upTo && !/-----END [A-Z ]{0,30}PRIVATE KEY-----/.test(held.slice(key, upTo)) && /^-----BEGIN [A-Z ]{0,30}PRIVATE KEY/.test(held.slice(key, key + 60))) upTo = key;
      // One endless line has to go out some time. Better in a gap between words than in the middle of one.
      if (held.length - upTo > LONGEST) upTo = Math.max(upTo, held.lastIndexOf(' ') + 1 || held.length);
      return upTo ? take(upTo) : '';
    },
    end: () => take(held.length),
  };
}
