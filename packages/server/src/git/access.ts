import { Refused, type Vault } from '../ports.ts';
import type { Store } from '../store/store.ts';
import type { GitOptions } from './run.ts';

export interface GitHubAccess { token: string; /** For example https://api.github.com */ api: string }
export type GitHubLookup = (host: string) => GitHubAccess | null;

/** Where a remote repository is. `slug` is owner/name when the address has that shape. */
export interface Address { url: string; host: string; kind: 'https' | 'http' | 'ssh'; slug: string | null; name: string }

/** Turns what a person pasted into an address git can use, and refuses anything git could read as an option or a program. */
export function parseAddress(input: string): Address {
  const text = input.trim();
  const bad = (why: string): never => { throw new Refused(400, why); };
  // eslint-disable-next-line no-control-regex
  if (!text || text.startsWith('-') || /[\s\u0000-\u001f\u007f]/.test(text)) bad('That doesn\'t look like a repository address. Try something like https://github.com/owner/repo.');
  const scp = /^([\w.-]+@)?([A-Za-z0-9][\w.-]*):(?!\/)([\w./~-]+)$/.exec(text);
  if (scp && !text.includes('://')) return finish('ssh', scp[2]!, scp[3]!, `${scp[1] ?? 'git@'}${scp[2]}:${scp[3]}`);
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { return bad('That doesn\'t look like a repository address. Try something like https://github.com/owner/repo.'); }
  if (url.protocol === 'ssh:') {
    if (url.password || url.hostname.startsWith('-')) bad('Leave the password out of the address.');
    return finish('ssh', url.hostname, url.pathname.slice(1), url.href);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return bad('Crewline can use https and ssh addresses.');
  if (url.username || url.password) bad('Leave the password or token out of the address. Add it under Connections instead, where it is kept encrypted.');
  if (url.pathname.length < 2) bad('That address has no repository in it. Try something like https://github.com/owner/repo.');
  return finish(url.protocol === 'https:' ? 'https' : 'http', url.host, url.pathname.slice(1), `${url.origin}${url.pathname.replace(/\/+$/, '')}`);
}

function finish(kind: Address['kind'], host: string, path: string, url: string): Address {
  const clean = path.replace(/\/+$/, '').replace(/\.git$/, '');
  return { url, host: host.toLowerCase(), kind, slug: /^[\w.-]+\/[\w.-]+$/.test(clean) ? clean : null, name: clean.split('/').at(-1) || 'project' };
}

/** How to reach an address: where to send git, and the token as a header that only that host is given. */
export function reach(address: Address, github: GitHubLookup): { url: string; options: Pick<GitOptions, 'config' | 'secrets'>; signedIn: boolean } {
  const access = github(address.host);
  // A token never goes over plain http, unless that is how the person set their own server up.
  if (!access || !address.slug || (address.kind === 'http' && !access.api.startsWith('http:'))) return { url: address.url, options: {}, signedIn: false };
  const origin = address.kind === 'http' ? `http://${address.host}` : `https://${address.host}`;
  const basic = Buffer.from(`x-access-token:${access.token}`).toString('base64');
  return { url: address.kind === 'ssh' ? `${origin}/${address.slug}.git` : address.url, signedIn: true,
    options: { config: [[`http.${origin}/.extraheader`, `Authorization: Basic ${basic}`]], secrets: [access.token, basic] } };
}

/** The API address for a GitHub base URL: github.com, a company server, or a company's own space on ghe.com. */
export function githubHost(baseUrl: string | null): { host: string; api: string } {
  if (!baseUrl) return { host: 'github.com', api: 'https://api.github.com' };
  const url = new URL(baseUrl), host = url.host.toLowerCase().replace(/^api\./, '');
  if (host === 'github.com' || host.endsWith('.ghe.com')) return { host, api: `https://api.${host}` };
  return { host, api: `${url.origin}${url.pathname.replace(/\/+$/, '') || '/api/v3'}` };
}

/** Finds the token for a host among the stored connections. Read each time, so a new token works at once. */
export function githubFrom(store: Store, vault: Pick<Vault, 'get'>): GitHubLookup {
  return (host) => {
    for (const c of store.list('connection', `json_extract(doc, '$.kind') = 'github'`)) {
      const at = githubHost(c.baseUrl), token = at.host === host ? vault.get(c.id) : null;
      if (token) return { token, api: at.api };
    }
    return null;
  };
}
