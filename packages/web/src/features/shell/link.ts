export interface OneTimeLink { kind: 'link' | 'join' | 'setup'; secret: string }
export function readLink(hash: string): OneTimeLink | null {
  const m = /^#(link|join|setup)=([\w.~-]+)$/.exec(hash);
  return m && { kind: m[1] as OneTimeLink['kind'], secret: m[2]! };
}
/** Reads `/#link=…`, `/#join=…` or `/#setup=…`, and takes it out of the address bar. */
export function linkIn(): OneTimeLink | null {
  const link = readLink(location.hash);
  if (link) history.replaceState(null, '', location.pathname + location.search);
  return link;
}
