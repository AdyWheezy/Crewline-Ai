import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Db } from './db.ts';
import type { Runtime } from './runtime.ts';
import type { Secrets } from './secrets.ts';
import type { Agent, Run, Store } from './store.ts';
import { HttpError } from './store.ts';
import { approvalReason } from './guard.ts';

/**
 * Dev-Ops: machines the workspace can reach over SSH, and commands an agent asks to run on them.
 *
 * - Each machine gets its own key pair, made here. The private key is stored encrypted and is
 *   only ever written to a temporary file readable by the server, for the moment a command runs.
 *   Agents never see it: they ask, and the server connects.
 * - Routine commands run straight away. Installing something new, opening a new connection, and pushing or
 *   merging code wait for the owner (see guard.ts); so does everything when Settings turn routine
 *   running off. Nothing else can approve: not the Project Manager, not the agent.
 * - Every command is recorded with who asked, why, whether it ran on its own or who approved it, and its output.
 * - The machine's host key is pinned after the owner confirms its fingerprint, so a command can't
 *   be sent to an impostor.
 * - sync_repo copies a project's code from the server's own mirror to a machine over that same SSH
 *   connection, so machines never need GitHub access and the GitHub token never leaves the server.
 */

export type Machine = {
  id: number; name: string; host: string; port: number; username: string; publicKey: string;
  trusted: boolean; pendingFingerprints: string[]; created: number;
};
export type SshRequest = {
  id: number; agentId: string; machineId: number | null; machineName: string; command: string; reason: string;
  scope: string; parent: number | null; cardId: string | null; status: string; decidedBy: string | null; note: string;
  exitCode: number | null; output: string | null; created: number; decided: number | null; finished: number | null;
  /** Ran without approval as a routine command. */
  auto: boolean;
  /** Why it needed approval, when it did. */
  guard: string;
};

