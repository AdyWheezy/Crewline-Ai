import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const WINDOWS = process.platform === 'win32';
/** Git takes forward slashes everywhere, and some of its settings take nothing else. */
export const slashes = (p: string): string => (WINDOWS ? p.replaceAll('\\', '/') : p);

export type Config = [key: string, value: string][];
export interface GitOptions {
  /** The repository to use. Without it, git looks for one from `at`. */
  gitDir?: string;
  at?: string;
  workTree?: string; index?: string;
  /** Where new objects are written, and extra places to read them from. */
  objects?: string; alternates?: string[];
  config?: Config;
  /** Never shown in an error. */
  secrets?: string[];
  input?: string;
  /** Exit codes that are an answer rather than a failure. */
  ok?: number[];
  /** Reads the person's own settings as well. Only for `git config`, which runs nothing. */
  personal?: boolean;
  attributes?: string;
  /** One character for each byte of the output, for comparing files exactly. */
  latin1?: boolean;
  timeoutMs?: number; maxBytes?: number;
}
export interface GitResult { code: number; out: string; err: string }

export class GitError extends Error {
  readonly stderr: string; readonly code: number;
  constructor(what: string, code: number, stderr: string) {
    super(`git ${what} failed: ${stderr.trim().slice(-600) || `exit code ${code}`}`);
    this.name = 'GitError'; this.code = code; this.stderr = stderr;
  }
}

/** Looked up once, as a full path: Windows would otherwise try the current folder first, and that could be an agent's. */
function findGit(): string {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, WINDOWS ? 'git.exe' : 'git');
    if (!runs(file)) continue;
    // Git for Windows puts a small starter on the PATH. Skipping it makes every command a third faster.
    const real = WINDOWS && basename(dir).toLowerCase() === 'cmd' ? ['mingw64', 'ucrt64', 'clangarm64', 'mingw32'].map((d) => join(dirname(dir), d, 'bin', 'git.exe')).find(runs) : undefined;
    return real ?? file;
  }
  throw new Error('Git isn\'t installed. Install it from https://git-scm.com, then start Crewline again.');
}

const runs = (file: string): boolean => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } };

