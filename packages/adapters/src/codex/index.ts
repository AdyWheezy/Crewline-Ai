import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentProvider, AgentSession, Capabilities, EngineModel, Host, Launcher, Probe, SessionRef, SessionSpec } from '@crewline/protocol';
import { crashed, failed, notInstalled, versionProblem } from '../shared/failure.ts';
import { runBriefly } from '../shared/process.ts';
import { findProgram, parseVersion, type Program } from '../shared/program.ts';
import { list, obj, str } from '../shared/text.ts';
import { EngineError } from '../shared/wire.ts';
import { serverArgs, takeKey, threadParams, type Key } from './config.ts';
import { codeOf } from './failure.ts';
import { Rpc, RpcError } from './rpc.ts';
import { CodexSession } from './session.ts';

const LABEL = 'Codex';
/** Written against the app-server schema of these versions. Only its stable methods are used. */
const TESTED = { from: '0.170.0', before: '1.0.0' };
const CLIENT = { clientInfo: { name: 'crewline', title: 'Crewline', version: '2.0.0' } };

const CAPABILITIES: Capabilities = {
  resume: 'yes', approvals: 'interactive', systemPrompt: 'append', mcp: { stdio: true, http: true }, models: 'free-text', steer: true,
  usage: 'per-turn', cost: 'none', readOnly: 'enforced',
  // Settings, hooks and MCP servers are kept out. A repository's AGENTS.md and skills are still read.
  ignoresRepoConfig: 'partly',
};

export interface CodexOptions { program?: Program; dirs?: string[]; stopMs?: number }

/** Drives the person's own Codex program through `codex app-server`, the interface its makers document for apps. */
export function createCodexProvider(options: CodexOptions = {}): AgentProvider {
  const dirs = options.dirs ?? [join(homedir(), '.local', 'bin'), ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : ['/usr/local/bin'])];
  const find = (env: Record<string, string>): Program | null => options.program ?? findProgram('codex', env, dirs);
  const install = 'npm install -g @openai/codex';

  return {
    id: 'codex', label: LABEL, tier: 'supported',
    setup: { install, signIn: 'codex login', docs: 'https://developers.openai.com/codex/cli', terms: 'https://openai.com/policies/' },

    async probe(given: Record<string, string>, launch: Launcher): Promise<Probe> {
      const { env, access } = takeKey(given);
      const base = { capabilities: CAPABILITIES, models: [] as EngineModel[] };
      const missing: Probe = { ...base, installed: false, auth: 'unknown', problems: [{ code: 'not-installed', message: "Codex isn't installed, or Crewline can't find it.", fix: install }] };
      const program = find(env);
      if (!program) return missing;
      const cwd = tmpdir();
      const said = await runBriefly(launch, { file: program.file, args: [...program.args, '--version'], cwd, env });
      const version = parseVersion(said?.stdout ?? '');
      if (!said || !version) return { ...missing, problems: [{ code: 'not-working', message: "Codex is installed, but it didn't start. Installing it again often helps.", fix: install }] };
      const problems = versionProblem(LABEL, version, TESTED, install), versionOk = !problems.length;

      const rpc = new Rpc(launch({ file: program.file, args: [...program.args, ...serverArgs(cwd, access)], cwd, env }), { notice() {}, request: () => undefined, bad() {} });
      let auth: Probe['auth'] = 'unknown', models: EngineModel[] = [];
      try {
        await hello(rpc, 20_000);
        await signIn(rpc, access, 20_000);
        auth = readAuth(await rpc.call('account/read', {}, 20_000));
        models = await readModels(rpc);
      } catch (err) {
        problems.push({ code: 'not-working', message: `Codex is installed, but it didn't answer. ${err instanceof Error ? err.message : ''} Update it, then check again.`, fix: install });
      } finally { await rpc.wire.close(500); }
      if (auth === 'signed-out') problems.push({ code: 'signed-out', message: 'Codex is signed out. Sign in with this command on the computer where Crewline runs, or save a key under Settings.', fix: 'codex login' });
      return { ...base, installed: true, version, versionOk, auth, models, problems };
    },

    async open(spec: SessionSpec, host: Host, signal: AbortSignal): Promise<AgentSession> {
      signal.throwIfAborted();
      const program = find(spec.env);
      if (!program) throw new EngineError('unknown', notInstalled(LABEL, install));
      if (spec.resume && spec.resume.engine !== 'codex') throw new EngineError('protocol', "Codex can't carry on a conversation that another engine started.");
      const { env, access } = takeKey(spec.env);
      let session: CodexSession | null = null;
      const proc = spec.launch({ file: program.file, args: [...program.args, ...serverArgs(spec.cwd, access)], cwd: spec.cwd, env, signal });
      const rpc = new Rpc(proc, { notice: (m, p) => session?.notice(m, p), request: (m, p, id) => session?.request(m, p, id), bad: (why) => session?.bad(why) });
      const ref: SessionRef = { engine: 'codex', nativeId: spec.resume?.nativeId ?? '', cwd: spec.cwd };
      try {
        const version = parseVersion(str((await hello(rpc)).userAgent) ?? '');
        session = new CodexSession({ rpc, spec, ref, host, capabilities: CAPABILITIES, label: LABEL, version, stopMs: options.stopMs });
        await signIn(rpc, access);
        if (readAuth(await rpc.call('account/read', {})) === 'signed-out') session.blocked = { outcome: failed('auth', LABEL) };
        if (spec.resume) await resume(rpc, spec, session);
        else {
          const started = await rpc.call('thread/start', threadParams(spec));
          const id = str(obj(started.thread).id);
          if (!id) throw new RpcError('It did not start a conversation.', null);
          session.ref = { ...ref, nativeId: id };
          session.model = str(started.model) ?? null;
        }
        signal.throwIfAborted();
        return session;
      } catch (err) {
        await (session ? session.close() : rpc.wire.close(0));
        if (signal.aborted) throw err;
        const message = err instanceof Error ? err.message : String(err);
        const why = rpc.wire.stderr() ? crashed(LABEL, rpc.wire.exit ?? { code: null, signal: null }, rpc.wire.stderr()) : failed(codeOf(err instanceof RpcError ? err.info : null, message), LABEL, message);
        throw new EngineError(why.code, why.message);
      }
    },
  };
}

