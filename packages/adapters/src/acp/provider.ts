import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentProvider, AgentSession, Capabilities, EngineModel, Host, Launcher, McpServerSpec, Probe, SessionRef, SessionSpec } from '@crewline/protocol';
import { crashed, failed, notInstalled, versionProblem } from '../shared/failure.ts';
import { runBriefly } from '../shared/process.ts';
import { findProgram, parseVersion } from '../shared/program.ts';
import type { Program } from '../shared/program.ts';
import { str } from '../shared/text.ts';
import { EngineError } from '../shared/wire.ts';
import { AcpClient } from './client.ts';
import type { Heard, Hello, Json } from './client.ts';
import type { AcpEngine, Prepared } from './engine.ts';
import { AUTH_REQUIRED, codeOf, isGone, outcomeOf, wordsOf } from './failure.ts';
import { Options } from './options.ts';
import { AcpSession } from './session.ts';

/** Starting can mean loading a catalogue of models, or fetching the program first. */
const START_MS = 60_000, LOOK_MS = 20_000;
const DEAF: Heard = { update() {}, child() {}, bad() {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }) };

/** Drives any program that speaks the Agent Client Protocol over its input and output. */
export function createAcpProvider(engine: AcpEngine, { stopMs }: { stopMs?: number } = {}): AgentProvider {
  const { label } = engine, costs = new Map<string, number>();
  const home = homedir(), dirs = [join(home, '.local', 'bin'), join(home, '.opencode', 'bin'), ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : ['/usr/local/bin', '/opt/homebrew/bin'])];
  const find = (env: Record<string, string>): Program | null => engine.program ?? engine.programs.map((p) => findProgram(p, env, dirs)).find((p) => p !== null) ?? null;
  const capabilities = (said?: Hello, listed = true): Capabilities => ({
    resume: !said || said.resume ? 'yes' : said.load ? 'replays-history' : 'no', approvals: 'interactive', systemPrompt: said?.systemPrompt ? 'append' : 'prompt-only',
    mcp: { stdio: true, http: said ? said.http : true }, models: listed ? 'free-text' : 'fixed', steer: said ? said.steering : engine.steers ?? false,
    usage: engine.usage ?? 'context-only', cost: engine.cost ?? 'none',
    // Edits are refused, but a command can still change files, and these engines have no wall around those.
    readOnly: 'requested', ignoresRepoConfig: engine.ignoresRepoConfig ?? 'no',
  });

  return {
    id: engine.id, label, tier: engine.tier, setup: engine.setup,

    async probe(env: Record<string, string>, launch: Launcher): Promise<Probe> {
      const none = { capabilities: capabilities(), models: [] as EngineModel[] }, fix = engine.setup.install ? { fix: engine.setup.install } : {};
      const program = find(env);
      if (!program) return { ...none, installed: false, auth: 'unknown', problems: [{ code: 'not-installed', message: notInstalled(label), ...fix }] };
      // An empty folder, so that nothing lying around is read as if it were a project.
      const cwd = await mkdtemp(join(tmpdir(), 'crewline-look-'));
      const problems: Probe['problems'] = [];
      let client: AcpClient | null = null, prepared: Prepared = { env: {} }, hello: Hello | undefined, version: string | undefined, auth: Probe['auth'] = 'unknown', models: EngineModel[] = [];
      try {
        const [said, ready] = await Promise.all([runBriefly(launch, { file: program.file, args: [...program.args, '--version'], cwd, env }, 10_000), engine.prepare?.({ env, access: 'read-only', servers: [] })]);
        version = parseVersion(said?.stdout ?? '');
        prepared = ready ?? prepared;
        client = new AcpClient(launch({ file: program.file, args: [...program.args, ...engine.args], cwd, env: { ...env, ...prepared.env } }), DEAF);
        hello = await client.hello(LOOK_MS);
        version = hello.version && parseVersion(hello.version) ? parseVersion(hello.version) : version;
        const options = new Options();
        // A session shows the models, and whether anybody is signed in. Nothing is sent to a model.
        const session = await client.call('session/new', { cwd, mcpServers: [] }, LOOK_MS);
        options.read(session);
        models = options.models();
        if (hello.close) await client.call('session/close', { sessionId: session.sessionId }, 3000).catch(() => {});
      } catch (err) {
        if (hello && codeOf(err) === 'auth') auth = 'signed-out';
        else {
          const why = client?.wire.exit ? crashed(label, client.wire.exit, client.wire.stderr()).message : wordsOf(err);
          problems.push({ code: 'not-working', message: `${label} is installed, but it didn't answer the way Crewline needs. ${why}` });
        }
      } finally {
        await client?.wire.close(500);
        await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
      }
      const odd = version && engine.tested ? versionProblem(label, version, engine.tested, engine.setup.install) : undefined, versionOk = odd && !odd.length;
      problems.push(...odd ?? []);
      if (auth === 'signed-out') problems.push({ code: 'signed-out', message: `${label} is signed out. Sign in ${engine.setup.signIn ? 'with this command ' : ''}on the computer where Crewline runs, then check again.`, ...(engine.setup.signIn ? { fix: engine.setup.signIn } : {}) });
      const known = new Map(prepared.models?.map((m) => [m.id, m]));
      const all = [...models.map((m) => ({ ...m, ...known.get(m.id), label: m.label })), ...[...known.values()].filter((m) => !models.some((x) => x.id === m.id))];
      return { installed: true, ...(version ? { version } : {}), ...(versionOk === undefined ? {} : { versionOk }), auth: auth === 'unknown' ? prepared.auth ?? auth : auth, capabilities: capabilities(hello, all.length > 0), models: all, problems: [...problems, ...(prepared.problems ?? [])] };
    },

    async open(spec: SessionSpec, host: Host, signal: AbortSignal): Promise<AgentSession> {
      signal.throwIfAborted();
      const program = find(spec.env);
      if (!program) throw new EngineError('unknown', notInstalled(label, engine.setup.install));
      if (spec.resume && spec.resume.engine !== engine.id) throw new EngineError('protocol', `${label} can't carry on a conversation that another engine started.`);
      const servers = [...new Set(spec.mcpServers.map((s) => s.name))];
      const { env } = await engine.prepare?.({ env: spec.env, access: spec.access, servers, model: spec.model }) ?? { env: {} };
      signal.throwIfAborted();
      let session: AcpSession | null = null;
      const client = new AcpClient(spec.launch({ file: program.file, args: [...program.args, ...engine.args], cwd: spec.cwd, env: { ...spec.env, ...env }, signal }), {
        update: (id, u) => session?.update(id, u), child: (p) => session?.child(p), bad: (why) => session?.bad(why),
        permission: async (p, s) => session?.permission(p, s) ?? { outcome: { outcome: 'cancelled' } },
      });
      try {
        const hello = await client.hello(START_MS), options = new Options(), ref: SessionRef = { engine: engine.id, nativeId: spec.resume?.nativeId ?? '', cwd: spec.cwd };
        const mcp = give(spec.mcpServers, hello.http);
        if (mcp.missed.length) throw new EngineError('protocol', `${label} can't use the tools Crewline gives its agents, because it takes no tools over HTTP.`);
        const system = hello.systemPrompt && spec.instructions ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: spec.instructions }] } } : {};
        const preface = hello.systemPrompt || spec.resume || !spec.instructions ? null : spec.instructions;
        session = new AcpSession({ client, spec, ref, host, label, capabilities: capabilities(hello), options, version: hello.version, stopMs, image: hello.image, preface, costs });
        const params: Json = { cwd: spec.cwd, mcpServers: mcp.given, ...system };
        if (spec.resume) await carryOn(client, hello, session, options, { ...params, sessionId: ref.nativeId }, label);
        else {
          const made = await client.call('session/new', params, START_MS), id = str(made.sessionId);
          if (!id) throw new Error('It did not start a conversation.');
          session.ref = { ...ref, nativeId: id };
          options.read(made);
        }
        if (!session.blocked) await choose(client, session, options, spec, label);
        signal.throwIfAborted();
        return session;
      } catch (err) {
        // Looked at first, because closing ends the program too, and that isn't a crash.
        const { exit } = client.wire;
        await (session ? session.close() : client.wire.close(0));
        if (signal.aborted || err instanceof EngineError) throw err;
        const why = exit ? crashed(label, exit, client.wire.stderr()) : outcomeOf(err, label);
        throw why.status === 'failed' ? new EngineError(why.code, why.message) : err;
      }
    },
  };
}

