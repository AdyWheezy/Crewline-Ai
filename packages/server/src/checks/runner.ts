import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CheckDef, Project } from '@crewline/protocol';
import { baseEnv } from '../launch/env.ts';
import type { Processes } from '../launch/index.ts';
import { lineRedactor } from '../auth/redact.ts';
import { Refused, type CheckRunner, type Config, type GitService } from '../ports.ts';
import { Digest } from './digest.ts';
import { LogFile, forgetLogs, forgetTemps, readLog } from './logFile.ts';
import { PackageCache, recipeFor } from './packages.ts';
import { shellCommand } from './shell.ts';
import { Slots } from './slots.ts';

type Outcome = Awaited<ReturnType<CheckRunner['run']>>;
type RunOptions = Parameters<CheckRunner['run']>[3];
interface Ran { code: number | null; signal: string | null; why: 'ended' | 'timeout' | 'stopped'; ms: number }
interface Place { temp: string; cwd: string; env: Record<string, string>; as: { uid: number } | null; say(text: string): void }

export interface CheckOptions {
  config: Pick<Config, 'dataDir'>; git: Pick<GitService, 'checkout'>; processes: Processes; redact(text: string): string;
  /** Whole test suites and browsers are heavy. More at once than this only makes each of them time out. */
  atOnce?: number;
}

const KEEP_LOGS_DAYS = 30;
const NOT_FOUND = /is not recognized as an internal or external command|^(?:\/bin\/)?(?:ba|da)?sh: .*not found\s*$/im;
const NO_SPACE = /\bENOSPC\b|no space left on device|not enough space on the disk/i;

export class LocalChecks implements CheckRunner {
  readonly #o: CheckOptions;
  readonly #slots: Slots;
  readonly #packages: PackageCache;
  readonly #logs: string;
  readonly #tidying = new Set<Promise<unknown>>();

