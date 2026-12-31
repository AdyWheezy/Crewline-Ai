export interface OneTimeLink { kind: 'link' | 'join'; secret: string }
/** Reads `/#link=…` or `/#join=…`, and takes it out of the address bar. */
export function linkIn(): OneTimeLink | null {
  const m = /^#(link|join)=([\w.~-]+)$/.exec(location.hash);
  if (!m) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return { kind: m[1] as OneTimeLink['kind'], secret: m[2]! };
}