/** A conversation that is gone is not a reason to fail here: the first prompt says so, as it does for every engine. */
async function carryOn(client: AcpClient, hello: Hello, session: AcpSession, options: Options, params: Json, label: string): Promise<void> {
  const method = hello.resume ? 'session/resume' : hello.load ? 'session/load' : null, gone = { gone: true, outcome: failed('unknown', label, 'The saved conversation is no longer there.') };
  if (!method) { session.blocked = gone; return; }
  try { options.read(await client.call(method, params, START_MS)); } catch (err) {
    if (client.wire.exit || Number((err as { code?: unknown }).code) === AUTH_REQUIRED) throw err;
    session.blocked = isGone(err) ? gone : { outcome: outcomeOf(err, label) };
  }
}

async function choose(client: AcpClient, session: AcpSession, options: Options, spec: SessionSpec, label: string): Promise<void> {
  const id = session.ref.nativeId;
  await options.askFirst(client, id, START_MS);
  const refused = spec.model ? await options.setModel(client, id, spec.model, START_MS) : null;
  if (refused !== null) {
    // Doing the work with another model than the one that was picked could cost a lot more, so it stops here.
    session.blocked = { outcome: failed('model', label, refused) };
    return;
  }
  if (spec.effort && !(await options.setEffort(client, id, spec.effort, START_MS))) session.notice('no-effort', `This model has no effort level "${spec.effort}", so it uses its own.`);
}

/** Crewline's tools come over HTTP, or through a small program for engines that don't take that. */
export function give(servers: McpServerSpec[], http: boolean): { given: Json[]; missed: string[] } {
  const pairs = (o: Record<string, string>): Json[] => Object.entries(o).map(([name, value]) => ({ name, value }));
  const given: Json[] = [], missed: string[] = [];
  for (const name of new Set(servers.map((s) => s.name))) {
    const same = servers.filter((s) => s.name === name), best = (http ? same.find((s) => s.type === 'http') : undefined) ?? same.find((s) => s.type === 'stdio');
    if (!best) missed.push(name);
    else given.push(best.type === 'http' ? { type: 'http', name, url: best.url, headers: pairs(best.headers) } : { name, command: best.command, args: best.args, env: pairs(best.env) });
  }
  return { given, missed };
}
