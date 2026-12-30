import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HttpError } from './store.ts';
import type { Runtime } from './runtime.ts';
import type { Agent, Check, Project, Run } from './store.ts';

/**
 * Named checks: the platform's one way for agents to test work. A check is a fixed command (a test suite, a build,
 * browser tests) that the owner approved for a project. Agents run one by name on a branch; they can't change
 * the command, so no shell is needed and nothing is left to judge per command. Each run happens in a throwaway clone,
 * as the agent's own system user, with a time limit, and the clone is deleted afterwards. Agents that need a check
 * that doesn't exist propose one, and the owner decides, the same way for every project.
 */

export const CHECK_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const CHECK_MINUTES = { default: 10, max: 20 };
/** How much of a check's output is kept: the end of it, where test runners put their summary. */
const KEEP_CHARS = 12_000;

export type CheckInput = { name: string; command: string; description: string; timeoutMinutes: number };
export type CheckResult = { name: string; branch: string; exitCode: number | null; timedOut: boolean; seconds: number; output: string; sha: string };

/** How long a pass counts for the same commit. After that it runs again: what a check installs or calls may have changed. */
const REUSE_MS = 12 * 60 * 60_000;
/** Checks are heavy (whole test suites, browsers). More at once than this only makes each of them time out. */
const AT_ONCE = Math.max(1, Math.floor(os.availableParallelism() / 2));

/** Runs in a row that hit the time limit before agents are told to stop trying a check as it is. */
export const STUCK_AFTER = 3;

/** Lets a set number of things run at once; the rest wait their turn, in order. */
export class Slots {
  private free: number;
  private waiting: (() => void)[] = [];
  constructor(n: number) { this.free = n; }
  /** Resolves with a function that gives the slot back. Rejects if aborted while waiting. */
  async take(signal?: AbortSignal | null): Promise<() => void> {
    if (signal?.aborted) throw new Error('Stopped.');
    if (this.free > 0) this.free--;
    else {
      await new Promise<void>((resolve, reject) => {
        const go = () => { signal?.removeEventListener('abort', stop); resolve(); };
        const stop = () => { this.waiting = this.waiting.filter((w) => w !== go); reject(new Error('Stopped.')); };
        this.waiting.push(go);
        signal?.addEventListener('abort', stop, { once: true });
      });
    }
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const next = this.waiting.shift();
      if (next) next(); else this.free++;
    };
  }
}

const verdictOf = (r: CheckResult, check: Check) => r.timedOut ? `stopped after ${check.timeoutMinutes} minutes` : r.exitCode === 0 ? 'passed' : `failed (exit code ${r.exitCode})`;

/** Validates and tidies what a person or agent gave for a check. */
export function checkInput(raw: { name?: unknown; command?: unknown; description?: unknown; timeoutMinutes?: unknown }): CheckInput {
  const name = String(raw.name ?? '').trim().toLowerCase();
  if (!CHECK_NAME.test(name)) throw new HttpError(400, 'Name the check with lowercase letters, numbers and dashes, like unit-tests or browser.');
  const command = String(raw.command ?? '').trim();
  if (!command || command.length > 2000) throw new HttpError(400, 'Give the command to run from the repository root (up to 2,000 characters).');
  const minutes = Number(raw.timeoutMinutes ?? CHECK_MINUTES.default);
  return {
    name, command,
    description: String(raw.description ?? '').trim().slice(0, 500),
    timeoutMinutes: Math.min(CHECK_MINUTES.max, Math.max(1, Number.isFinite(minutes) ? Math.round(minutes) : CHECK_MINUTES.default)),
  };
}

export class Checks {
  private runtime: Runtime;
  private slots = new Slots(AT_ONCE);
  /** Checks that passed, by project, command and commit. */
  private passed = new Map<string, { at: number; seconds: number; by: string }>();

  /** Checks running now, by the same key, so an agent that asks for one gets its result instead of a second run. */
  private running = new Map<string, { by: string; result: Promise<CheckResult> }>();

  constructor(runtime: Runtime) {
    this.runtime = runtime;
  }

  private get store() { return this.runtime.store; }