async function hello(rpc: Rpc, timeoutMs?: number): Promise<Record<string, unknown>> {
  const answer = await rpc.call('initialize', CLIENT, timeoutMs);
  rpc.notify('initialized');
  return answer;
}

async function signIn(rpc: Rpc, { key }: Key, timeoutMs?: number): Promise<void> {
  if (key) await rpc.call('account/login/start', { type: 'apiKey', apiKey: key }, timeoutMs);
}

/** A thread that is gone is not a reason to fail here: the first prompt says so, as it does for every engine. */
async function resume(rpc: Rpc, spec: SessionSpec, session: CodexSession): Promise<void> {
  try {
    const resumed = await rpc.call('thread/resume', { threadId: spec.resume!.nativeId, excludeTurns: true, ...threadParams(spec) });
    session.model = str(resumed.model) ?? null;
  } catch (err) {
    if (!(err instanceof RpcError) || rpc.wire.exit) throw err;
    const gone = /not found|no rollout|no thread|unknown thread|invalid thread/i.test(err.message);
    session.blocked ??= { gone, outcome: failed('unknown', LABEL, gone ? 'The saved conversation is no longer there.' : err.message) };
  }
}

/** Only the kind of sign-in is kept, never the email address that comes with it. */
function readAuth(answer: Record<string, unknown>): Probe['auth'] {
  const type = obj(answer.account).type;
  if (type === 'chatgpt') return 'subscription';
  if (type) return 'api-key';
  return answer.requiresOpenaiAuth === false ? 'local' : 'signed-out';
}

async function readModels(rpc: Rpc): Promise<EngineModel[]> {
  const models: EngineModel[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const answer = await rpc.call('model/list', cursor ? { cursor } : {}, 20_000);
    for (const m of list(answer.data)) {
      if (m.hidden === true || !str(m.model)) continue;
      models.push({ id: String(m.model), label: str(m.displayName) ?? String(m.model), efforts: list(m.supportedReasoningEfforts).map((e) => String(e.reasoningEffort)) });
    }
    if (!(cursor = str(answer.nextCursor))) break;
  }
  return models;
}
