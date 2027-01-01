import type { Project } from '@crewline/protocol';
import { Refused, type PullRequests } from '../ports.ts';
import type { Address, GitHubAccess, GitHubLookup } from './access.ts';
import type { Log } from './mirror.ts';

interface Pull { number: number; html_url: string; state: string; body: string | null; merged_at: string | null; merge_commit_sha: string | null; head: { sha: string; ref: string }; base: { ref: string } }
interface Place { access: GitHubAccess; slug: string; host: string }
export interface PullsOptions { github: GitHubLookup; /** Where the project lives on its host, or null. */ remoteOf(project: Project): Promise<Address | null>; log: Log; fetch?: typeof fetch }

/** Pull requests on GitHub, or a company's own GitHub server, over the REST API. */
export function createPulls(o: PullsOptions): PullRequests {
  const send = o.fetch ?? fetch;

  async function place(project: Project): Promise<Place | null> {
    const address = await o.remoteOf(project), access = address?.slug ? o.github(address.host) : null;
    return address?.slug && access ? { access, slug: address.slug, host: address.host } : null;
  }
  async function need(project: Project): Promise<Place> {
    const found = await place(project);
    if (!found) throw new Refused(409, `${project.name} can't use pull requests yet. It needs a GitHub address, and a GitHub token under Keys.`);
    return found;
  }

  async function call<T>(at: Place, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; data: T }> {
    let res: Response;
    try {
      res = await send(`${at.access.api}/repos/${at.slug}${path}`, { method, signal: AbortSignal.timeout(20_000), ...(body ? { body: JSON.stringify(body) } : {}),
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${at.access.token}`, 'user-agent': 'crewline', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) } });
    } catch { throw new Refused(409, `Crewline couldn't reach ${at.host}. It will work again when the connection does.`); }
    const data = await res.json().catch(() => null) as T & { message?: string; errors?: { message?: string }[] };
    if (res.ok) return { status: res.status, data };
    if (res.status === 422 && method === 'POST') return { status: 422, data };
    const limited = res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0';
    o.log('warn', 'The host refused a request', { host: at.host, status: res.status, message: data?.message?.slice(0, 200) });
    throw new Refused(409, limited ? `${at.host} is asking Crewline to slow down. Try again in a few minutes.`
      : res.status === 401 ? `${at.host} didn't accept the token. Add a new one under Keys.`
      : res.status === 403 || res.status === 404 ? `The token can't see ${at.slug} on ${at.host}, or isn't allowed to use pull requests there.`
      : `${at.host} had a problem (${res.status}). Try again in a moment.`);
  }

  /** The marker is what makes this safe to repeat: a request opened just before a crash is found again, not opened twice. */
  async function find(at: Place, branch: string, into: string, marker: string): Promise<Pull | null> {
    const owner = at.slug.split('/')[0]!, ours = (list: Pull[]) => list.find((p) => (p.state === 'open' || p.merged_at) && p.body?.includes(marker)) ?? null;
    const here = (await call<Pull[]>(at, 'GET', `/pulls?state=all&per_page=100&head=${encodeURIComponent(`${owner}:${branch}`)}`)).data;
    return ours(here) ?? here.find((p) => p.state === 'open' && p.head.ref === branch && p.base.ref === into) ?? ours((await call<Pull[]>(at, 'GET', '/pulls?state=all&sort=created&direction=desc&per_page=100')).data);
  }

  return {
    async available(project) { return (await place(project).catch(() => null)) !== null; },

    async open(project, branch, into, title, body, marker) {
      const at = await need(project), had = await find(at, branch, into, marker);
      if (had) return { url: had.html_url, number: had.number };
      const made = await call<Pull & { message?: string; errors?: { message?: string }[] }>(at, 'POST', '/pulls', { title: title.slice(0, 250), head: branch, base: into, body: body.includes(marker) ? body : `${body}\n\n${marker}`, maintainer_can_modify: true });
      if (made.status !== 422) return { url: made.data.html_url, number: made.data.number };
      const now = await find(at, branch, into, marker);
      if (now) return { url: now.html_url, number: now.number };
      const why = made.data.errors?.map((e) => e.message).filter(Boolean).join(' ') || made.data.message || 'it gave no reason';
      throw new Refused(409, `${at.host} wouldn't open the pull request: ${why.slice(0, 300)}`);
    },

    async state(project, url) {
      const at = await need(project), number = numberOf(url, at);
      const p = (await call<Pull>(at, 'GET', `/pulls/${number}`)).data;
      return p.merged_at ? { state: 'merged', sha: p.merge_commit_sha } : { state: p.state === 'open' ? 'open' : 'closed', sha: p.head.sha };
    },
  };
}

/** Only an address in this project's own repository. Anything else would send the token's reach somewhere unexpected. */
function numberOf(url: string, at: Place): number {
  try {
    const u = new URL(url), m = /^\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/.exec(u.pathname);
    if (m && u.host.toLowerCase() === at.host && m[1]!.toLowerCase() === at.slug.toLowerCase()) return Number(m[2]);
  } catch { /* said below */ }
  throw new Refused(422, 'That isn\'t a pull request in this project.');
}
