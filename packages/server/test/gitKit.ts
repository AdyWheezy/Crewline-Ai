import { execFile, execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Project } from '@crewline/protocol';
import type { GitHubLookup } from '../src/git/access.ts';
import { readHead } from '../src/git/carry.ts';
import { createGit, type LocalGit } from '../src/git/index.ts';

/** A temp folder with a space and an accent in its name, because real ones have them. */
export interface Kit { dir: string; git: LocalGit; data: string; logs: string[]; blank?: Promise<void>; close(): void }
export function kit(github: GitHubLookup = () => null): Kit {
  // Windows may give the folder for temporary files by its short name, and git answers with the long one.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'crewline git é '))), data = join(dir, 'data'), logs: string[] = [];
  writeFileSync(join(dir, 'person.gitconfig'), '[user]\n\tname = Someone\n\temail = someone@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n');
  // The server reads the person's own settings too, and they must be the same ones.
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(dir, 'person.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
  return { dir, data, logs, git: createGit({ dataDir: data, github, log: (level, message, extra) => logs.push(`${level} ${message} ${JSON.stringify(extra ?? {})}`) }),
    close: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

/** Where a branch is. Reads the file, because starting git is slow on Windows. */
export async function tipOf(k: Kit, at: string, branch: string): Promise<string> {
  for (const dir of [join(at, '.git'), at]) { const f = join(dir, 'refs', 'heads', branch); if (existsSync(f)) return readFileSync(f, 'utf8').trim(); }
  return sh(k, at, 'rev-parse', branch);
}
/** Plain git, as a person or an agent would run it in their own folder. Not started from there, or Windows would take a git.exe that lies in it. */
export async function sh(k: Kit, at: string, ...args: string[]): Promise<string> {
  return (await promisify(execFile)('git', ['-C', at, ...args], { cwd: k.dir, encoding: 'utf8', windowsHide: true, maxBuffer: 1e8 })).stdout.trimEnd();
}
export function put(at: string, files: Record<string, string | Buffer>): void {
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(at, name)), { recursive: true }); writeFileSync(join(at, name), text); }
}
export const read = (at: string, name: string): string => readFileSync(join(at, name), 'utf8');
export async function commit(k: Kit, at: string, files: Record<string, string | Buffer>, message = 'Change'): Promise<string> {
  put(at, files); await sh(k, at, 'add', '-A'); await sh(k, at, 'commit', '-q', '-m', message);
  return (await readHead(at))?.sha ?? sh(k, at, 'rev-parse', 'HEAD');
}
export async function repo(k: Kit, name: string, files: Record<string, string | Buffer> = { 'a.txt': 'one\ntwo\nthree\n' }): Promise<string> {
  const at = join(k.dir, name);
  mkdirSync(at, { recursive: true });
  // Copying an empty repository is much faster than making one.
  await (k.blank ??= (async () => { await sh(k, k.dir, 'init', '-q', '-b', 'main', 'blank'); })());
  cpSync(join(k.dir, 'blank', '.git'), join(at, '.git'), { recursive: true });
  await commit(k, at, files, 'First');
  return at;
}

let n = 0;
export function project(source: Project['source'], over: Partial<Project> = {}): Project {
  return { id: `prj_${++n}`, version: 1, createdAt: '', updatedAt: '', name: 'Shop', key: 'SHOP', source, defaultBranch: 'main', landing: 'merge',
    checkWith: { preset: 'important', protectedPaths: [], dependencies: true }, setup: null, checks: [], testPaths: [], exclusivePaths: [], notes: [], instructions: '',
    builderId: null, reviewerId: null, plannerId: null, isDemo: false, frozenReason: null, jobCount: 0, archivedAt: null, ...over };
}
export const local = (path: string, over?: Partial<Project>): Project => project({ kind: 'local', path }, over);

/** An agent's folder with one commit in it, ready to submit. */
export async function work(k: Kit, p: Project, id: string, files: Record<string, string | Buffer>): Promise<{ path: string; base: string; head: string }> {
  const base = await k.git.sync(p), tree = await k.git.createWorktree(p, { attemptId: id, branch: `crewline/${id}`, from: base });
  return { path: tree.path, base, head: Object.keys(files).length ? await commit(k, tree.path, files) : base };
}

export interface Host { url: string; host: string; root: string; seen: { method: string; url: string; auth: string | undefined }[]; pulls: Record<string, unknown>[]; /** Called with each address, to lose or spoil an answer. By repository, so tests don't meet. */
  hook: Record<string, { before?: (url: string) => 'drop' | void; after?: (url: string) => 'drop' | void }>; close(): Promise<void> }