const PASS = ['PATH', 'Path', 'SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'SSH_AUTH_SOCK',
  'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const LOCKED = /Unable to create '[^']*\.lock': File exists/;
const LOCK_RETRIES = 6, LOCK_WAIT = 80;
const LONGEST_LINE = 1024 * 1024;

/**
 * Runs git, and nothing else runs it. Settings go in through the environment, which beats every config file.
 * What a repository could use to run a program is turned off here: hooks (files and config), fsmonitor, lazy fetches,
 * credential helpers, odd transports. System and personal settings are not read at all.
 */
export class Git {
  readonly #exe = findGit();
  readonly #env: Record<string, string>;
  readonly #config: Config;
  /** Every git process starts in this empty folder, never in a repository. */
  readonly #home: string;

  constructor(dir: string) {
    this.#home = join(dir, 'empty');
    mkdirSync(this.#home, { recursive: true });
    const none = join(dir, 'empty.gitconfig');
    writeFileSync(none, '');
    const env: Record<string, string> = {
      LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: slashes(none),
      GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0', NoDefaultCurrentDirectoryInExePath: '1',
      GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oConnectTimeout=20',
      GIT_AUTHOR_NAME: 'Crewline', GIT_AUTHOR_EMAIL: 'crewline@localhost', GIT_COMMITTER_NAME: 'Crewline', GIT_COMMITTER_EMAIL: 'crewline@localhost',
    };
    for (const k of PASS) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    env.HOME ??= homedir();
    this.#env = env;
    this.#config = [
      ['safe.directory', '*'], ['core.hooksPath', slashes(join(dir, 'no-hooks'))], ['core.fsmonitor', 'false'],
      ['hook.reference-transaction.enabled', 'false'], ['hook.post-index-change.enabled', 'false'], ['hook.pre-push.enabled', 'false'],
      ['core.attributesFile', slashes(none)], ['core.excludesFile', slashes(none)], ['core.quotePath', 'false'], ['core.pager', 'cat'],
      ['core.protectNTFS', 'true'], ['core.protectHFS', 'true'], ['core.askPass', ''], ['credential.helper', ''],
      ['core.safecrlf', 'false'], ['core.eol', 'lf'], ['core.autocrlf', AUTOCRLF],
      ['gc.auto', '0'], ['maintenance.auto', 'false'], ['submodule.recurse', 'false'], ['fetch.recurseSubmodules', 'false'], ['push.recurseSubmodules', 'no'],
      ['commit.gpgSign', 'false'], ['push.gpgSign', 'false'], ['log.showSignature', 'false'], ['advice.detachedHead', 'false'], ['init.defaultBranch', 'main'],
      ['protocol.allow', 'never'], ['protocol.file.allow', 'always'], ['protocol.https.allow', 'always'], ['protocol.http.allow', 'always'], ['protocol.ssh.allow', 'always'],
      ['http.lowSpeedLimit', '1000'], ['http.lowSpeedTime', '60'],
      ...(WINDOWS ? [['core.longpaths', 'true'], ['http.sslBackend', 'schannel']] as Config : []),
    ];
  }

  start(args: string[], o: GitOptions = {}): ChildProcess {
    const env = { ...this.#env }, config = [...this.#config, ...(o.config ?? [])];
    if (o.personal) for (const k of ['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL']) { if (process.env[k] === undefined) delete env[k]; else env[k] = process.env[k]!; }
    const applied = o.personal ? ([['safe.directory', '*']] as Config) : config;
    env.GIT_CONFIG_COUNT = String(applied.length);
    applied.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
    if (o.gitDir) env.GIT_DIR = slashes(o.gitDir);
    if (o.workTree) env.GIT_WORK_TREE = slashes(o.workTree);
    if (o.index) env.GIT_INDEX_FILE = slashes(o.index);
    if (o.objects) env.GIT_OBJECT_DIRECTORY = slashes(o.objects);
    if (o.alternates?.length) env.GIT_ALTERNATE_OBJECT_DIRECTORIES = o.alternates.map((a) => `"${slashes(a).replace(/["\\]/g, '\\$&')}"`).join(delimiter);
    if (o.attributes) env.GIT_ATTR_SOURCE = o.attributes;
    const at = o.at ?? o.workTree;
    return spawn(this.#exe, [...(at ? ['-C', slashes(at)] : []), ...args], { cwd: this.#home, env, windowsHide: true, detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'] });
  }

  /** The exit code and what was printed. Fails only when git couldn't run, took too long, or printed far too much. */
  async raw(args: string[], o: GitOptions = {}): Promise<GitResult> {
    for (let attempt = 0; ; attempt++) {
      const r = await this.#once(args, o);
      // Nothing has been done yet when git can't get a lock, so it is safe to try again shortly.
      if (r.code === 0 || attempt >= LOCK_RETRIES || !LOCKED.test(r.err)) return r;
      await new Promise((done) => setTimeout(done, LOCK_WAIT * 2 ** attempt));
    }
  }

  async run(args: string[], o: GitOptions = {}): Promise<string> {
    const r = await this.raw(args, o);
    if (r.code !== 0 && !o.ok?.includes(r.code)) throw new GitError(args[0]!, r.code, r.err);
    return r.out;
  }

  /** For questions git answers with its exit code: 0 is yes, anything else is no. */
  async yes(args: string[], o: GitOptions = {}): Promise<boolean> { return (await this.raw(args, o)).code === 0; }

  #once(args: string[], o: GitOptions): Promise<GitResult> {
    const out: Buffer[] = [], max = o.maxBytes ?? 64 * 1024 * 1024;
    let size = 0;
    return this.#watch(args, o, (chunk) => { size += chunk.length; if (size > max) return false; out.push(chunk); return true; })
      .then((r) => {
        if (size > max) throw new GitError(args[0]!, -1, 'it printed more than Crewline can hold');
        return { ...r, out: Buffer.concat(out).toString(o.latin1 ? 'latin1' : 'utf8') };
      });
  }

  /** Reads the output line by line without holding it. Return false to stop early; then the result is false too. */
  async lines(args: string[], o: GitOptions, onLine: (line: string) => boolean | void): Promise<boolean> {
    const decoder = new StringDecoder('utf8');
    let rest = '', stopped = false;
    const feed = (text: string): boolean => {
      const parts = (rest + text).split('\n');
      rest = parts.pop()!;
      if (rest.length > LONGEST_LINE) rest = rest.slice(0, LONGEST_LINE);
      for (const line of parts) if (onLine(line) === false) { stopped = true; return false; }
      return true;
    };
    const r = await this.#watch(args, o, (chunk) => feed(decoder.write(chunk)));
    if (stopped) return false;
    if (r.code !== 0 && !o.ok?.includes(r.code)) throw new GitError(args[0]!, r.code, r.err);
    if (rest) onLine(rest);
    return true;
  }

  #watch(args: string[], o: GitOptions, onChunk: (chunk: Buffer) => boolean): Promise<{ code: number; err: string }> {
    return new Promise((resolve, reject) => {
      const child = this.start(args, o);
      let err = '', late = false;
      const timer = setTimeout(() => { late = true; kill(child); }, o.timeoutMs ?? 5 * 60_000);
      child.stdout!.on('data', (c: Buffer) => { if (!child.killed && !onChunk(c)) kill(child); });
      child.stderr!.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-20_000); });
      child.stdin!.on('error', () => { /* git stopped reading; its exit code says why */ });
      child.stdin!.end(o.input ?? '');
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code: late ? -1 : code ?? -1, err: late ? 'it took too long' : hide(err, o.secrets) }); });
    });
  }

  /** Feeds one git process's output to another. */
  async pipe(a: { args: string[]; o: GitOptions }, b: { args: string[]; o: GitOptions }): Promise<string> {
    const [from, to] = [this.start(a.args, a.o), this.start(b.args, b.o)];
    const end = (child: ChildProcess, what: string): Promise<string> => new Promise((resolve, reject) => {
      let out = '', err = '';
      const timer = setTimeout(() => kill(child), 10 * 60_000);
      if (child === to) child.stdout!.on('data', (c: Buffer) => { out += c.toString('utf8'); });
      child.stderr!.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-20_000); });
      child.on('error', reject);
      child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(out); else reject(new GitError(what, code ?? -1, err)); });
    });
    from.stdin!.on('error', () => {}); to.stdin!.on('error', () => {});
    from.stdout!.pipe(to.stdin!);
    from.stdin!.end(a.o.input ?? '');
    const [first, second] = await Promise.allSettled([end(from, a.args[0]!), end(to, b.args[0]!)]);
    if (first.status === 'rejected') throw first.reason;
    if (second.status === 'rejected') throw second.reason;
    return second.value;
  }
}

/** Windows editors and tools write CRLF. This keeps it out of files that didn't have it, and leaves the ones that did alone. */
export const AUTOCRLF = WINDOWS ? 'input' : 'false';

function hide(text: string, secrets: string[] = []): string {
  for (const s of secrets) if (s) text = text.replaceAll(s, '***');
  return text;
}

/** Git starts helpers of its own for network work, so the whole family has to go. */
function kill(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (WINDOWS) {
    const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => {});
  } else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  child.kill('SIGKILL');
}