  /** The project's checks, as agents see them in their prompt. */
  async describe(project: Project): Promise<string> {
    const checks = await this.store.checks(project.id, true);
    const active = checks.filter((c) => c.status === 'active');
    const waiting = checks.filter((c) => c.status === 'proposed');
    const lines = await Promise.all(active.map(async (c) => `- \`${c.name}\`: ${c.description || c.command} (up to ${c.timeoutMinutes} min)${await this.store.checkStuck(c, STUCK_AFTER) ? '. Too slow for its limit: it was stopped every time lately, so don\'t run it as it is. Propose smaller checks that split it.' : ''}`));
    return [
      `# Checks for ${project.name}`,
      active.length ? lines.join('\n') : 'There are no checks for this project yet.',
      waiting.length ? `Waiting for the owner to approve: ${waiting.map((c) => `\`${c.name}\``).join(', ')}.` : '',
      'Run one with run_check (on the default branch or a card\'s branch) and report its exact result. If what you need to test has no check, propose one with propose_check.',
    ].filter(Boolean).join('\n');
  }

  /** Runs a check by name on a branch, in a throwaway clone, and posts the result in the run's thread. */
  async run(agent: Agent, run: Run, projectKey: string | undefined, name: string, ref: string | undefined, again = false): Promise<string> {
    if (agent.isRemote) throw new Error('Remote agents run tests on their own machine.');
    const project = await this.runtime.projectFor(run, projectKey);
    if (!project.repoUrl) throw new Error(`${project.name} has no repository linked, so there is nothing to check.`);
    const checks = await this.store.checks(project.id);
    const check = checks.find((c) => c.name === name.trim().toLowerCase());
    if (!check) {
      throw new Error(checks.length
        ? `There is no check called "${name}" in ${project.name}. Its checks: ${checks.map((c) => c.name).join(', ')}. Propose a new one with propose_check.`
        : `${project.name} has no checks yet. Propose one with propose_check; the owner approves it.`);
    }
    // The author and the reviewer usually check the same commit. The first pass counts for both.
    const branch = (ref || project.defaultBranch).trim();
    const sha = await this.runtime.git.commitOf(await this.runtime.repo(project), branch);
    const key = `${project.id}\n${check.command}\n${sha}`;
    for (const [k, p] of this.passed) if (Date.now() - p.at > REUSE_MS) this.passed.delete(k);
    const before = sha && !again ? this.passed.get(key) : undefined;
    if (before) {
      const ago = Math.max(1, Math.round((Date.now() - before.at) / 60_000));
      const when = ago < 60 ? `${ago} min` : `${Math.round(ago / 60)} h`;
      await this.store.audit(agent.id, 'check.reused', project.id, `${check.name} on ${branch}: passed ${when} ago`);
      await this.store.postMessage(run.scope, run.scope.startsWith('card:') ? null : run.parent, 'system',
        `${agent.name} used the result of \`${check.name}\` on \`${branch}\`: **passed** ${when} ago, on the same commit.`).catch(() => {});
      return `Check ${check.name} on ${branch}: passed. ${before.by} ran it ${when} ago on this exact commit (${sha.slice(0, 7)}), in ${before.seconds}s, so it was not run again. Treat it as this run's result. Set again to true only if you have a reason to doubt it.`;
    }
    if (!again && await this.store.checkStuck(check, STUCK_AFTER)) {
      throw new Error(`${check.name} was not run: it hit its ${check.timeoutMinutes}-minute limit the last ${STUCK_AFTER} times, so another run would only cost that long again. Propose smaller checks with propose_check that split it up, and say in the thread that it needs one. If the branch itself makes it faster, set again to true.`);
    }
    // Authors and reviewers often ask at the same moment. The second waits for the first and shares its result, pass or fail.
    let waitedFor: Promise<CheckResult> | null = null;
    for (let now = this.running.get(key); sha && !again && now && now.result !== waitedFor; now = this.running.get(key)) {
      waitedFor = now.result;
      const asked = Date.now();
      const shared = await this.waitFor(now.result, this.runtime.signalFor(run.id));
      this.runtime.extend(run.id, Date.now() - asked);
      // One that was stopped, or ran on a newer commit, says nothing about this one.
      if (!shared || shared.sha !== sha || (shared.exitCode === null && !shared.timedOut)) continue;
      const said = verdictOf(shared, check);
      await this.store.audit(agent.id, 'check.reused', project.id, `${check.name} on ${branch}: ${said}, run by ${now.by}`);
      await this.store.postMessage(run.scope, run.scope.startsWith('card:') ? null : run.parent, 'system',
        `${agent.name} waited for ${now.by}'s run of \`${check.name}\` on \`${branch}\` and used its result: **${said}**.`).catch(() => {});
      return `Check ${check.name} on ${branch}: ${said} in ${shared.seconds}s. ${now.by} was already running it on this exact commit (${sha.slice(0, 7)}), so you share that result. Treat it as this run's result.\n\nOutput (last part):\n${shared.output.slice(-6000) || '(no output)'}`;
    }
    const work = this.execute(agent, run, project, check, ref);
    if (sha) this.running.set(key, { by: agent.name, result: work });
    let result: CheckResult;
    try { result = await work; } finally { if (this.running.get(key)?.result === work) this.running.delete(key); }
    if (result.exitCode === 0 && result.sha) this.passed.set(`${project.id}\n${check.command}\n${result.sha}`, { at: Date.now(), seconds: result.seconds, by: agent.name });
    const verdict = verdictOf(result, check);
    const tail = (n: number) => result.output.split('\n').slice(-n).join('\n').trim();
    await this.store.audit(agent.id, 'check.run', project.id, `${check.name} on ${result.branch}: ${verdict}`);
    // People see the result in the thread, whatever the agent says about it.
    const scope = run.scope;
    await this.store.postMessage(scope, scope.startsWith('card:') ? null : run.parent, 'system',
      `${agent.name} ran the check \`${check.name}\` on \`${result.branch}\`: **${verdict}** in ${result.seconds}s.${tail(30) ? `\n\n\`\`\`\n${tail(30).slice(-3000)}\n\`\`\`` : ''}`).catch(() => {});
    return `Check ${check.name} on ${result.branch}: ${verdict} in ${result.seconds}s. The result is posted in the thread.\n\nOutput (last part):\n${result.output.slice(-6000) || '(no output)'}`;
  }

  /** Another run's result, or null if that run broke off. Rejects if this run is stopped while waiting. */
  private waitFor(result: Promise<CheckResult>, signal?: AbortSignal | null): Promise<CheckResult | null> {
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Error('Stopped.'));
      if (signal?.aborted) return stop();
      signal?.addEventListener('abort', stop, { once: true });
      result.catch(() => null).then((r) => { signal?.removeEventListener('abort', stop); resolve(r); });
    });
  }

  private async execute(agent: Agent, run: Run, project: Project, check: Check, ref: string | undefined): Promise<CheckResult> {
    const git = this.runtime.git;
    // The branch's code may come from a remote agent or anyone who can push, so it never runs as the calling agent:
    // it gets a user of its own, which owns nothing else.
    const home = git.sandbox.enabled ? await mkdtemp(path.join(os.tmpdir(), 'crewline-check-')) : '';
    let lease: ReturnType<typeof git.sandbox.checkUser> = null;
    let dir = '';
    let release = () => {};
    try {
      const asked = Date.now();
      release = await this.slots.take(this.runtime.signalFor(run.id));
      this.runtime.extend(run.id, Date.now() - asked);
      lease = home ? git.sandbox.checkUser(home) : null;
      const identity = lease?.identity ?? null;
      const checkout = await git.disposableCheckout(await this.runtime.repo(project), ref || project.defaultBranch, agent, `check-${run.id}-${Date.now()}`, identity);
      dir = checkout.dir;
      const branch = checkout.branch;
      const started = Date.now();
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        HOME: identity ? identity.home : os.homedir(),
        TMPDIR: identity?.tmp ?? os.tmpdir(),
        LANG: 'C.UTF-8',
        CI: '1',
        // Browsers run without a display.
        MOZ_HEADLESS: '1',
        SystemRoot: process.env.SystemRoot,
      };
      const [cmd, args, shell] = identity
        ? ['nice', ['-n', '10', ...git.sandbox.as(identity), 'bash', '-c', check.command], false]
        : [check.command, [] as string[], true];
      // A check says nothing until it ends, and has a time limit of its own.
      this.runtime.heard(run.id, check.timeoutMinutes * 60_000);
      const out = await runCommand(cmd, args, { cwd: dir, env, shell, timeoutMs: check.timeoutMinutes * 60_000, signal: this.runtime.signalFor(run.id) });
      return { name: check.name, branch, exitCode: out.exitCode, timedOut: out.timedOut, seconds: Math.round((Date.now() - started) / 1000), output: out.output, sha: checkout.sha };
    } finally {
      // Stop anything the check left running before deleting what it could change.
      lease?.release();
      if (dir) await git.removeCheckout(dir).catch(() => {});
      if (home) await rm(home, { recursive: true, force: true }).catch(() => {});
      release();
    }
  }

  /** An agent asks for a new check (or a change to one). The owner approves it. */
  async propose(agent: Agent, run: Run, projectKey: string | undefined, raw: Record<string, unknown>, why: string): Promise<string> {
    if (agent.isRemote) throw new Error('Remote agents can ask the Project Manager to propose a check.');
    const project = await this.runtime.projectFor(run, projectKey);
    if (!project.repoUrl) throw new Error(`${project.name} has no repository linked, so it can't have checks.`);
    const input = checkInput(raw);
    const pending = (await this.store.checks(project.id, true)).find((c) => c.status === 'proposed' && c.name === input.name);
    if (pending) return `A check called ${input.name} is already waiting for approval.`;
    const active = (await this.store.checks(project.id)).find((c) => c.name === input.name);
    if (active && active.command === input.command && active.timeoutMinutes === input.timeoutMinutes) return `${input.name} already exists with that command.`;
    const check = await this.store.addCheck(project.id, input, 'proposed', agent.id, why.trim().slice(0, 1000));
    const body = `${agent.name} proposes a check for ${project.name}: ${check.name}`;
    await this.store.postMessage('p:' + project.id, null, 'system',
      `${body}${active ? ' (a change to the existing one)' : ''}. ${why.trim()}\n\n\`\`\`\n${check.command}\n\`\`\`\nUp to ${check.timeoutMinutes} minutes. The owner can approve or decline it in the project's settings, under Checks.`);
    for (const id of await this.store.approverIds()) await this.store.notify(id, 'approval', 'p:' + project.id, null, null, agent.id, body);
    await this.store.audit(agent.id, 'check.proposed', project.id, check.name);
    return `Proposed ${check.name}. The owner will approve or decline it; you'll see it in your checks once approved.`;
  }

  /** A person decides on a proposed check. */
  async decide(userId: string, id: number, approve: boolean): Promise<Check> {
    const before = await this.store.getCheck(id);
    if (!before) throw new HttpError(404, "That check doesn't exist.");
    const project = await this.store.getProject(before.projectId);
    const check = await this.store.decideCheck(id, approve, userId);
    await this.store.clearApprovals(`proposes a check for ${project?.name ?? ''}: ${check.name}`);
    await this.store.audit(userId, approve ? 'check.approved' : 'check.declined', check.projectId, check.name);
    await this.store.postMessage('p:' + check.projectId, null, 'system',
      `@{${userId}} ${approve ? 'approved' : 'declined'} the check \`${check.name}\`.${approve ? ' Agents can run it with run_check.' : ''}`).catch(() => {});
    return check;
  }
}

/** Runs a command and keeps the end of its output. Stopped (with its whole process group) at the time limit or on abort. */
export function runCommand(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; shell: boolean; timeoutMs: number; signal?: AbortSignal | null }): Promise<{ exitCode: number | null; timedOut: boolean; output: string }> {
  return new Promise((resolve) => {
    const posix = process.platform !== 'win32';
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, shell: opts.shell, detached: posix, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const keep = (d: Buffer) => { output = (output + d.toString('utf8')).slice(-KEEP_CHARS * 4); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const kill = () => {
      try {
        if (posix && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* already gone */ }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs);
    const onAbort = () => kill();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (exitCode: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode, timedOut, output: output.slice(-KEEP_CHARS) });
    };
    child.on('error', (err) => { output += `\n${err.message}`; finish(null); });
    child.on('close', (code) => finish(timedOut ? null : code));
  });
}