  constructor(options: CheckOptions) {
    this.#o = options;
    this.#slots = new Slots(options.atOnce ?? Math.floor(availableParallelism() / 2));
    this.#packages = new PackageCache(options.config.dataDir);
    this.#logs = join(options.config.dataDir, 'logs', 'checks');
    const forgetting = Promise.all([forgetLogs(this.#logs, KEEP_LOGS_DAYS), forgetTemps(options.processes.users ? join(options.config.dataDir, 'checks') : tmpdir())]).finally(() => this.#tidying.delete(forgetting));
    this.#tidying.add(forgetting);
  }

  /** Never throws. 'fail' means the command ran and said no. 'error' means it couldn't tell, which is nobody's fault but the setup's. */
  async run(project: Project, check: Pick<CheckDef, 'command' | 'timeoutSec'>, sha: string, opts: RunOptions): Promise<Outcome> {
    const free = await this.#slots.take(opts.signal);
    if (!free) return error('This check was stopped before it started.');
    try { return await this.#inSlot(project, check, sha, opts); } catch (err) {
      return error(this.#o.redact(`Crewline couldn't run this check. ${err instanceof Error ? err.message : String(err)}`).slice(0, 2000));
    } finally { free(); }
  }

  async log(logId: string): Promise<{ text: string; truncated: boolean }> {
    const found = await readLog(this.#logs, logId);
    if (!found) throw new Refused(404, 'The output of this check is no longer here.');
    return found;
  }

  /** Waits for what goes on in the background, and prepares nothing more. */
  async close(): Promise<void> { await Promise.all([this.#packages.close(), ...this.#tidying]); }
  async settled(): Promise<void> { await Promise.all([this.#packages.settled(), ...this.#tidying]); }

  async #inSlot(project: Project, check: Pick<CheckDef, 'command' | 'timeoutSec'>, sha: string, opts: RunOptions): Promise<Outcome> {
    if (project.setup && !project.setup.approvedBy) return error("The setup command hasn't been approved yet. Approve it in the project's settings, or remove it.");
    const log = await LogFile.create(this.#logs, opts.logId);
    const lines = lineRedactor((t) => this.#o.redact(t));
    let digest = new Digest();
    const tell = (text: string): void => { if (text) { digest.add(text); log?.add(text); opts.onOutput?.(text); } };
    const say = (text: string): void => tell(lines.push(text));

    const users = this.#o.processes.users;
    let temp: string | null = null, checkout: Awaited<ReturnType<GitService['checkout']>> | null = null, lent: ReturnType<NonNullable<typeof users>['borrow']> | null = null;
    try {
      if (users) await mkdir(join(this.#o.config.dataDir, 'checks'), { recursive: true, mode: 0o711 });
      // Its own temporary folder: two runs of one test suite often pick the same names in a shared one.
      temp = await mkdtemp(join(users ? join(this.#o.config.dataDir, 'checks') : tmpdir(), 'crewline-check-'));
      checkout = await this.#o.git.checkout(project, sha, `check-${opts.logId}`);
      if (opts.signal.aborted) return error('This check was stopped.');
      lent = users?.borrow(temp) ?? null;
      const place: Place = { temp, cwd: checkout.path, env: checkEnv(lent ? temp : homedir(), temp), as: lent, say };

      if (project.setup) {
        const { command, timeoutSec } = project.setup;
        say(`$ ${command}\n`);
        const setup = await this.#prepare(command, timeoutSec, place, opts.signal, lent);
        tell(lines.end());
        if (setup) {
          const words = setup.why === 'stopped' ? 'This check was stopped during the setup.' : setup.why === 'timeout' ? `The setup took longer than ${duration(timeoutSec)}, so the check didn't run.` : `The setup didn't work, so the check didn't run.`;
          return { status: 'error', exitCode: setup.code, ms: setup.ms, tail: `${words}\n\n${digest.text(true)}`.trim() };
        }
        // What the setup said doesn't belong in the result of the check.
        digest = new Digest();
      }
      lent?.give(checkout.path);
      say(`$ ${check.command}\n`);
      tell(lines.end());
      digest = new Digest();
      const ran = await this.#shell(check.command, check.timeoutSec, place, opts.signal);
      tell(lines.end());
      return judge(ran, digest, check.timeoutSec);
    } finally {
      // First end whatever still runs, then remove what it could still change.
      lent?.release();
      await log?.close();
      // Deleting all those packages can take longer than the check did. Nobody has to wait for that.
      const tidying = Promise.all([checkout?.dispose().catch(() => {}), temp && rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})]).finally(() => this.#tidying.delete(tidying));
      this.#tidying.add(tidying);
    }
  }

  /** Null when the checkout is ready. */
  async #prepare(command: string, timeoutSec: number, place: Place, signal: AbortSignal, lent: { give(dir: string): void; take(dir: string): void } | null): Promise<Ran | null> {
    const recipe = await recipeFor(place.cwd, command, place.env);
    if (recipe) {
      let late: Ran | null = null;
      const how = await this.#packages.restore(recipe, place.cwd, async (dir) => {
        lent?.give(dir);
        const ran = await this.#shell(command, timeoutSec, { ...place, cwd: dir }, signal);
        if (ran.why === 'timeout') late = ran;
        lent?.take(dir);
        return ran.why === 'stopped' ? 'stopped' : ran.why === 'ended' && ran.code === 0 ? 'ok' : 'bad';
      }, signal);
      if (signal.aborted) return { code: null, signal: null, why: 'stopped', ms: 0 };
      if (how === 'reused') place.say('Nothing it depends on has changed, so Crewline used the packages from last time.\n');
      if (how) return null;
      if (late) return late;
      place.say("The packages couldn't be prepared ahead, so the setup runs in this checkout.\n");
    }
    lent?.give(place.cwd);
    const ran = await this.#shell(command, timeoutSec, place, signal);
    return ran.why === 'ended' && ran.code === 0 ? null : ran;
  }

  async #shell(command: string, timeoutSec: number, { temp, cwd, env, as, say }: Place, signal: AbortSignal): Promise<Ran> {
    const began = Date.now(), sh = shellCommand(command, env);
    let { file, args } = sh;
    if (as) ({ file, args } = this.#o.processes.users!.as(as.uid, file, args));
    const groupFile = sh.shell === 'bash' ? join(temp, `group-${began}`) : undefined;
    const child = this.#o.processes.start({ file, args, cwd, env: { ...env, ...sh.env, ...(groupFile && { CREWLINE_GROUP: groupFile.replaceAll('\\', '/') }) }, groupFile, verbatim: sh.verbatim, noInput: true, workspace: cwd, uid: as?.uid }, 'check');
    let why: Ran['why'] = 'ended';
    const end = (reason: 'timeout' | 'stopped') => () => { if (why === 'ended') { why = reason; void child.kill(); } };
    const timer = setTimeout(end('timeout'), timeoutSec * 1000), stop = end('stopped');
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    const read = [child.stdout, child.stderr].map((stream) => new Promise<void>((done) => {
      stream.setEncoding('utf8');
      stream.on('data', say).once('end', done).once('close', done);
    }));
    try {
      const { code, signal: by } = await child.exited;
      const ms = Date.now() - began;
      await child.gone;
      await Promise.race([Promise.all(read), new Promise((done) => { setTimeout(done, 1000).unref(); })]);
      return { code: why === 'ended' ? code : null, signal: by, why, ms };
    } finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
  }
}

function judge(ran: Ran, digest: Digest, timeoutSec: number): Outcome {
  const result = (status: Outcome['status'], words = ''): Outcome => ({ status, exitCode: ran.code, ms: ran.ms, tail: [words, digest.text(status !== 'pass')].filter(Boolean).join('\n\n') });
  if (ran.why === 'timeout') return result('timeout', `This took longer than ${duration(timeoutSec)}, so Crewline stopped it.`);
  if (ran.why === 'stopped') return result('error', 'This check was stopped.');
  if (ran.code === 0) return result('pass');
  const end = digest.end();
  if (NO_SPACE.test(end)) return result('error', 'There is no space left on the disk.');
  // 127 and 126 are how a shell says it, 9009 is how Windows does.
  if (ran.code === 127 || ran.code === 126 || ran.code === 9009 || NOT_FOUND.test(digest.end(8))) return result('error', "A program this check needs isn't there, so it couldn't run.");
  if (ran.signal || ran.code === 137) return result('error', 'The system ended this check, most often because memory ran out.');
  return result('fail');
}

/**
 * Nothing from the server's own environment except what programs need to start. When Crewline runs as you, checks use your
 * home folder, because that is where version managers and package stores live. A check could read it by its path anyway.
 */
function checkEnv(home: string, temp: string): Record<string, string> {
  return { ...baseEnv(home, process.env, temp), CI: '1', NO_COLOR: '1', TERM: 'dumb', MOZ_HEADLESS: '1', GIT_TERMINAL_PROMPT: '0',
    npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };
}
const error = (tail: string): Outcome => ({ status: 'error', exitCode: null, ms: 0, tail });
const duration = (sec: number): string => (sec < 120 ? `${sec} second${sec === 1 ? '' : 's'}` : `${Math.round(sec / 60)} minutes`);
