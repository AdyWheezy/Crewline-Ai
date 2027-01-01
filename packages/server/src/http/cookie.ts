export function readCookie(header: string | null | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) { const at = part.indexOf('='); if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim(); }
  return undefined;
}
export const sessionCookie = (name: string, value: string | null, secure: boolean): string =>
  `${name}=${value ?? ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? 30 * 86_400 : 0}${secure ? '; Secure' : ''}`;