type Row = Record<string, any>;
const ms = (v: unknown): number | null => (v ? new Date(v as string).getTime() : null);
const keyName = (id: number) => `ssh_key:${id}`;
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HOST = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const OUTPUT_LIMIT = 20_000;
/** How long one command may run, in minutes: 5 unless the agent asks for more, up to 20. */
export const COMMAND_MINUTES = { default: 5, max: 20 };
/** A folder on a machine: absolute, or relative to the login user's home. Plain characters only, so it is safe to quote. */
const DIR = /^\/?[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;
export type SyncSpec = { project: string; ref: string; path: string; checkout: boolean };

export class Ops {
  private db: Db;
  private store: Store;
  private secrets: Secrets;
  private runtime: Runtime;

  constructor(db: Db, store: Store, secrets: Secrets, runtime: Runtime) {
    this.db = db;
    this.store = store;
    this.secrets = secrets;
    this.runtime = runtime;
  }

  // ---------- machines ----------

  private async toMachine(r: Row): Promise<Machine> {
    return {
      id: r.id, name: r.name, host: r.host, port: r.port, username: r.username, publicKey: r.public_key,
      trusted: !!r.host_key, pendingFingerprints: r.pending_host_key ? await this.fingerprints(r.pending_host_key).catch(() => []) : [],
      created: ms(r.created_at) ?? 0,
    };
  }

  async machines(): Promise<Machine[]> {
    const rows = await this.db.query<Row>('select * from machines order by name');
    return Promise.all(rows.map((r) => this.toMachine(r)));
  }

  private async machineRow(id: number): Promise<Row> {
    const rows = await this.db.query<Row>('select * from machines where id = $1', [id]);
    if (!rows[0]) throw new HttpError(404, "That machine doesn't exist.");
    return rows[0];
  }

  async addMachine(userId: string, input: { name: string; host: string; port: number; username: string }): Promise<Machine> {
    const name = input.name.trim().toLowerCase().replace(/\s+/g, '-');
    if (!NAME.test(name)) throw new HttpError(400, 'Name the machine with lowercase letters, numbers and dashes, like web-1.');
    if (!HOST.test(input.host)) throw new HttpError(400, 'Enter a host name or IP address, like 192.0.2.10 or server.example.com.');
    if (!USER.test(input.username)) throw new HttpError(400, 'Enter the user to sign in as, like deploy.');
    if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new HttpError(400, 'The port must be a number from 1 to 65535.');
    if ((await this.db.query<Row>('select 1 from machines where name = $1', [name])).length) throw new HttpError(409, `There's already a machine called ${name}.`);
    const key = await this.generateKey(`crewline-${name}`);
    const rows = await this.db.query<Row>(
      'insert into machines (name, host, port, username, public_key, created_by) values ($1, $2, $3, $4, $5, $6) returning *',
      [name, input.host, input.port, input.username, key.publicKey, userId],
    );
    await this.secrets.set(keyName(rows[0].id), key.privateKey);
    await this.store.audit(userId, 'machine.added', name, `${input.username}@${input.host}:${input.port}`);
    await this.announce();
    return this.toMachine(rows[0]);
  }

  async removeMachine(userId: string, id: number): Promise<void> {
    const row = await this.machineRow(id);
    await this.secrets.set(keyName(id), null);
    await this.db.query<Row>('delete from machines where id = $1', [id]);
    await this.store.audit(userId, 'machine.removed', row.name);
    await this.announce();
  }

  /** Reads the machine's host keys so the owner can check the fingerprint before trusting it. */
  async scan(userId: string, id: number): Promise<Machine> {
    const row = await this.machineRow(id);
    const keys = await this.scanHostKeys(row.host, row.port);
    if (!keys.trim()) throw new HttpError(502, `Couldn't reach ${row.host} on port ${row.port}. Check the address, and that SSH is running and reachable from the Crewline server.`);
    await this.db.query<Row>('update machines set pending_host_key = $2 where id = $1', [id, keys]);
    await this.store.audit(userId, 'machine.scanned', row.name);
    await this.announce();
    return this.toMachine(await this.machineRow(id));
  }

  /** Pins the host keys last scanned. From then on, commands only go to a machine that proves it has them. */
  async trust(userId: string, id: number): Promise<Machine> {
    const row = await this.machineRow(id);
    if (!row.pending_host_key) throw new HttpError(400, 'Check the machine first, then confirm its fingerprint.');
    await this.db.query<Row>('update machines set host_key = pending_host_key, pending_host_key = null where id = $1', [id]);
    await this.store.audit(userId, 'machine.trusted', row.name);
    await this.announce();
    return this.toMachine(await this.machineRow(id));
  }

  /** Signs in and runs a harmless command, to check the key was installed. */
  async test(userId: string, id: number): Promise<{ ok: boolean; message: string }> {
    const row = await this.machineRow(id);
    if (!row.host_key) throw new HttpError(400, "Confirm the machine's fingerprint first.");
    const res = await this.run(row, 'echo crewline-connected', 30_000);
    await this.store.audit(userId, 'machine.tested', row.name, res.exitCode === 0 ? 'connected' : 'failed');
    if (res.exitCode === 0 && res.output.includes('crewline-connected')) return { ok: true, message: `Connected to ${row.name} as ${row.username}.` };
    return { ok: false, message: `Couldn't sign in to ${row.name}. Make sure the public key is in ${row.username}'s ~/.ssh/authorized_keys on that machine. (${res.output.trim().split('\n').pop() ?? 'no output'})` };
  }

  // ---------- requests ----------

  private toRequest(r: Row, withOutput: boolean): SshRequest {
    return {
      id: r.id, agentId: r.agent_id, machineId: r.machine_id ?? null, machineName: r.machine_name, command: r.command, reason: r.reason,
      scope: r.scope, parent: r.parent_id ?? null, cardId: r.card_id ?? null, status: r.status, decidedBy: r.decided_by ?? null, note: r.note,
      exitCode: r.exit_code ?? null, output: withOutput ? r.output ?? null : null,
      created: ms(r.created_at) ?? 0, decided: ms(r.decided_at), finished: ms(r.finished_at),
      auto: !!r.auto, guard: r.guard ?? '',
    };
  }

  async requests(limit = 200): Promise<SshRequest[]> {
    const rows = await this.db.query<Row>('select * from ssh_requests order by id desc limit $1', [limit]);
    return rows.map((r) => this.toRequest(r, true));
  }

  /** What the Dev-Ops agent sees: names and addresses, never keys. */
  async describeMachines(): Promise<string> {
    const list = await this.machines();
    if (!list.length) return 'No machines are set up yet. The owner adds them on the Machines page.';
    return list.map((m) => `- ${m.name}: ${m.username}@${m.host}${m.port === 22 ? '' : ':' + m.port}${m.trusted ? '' : ' (not verified yet: the owner must confirm its fingerprint before commands can run)'}`).join('\n');
  }

  /** The agent asks to run one command. Routine ones run now; the rest wait for the owner. */
  async request(agent: Agent, run: Run, machineName: string, command: string, reason: string, timeoutMinutes?: number): Promise<string> {
    if (!agent.isOps) throw new Error('Only the Dev-Ops agent can ask to run commands on machines.');
    const machine = await this.findMachine(machineName);
    const cmd = command.trim();
    if (!cmd || cmd.length > 4000 || /[\0\r]/.test(cmd)) throw new Error('Give one command of up to 4,000 characters.');
    const why = (await this.store.settings()).opsAutoRun ? approvalReason(cmd) : 'runs while Settings require approval for every command';
    const minutes = Math.min(COMMAND_MINUTES.max, Math.max(1, Math.round(timeoutMinutes ?? COMMAND_MINUTES.default)));
    return this.submit(agent, run, machine, cmd, reason, why, null, minutes);
  }

  /**
   * The agent asks for a project's code on a machine. The server pushes the branch from its own mirror
   * over SSH, into refs/remotes/crewline/<branch> in that folder, and checks it out if asked.
   * It's routine (it only writes the code the team already merged or submitted), unless Settings require approval for everything.
   */
  async syncRepo(agent: Agent, run: Run, input: { machine: string; path: string; branch?: string; projectKey?: string; checkout?: boolean; reason: string }): Promise<string> {
    if (!agent.isOps) throw new Error('Only the Dev-Ops agent can copy code to machines.');
    const machine = await this.findMachine(input.machine);
    const project = await this.runtime.projectFor(run, input.projectKey);
    if (!project.repoUrl) throw new Error(`${project.key} has no repository linked. The owner sets it in the project's settings.`);
    const ref = (input.branch || project.defaultBranch).trim();
    if (!this.runtime.git.validBranch(ref)) throw new Error(`"${ref}" isn't a valid branch name.`);
    const dir = input.path.trim().replace(/^~\//, '').replace(/\/+$/, '');
    if (dir.length > 200 || !DIR.test(dir) || dir.split('/').some((s) => s === '..' || s === '.')) {
      throw new Error('Give a folder like ClientCanopy or /srv/app: letters, numbers, dots, dashes and underscores, no "..".');
    }
    const checkout = input.checkout !== false;
    const spec: SyncSpec = { project: project.id, ref, path: dir, checkout };
    const cmd = `[Crewline sync] ${project.key} ${ref} → ${dir}${checkout ? ' (checked out)' : ''}`;
    const why = (await this.store.settings()).opsAutoRun ? null : 'runs while Settings require approval for every command';
    return this.submit(agent, run, machine, cmd, input.reason, why, spec, COMMAND_MINUTES.default);
  }

  private async findMachine(name: string): Promise<Row> {
    const rows = await this.db.query<Row>('select * from machines where name = $1', [name.trim().toLowerCase()]);
    const machine = rows[0];
    if (!machine) throw new Error(`There is no machine called "${name}". Use list_machines.`);
    if (!machine.host_key) throw new Error(`${machine.name} isn't verified yet. Ask the owner to confirm its fingerprint on the Machines page.`);
    return machine;
  }

  private async submit(agent: Agent, run: Run, machine: Row, cmd: string, reason: string, why: string | null, sync: SyncSpec | null, minutes: number): Promise<string> {
    if (!why) return this.runNow(agent, run, machine, cmd, reason, sync, minutes);
    const pending = await this.db.query<{ n: number }>(`select count(*)::int as n from ssh_requests where status = 'pending'`);
    if (pending[0].n >= 20) throw new Error('There are already 20 requests waiting for approval. Wait for the owner to decide those first.');
    const inserted = await this.db.query<Row>(
      `insert into ssh_requests (agent_id, machine_id, machine_name, command, reason, scope, parent_id, card_id, origin, guard, sync, timeout_minutes)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning *`,
      [agent.id, machine.id, machine.name, cmd, reason.trim().slice(0, 1000), run.scope, run.parent, run.cardId, run.origin, why, sync ? JSON.stringify(sync) : null, minutes],
    );
    const req = this.toRequest(inserted[0], true);
    await this.store.postMessage(run.scope, run.parent, 'system',
      `${agent.name} asks to run a command on **${machine.name}** (request ${req.id}):\n\`${cmd.replace(/`/g, "'")}\`\n${req.reason ? `Why: ${req.reason}\n` : ''}It needs approval because it ${why}. The owner can approve or deny it on the board or the Machines page.`);
    for (const id of await this.store.approverIds()) {
      await this.store.notify(id, 'approval', run.scope, run.parent, run.cardId, agent.id, `${agent.name} ${approvalTail(machine.name, cmd)}`);
    }
    await this.store.audit(agent.id, 'ssh.requested', machine.name, cmd.slice(0, 300));
    await this.announce();
    return `Request ${req.id} needs approval because it ${why}. It is waiting for the owner. Stop here: you will be woken with the result, or the reason it was denied. Do not ask again for the same command, and do not try to reach the same result another way.`;
  }

  /** A routine command: runs at once, is logged like any other, and the agent gets the output back directly. */
  private async runNow(agent: Agent, run: Run, machine: Row, cmd: string, reason: string, sync: SyncSpec | null, minutes: number): Promise<string> {
    const inserted = await this.db.query<Row>(
      `insert into ssh_requests (agent_id, machine_id, machine_name, command, reason, scope, parent_id, card_id, origin, status, decided_at, auto, note, sync, timeout_minutes)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', now(), true, 'Ran without approval: a routine command.', $10, $11) returning *`,
      [agent.id, machine.id, machine.name, cmd, reason.trim().slice(0, 1000), run.scope, run.parent, run.cardId, run.origin, sync ? JSON.stringify(sync) : null, minutes],
    );
    const req = inserted[0];
    await this.store.audit(agent.id, 'ssh.auto', machine.name, cmd.slice(0, 300));
    await this.announce();
    let exitCode = -1;
    let output = '';
    try {
      ({ exitCode, output } = await this.perform(machine, cmd, sync, minutes));
    } catch (err) {
      output = err instanceof Error ? err.message : String(err);
    }
    const clipped = output.length > OUTPUT_LIMIT ? output.slice(0, OUTPUT_LIMIT) + `\n… output cut at ${OUTPUT_LIMIT} characters.` : output;
    await this.db.query(`update ssh_requests set status = $2, exit_code = $3, output = $4, finished_at = now() where id = $1`, [req.id, exitCode === 0 ? 'done' : 'failed', exitCode, clipped]);
    await this.store.postMessage(run.scope, run.parent, 'system',
      `${agent.name} ran a command on **${machine.name}** (request ${req.id}, no approval needed), exit code ${exitCode}:\n\`${cmd.replace(/`/g, "'").slice(0, 300)}\``);
    await this.announce();
    return `Ran on ${machine.name} (request ${req.id}, logged).\nExit code: ${exitCode}\nOutput:\n${clipped || '(no output)'}`;
  }

  /** The owner decides. On approval the server runs the command and wakes the agent with the result. */
  async decide(userId: string, id: number, approve: boolean, note: string): Promise<SshRequest> {
    const rows = await this.db.query<Row>(
      `update ssh_requests set status = $2, decided_by = $3, decided_at = now(), note = $4 where id = $1 and status = 'pending' returning *`,
      [id, approve ? 'running' : 'denied', userId, note.trim().slice(0, 500)],
    );
    if (!rows[0]) throw new HttpError(409, 'That request was already decided.');
    const req = rows[0];
    // Once it's decided, the reminders about it are no longer needed.
    await this.store.clearApprovals(approvalTail(req.machine_name, req.command));
    const who = await this.store.userName(userId);
    await this.store.audit(userId, approve ? 'ssh.approved' : 'ssh.denied', req.machine_name, String(req.command).slice(0, 300));
    await this.announce();
    if (!approve) {
      await this.store.postMessage(req.scope, req.parent_id, 'system', `@{${userId}} denied request ${id}.${note.trim() ? ` ${note.trim()}` : ''}`);
      await this.wake(req, userId, `Your request ${id} to run \`${req.command}\` on ${req.machine_name} was denied by ${who}.${note.trim() ? ` They said: ${note.trim()}` : ''} Do not try to get the same result another way; tell the people in the thread and ask how they want to proceed.`);
      return this.toRequest(req, true);
    }
    await this.store.postMessage(req.scope, req.parent_id, 'system', `@{${userId}} approved request ${id}. Running it on **${req.machine_name}**.`);
    this.execute(req, userId, who).catch((err) => console.error('ssh request error:', err));
    return this.toRequest(req, true);
  }

  /** Commands still waiting on a card that is being deleted are turned down; nobody is left to report back to. */
  async dropForCard(cardId: string, userId: string): Promise<void> {
    const rows = await this.db.query<Row>(
      `update ssh_requests set status = 'denied', decided_by = $2, decided_at = now(), note = 'The card was deleted.' where card_id = $1 and status = 'pending' returning id, machine_name, command`,
      [cardId, userId],
    );
    for (const r of rows) await this.store.clearApprovals(approvalTail(r.machine_name, r.command));
    if (rows.length) await this.announce();
  }

  private async execute(req: Row, userId: string, who: string): Promise<void> {
    let exitCode = -1;
    let output = '';
    try {
      const machine = req.machine_id ? (await this.db.query<Row>('select * from machines where id = $1', [req.machine_id]))[0] : null;
      if (!machine) throw new Error('The machine was removed before the command could run.');
      ({ exitCode, output } = await this.perform(machine, req.command, req.sync ? JSON.parse(req.sync) : null, req.timeout_minutes ?? COMMAND_MINUTES.default));
    } catch (err) {
      output = err instanceof Error ? err.message : String(err);
    }
    const clipped = output.length > OUTPUT_LIMIT ? output.slice(0, OUTPUT_LIMIT) + `\n… output cut at ${OUTPUT_LIMIT} characters.` : output;
    await this.db.query<Row>(`update ssh_requests set status = $2, exit_code = $3, output = $4, finished_at = now() where id = $1`, [req.id, exitCode === 0 ? 'done' : 'failed', exitCode, clipped]);
    await this.store.postMessage(req.scope, req.parent_id, 'system', `Request ${req.id} finished on **${req.machine_name}** with exit code ${exitCode}.`);
    await this.announce();
    await this.wake(req, userId, `Your request ${req.id} to run \`${req.command}\` on ${req.machine_name} was approved by ${who} and has run.\nExit code: ${exitCode}\nOutput:\n${clipped || '(no output)'}`);
  }

  private async wake(req: Row, userId: string, task: string): Promise<void> {
    await this.runtime.enqueue({
      agentId: req.agent_id, cardId: req.card_id ?? null, target: { scope: req.scope, parent: req.parent_id ?? null },
      kind: 'ops', task, requestedBy: userId, origin: userId,
    });
  }

  /** Machines and requests are for the owner, so updates go just to them. */
  private async announce(): Promise<void> {
    const event = { type: 'ops', machines: await this.machines(), requests: await this.requests() };
    for (const id of await this.store.approverIds()) this.store.hub.sendToUser(id, event);
  }

  private perform(machine: Row, cmd: string, sync: SyncSpec | null, minutes: number): Promise<{ exitCode: number; output: string }> {
    return sync ? this.pushRepo(machine, sync) : this.run(machine, cmd, minutes * 60_000);
  }

  /** Copies a project's branch from the server's mirror into a folder on the machine, then checks it out if asked. */
  async pushRepo(machine: Row, spec: SyncSpec): Promise<{ exitCode: number; output: string }> {
    const project = await this.store.getProject(spec.project);
    if (!project?.repoUrl) throw new Error('That project no longer has a repository linked.');
    // Fresh from GitHub, with the token, on the server only.
    await this.runtime.git.sync(await this.runtime.repo(project));
    const q = `'${spec.path}'`;
    const prep = await this.run(machine, `mkdir -p ${q} && cd ${q} && { test -e .git || git init -q; }`, 60_000);
    if (prep.exitCode !== 0) return { exitCode: prep.exitCode, output: `Couldn't prepare ${spec.path} on ${machine.name} (is git installed there?):\n${prep.output}` };
    const target = `refs/remotes/crewline/${spec.ref}`;
    const sha = await this.withKey(machine, (sshCommand) => this.runtime.git.pushTo(project.id, spec.ref, this.machineUrl(machine, spec.path), target, sshCommand));
    const lines = [`Copied ${project.key} ${spec.ref} at ${sha.slice(0, 12)} to ${spec.path} on ${machine.name}, as ${target}.`];
    if (!spec.checkout) {
      lines.push(`To use it there: git -C ${q} checkout --detach ${target}`);
      return { exitCode: 0, output: lines.join('\n') };
    }
    const co = await this.run(machine, `git -C ${q} checkout --quiet --detach ${target} && git -C ${q} log -1 --oneline`, 60_000);
    lines.push(co.exitCode === 0
      ? `Checked out: ${co.output.trim()}`
      : `The copy worked, but checking it out failed (exit code ${co.exitCode}), probably because of local changes in that folder:\n${co.output}`);
    return { exitCode: co.exitCode, output: lines.join('\n') };
  }

  /** Where git pushes to: ssh://user@host:port/abs/path, or /~/path for a folder in the user's home. */
  machineUrl(machine: Row, dir: string): string {
    return `ssh://${machine.username}@${machine.host}:${machine.port}${dir.startsWith('/') ? dir : `/~/${dir}`}`;
  }

  // ---------- ssh (replaceable in tests) ----------

  async generateKey(comment: string): Promise<{ privateKey: string; publicKey: string }> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'crewline-key-'));
    try {
      const file = path.join(dir, 'key');
      await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', file], 20_000);
      return { privateKey: await readFile(file, 'utf8'), publicKey: (await readFile(file + '.pub', 'utf8')).trim() };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async scanHostKeys(host: string, port: number): Promise<string> {
    const res = await exec('ssh-keyscan', ['-T', '8', '-p', String(port), '-t', 'ed25519,ecdsa,rsa', host], 20_000);
    return res.stdout.split('\n').filter((l) => l && !l.startsWith('#')).join('\n');
  }

  async fingerprints(knownHosts: string): Promise<string[]> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'crewline-fp-'));
    try {
      const file = path.join(dir, 'known_hosts');
      await writeFile(file, knownHosts + '\n');
      const res = await exec('ssh-keygen', ['-l', '-f', file], 10_000);
      return res.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        const [bits, fp, , type] = l.split(/\s+/);
        return `${(type ?? '').replace(/[()]/g, '')} ${fp} (${bits} bits)`.trim();
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Runs one command on a machine with its key and pinned host key. */
  async run(machine: Row, command: string, timeoutMs: number): Promise<{ exitCode: number; output: string }> {
    return this.withKey(machine, async (_ssh, keyFile, knownHosts) => {
      const res = await exec('ssh', [
        '-i', keyFile, '-p', String(machine.port), ...sshOptions(knownHosts),
        `${machine.username}@${machine.host}`, '--', command,
      ], timeoutMs);
      return { exitCode: res.code, output: [res.stdout, res.stderr].filter(Boolean).join(res.stdout && res.stderr ? '\n' : '') };
    });
  }

  /** Writes the machine's key and pinned host key to a private temporary folder for the length of fn, then deletes them. */
  private async withKey<T>(machine: Row, fn: (sshCommand: string, keyFile: string, knownHosts: string) => Promise<T>): Promise<T> {
    const privateKey = await this.secrets.get(keyName(machine.id));
    if (!privateKey) throw new Error(`The key for ${machine.name} is missing. Remove the machine and add it again.`);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'crewline-ssh-'));
    try {
      await chmod(dir, 0o700);
      const keyFile = path.join(dir, 'key');
      const knownHosts = path.join(dir, 'known_hosts');
      await writeFile(keyFile, privateKey, { mode: 0o600 });
      await writeFile(knownHosts, String(machine.host_key) + '\n', { mode: 0o600 });
      // For git: the temporary paths are plain (mkdtemp under the OS temp folder), quoted all the same.
      const sshCommand = ['ssh', '-i', `'${keyFile}'`, ...sshOptions(`'${knownHosts}'`)].join(' ');
      return await fn(sshCommand, keyFile, knownHosts);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** The end of an approval notification's text, which also finds it again once the request is decided. */
function approvalTail(machine: string, cmd: string): string {
  return `asks to run a command on ${machine}: ${String(cmd).slice(0, 200)}`;
}

function sshOptions(knownHosts: string): string[] {
  return [
    '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', `UserKnownHostsFile=${knownHosts}`, '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', 'ConnectTimeout=15', '-o', 'LogLevel=ERROR', '-o', 'ForwardAgent=no',
  ];
}

function exec(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: os.homedir(), LANG: 'C.UTF-8' } }, (err, stdout, stderr) => {
      if (err && typeof (err as NodeJS.ErrnoException).code === 'string') return reject(new Error(`${cmd} is not available on the server: ${err.message}`));
      const code = err ? ((err as { code?: number }).code ?? ((err as { killed?: boolean }).killed ? 124 : 1)) : 0;
      resolve({ code: typeof code === 'number' ? code : 1, stdout: String(stdout), stderr: (err as { killed?: boolean } | null)?.killed ? `${stderr}\nStopped after the ${Math.round(timeoutMs / 60_000)}-minute time limit. For a long job, ask again with a larger timeout_minutes (up to ${COMMAND_MINUTES.max}).` : String(stderr) });
    });
  });
}
