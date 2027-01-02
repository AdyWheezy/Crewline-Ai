/** Only links that open a page or a letter. Anything else in an agent's words is shown, not followed. */
export function safeUrl(href: string): string | null {
  try { const u = new URL(href); return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null; } catch { return null; }
}
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: '\u00a0' };
/** Markdown allows HTML's names for signs. React wants the signs themselves. */
export const plain = (text: string): string => text.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (all, name: string) => {
  if (NAMED[name]) return NAMED[name];
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : name[0] === '#' ? Number(name.slice(1)) : NaN;
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