export const TOKEN = 'token-for-tests-only-1234567890';
/** A small stand-in for a GitHub server: real git over http through git's own backend, and the few API calls we use. */
export async function host(k: Kit): Promise<Host> {
  const root = join(k.dir, 'host'), exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  mkdirSync(root, { recursive: true });
  const h: Host = { url: '', host: '', root, seen: [], pulls: [], hook: {}, close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }) };
  const server = createServer((req, res) => {
    const url = req.url!, auth = req.headers.authorization;
    h.seen.push({ method: req.method!, url, auth });
    const hook = h.hook[/\/acme\/([\w-]+)/.exec(url)?.[1] ?? ''];
    if (hook?.before?.(url) === 'drop') { req.socket.destroy(); return; }
    const body: Buffer[] = [];
    req.on('data', (c: Buffer) => body.push(c));
    req.on('end', () => {
      if (url.startsWith('/api/v3/')) { api(h, req.method!, url, auth, Buffer.concat(body).toString(), res); return; }
      if (auth !== `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`) { res.writeHead(401, { 'www-authenticate': 'Basic realm="host"' }).end(); return; }
      const [path, query = ''] = url.split('?') as [string, string?];
      const cgi = spawn(join(exec, process.platform === 'win32' ? 'git-http-backend.exe' : 'git-http-backend'), [], { windowsHide: true, env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: path, QUERY_STRING: query, REQUEST_METHOD: req.method!, REMOTE_USER: 'crew',
        CONTENT_TYPE: req.headers['content-type'] ?? '', HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''), GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''), REMOTE_ADDR: '127.0.0.1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*', GIT_CONFIG_KEY_1: 'uploadpack.allowFilter', GIT_CONFIG_VALUE_1: 'true' } });
      const out: Buffer[] = [];
      cgi.stdout.on('data', (c: Buffer) => out.push(c));
      cgi.stdin.on('error', () => {});
      cgi.stdin.end(Buffer.concat(body));
      cgi.on('close', () => {
        if (hook?.after?.(url) === 'drop') { req.socket.destroy(); return; }
        const all = Buffer.concat(out), at = all.indexOf('\r\n\r\n'), head = all.subarray(0, at).toString().split('\r\n').map((l) => l.split(/: (.*)/s) as [string, string]);
        res.writeHead(Number(head.find(([key]) => key === 'Status')?.[1].slice(0, 3) ?? 200), Object.fromEntries(head.filter(([key]) => key !== 'Status')));
        res.end(all.subarray(at + 4));
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  h.host = `127.0.0.1:${(server.address() as AddressInfo).port}`; h.url = `http://${h.host}`;
  return h;
}

function api(h: Host, method: string, url: string, auth: string | undefined, body: string, res: import('node:http').ServerResponse): void {
  const send = (status: number, data: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data)); };
  if (auth !== `Bearer ${TOKEN}`) return send(401, { message: 'Bad credentials' });
  const u = new URL(url, 'http://x'), one = /\/pulls\/(\d+)$/.exec(u.pathname);
  if (one) { const p = h.pulls.find((x) => x.number === Number(one[1])); return p ? send(200, p) : send(404, {}); }
  if (method === 'GET') { const head = u.searchParams.get('head')?.split(':')[1]; return send(200, h.pulls.filter((p) => !head || (p.head as { ref: string }).ref === head)); }
  const want = JSON.parse(body) as { title: string; head: string; base: string; body: string }, number = h.pulls.length + 1;
  h.pulls.push({ number, html_url: `${h.url}/acme/pulls/pull/${number}`, state: 'open', title: want.title, body: want.body, merged_at: null, merge_commit_sha: null, head: { ref: want.head, sha: 'f'.repeat(40) }, base: { ref: want.base } });
  if (h.hook[/\/acme\/([\w-]+)/.exec(url)?.[1] ?? '']?.after?.(url) === 'drop') { res.socket?.destroy(); return; }
  send(201, h.pulls.at(-1));
}

/** Adds a repository to the host and returns a project that uses it. */
export async function hosted(k: Kit, h: Host, name: string, files?: Record<string, string>): Promise<{ p: Project; bare: string; seed: string }> {
  const seed = await repo(k, `seed-${name}`, files), bare = join(h.root, 'acme', `${name}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  await sh(k, k.dir, 'clone', '-q', '--bare', seed, bare);
  await sh(k, bare, 'config', 'http.receivepack', 'true');
  return { p: project({ kind: 'remote', url: `${h.url}/acme/${name}.git` }), bare, seed };
}
export { existsSync, join };
