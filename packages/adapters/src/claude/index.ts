import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentProvider, AgentSession, Capabilities, EngineModel, Host, Launcher, Probe, SessionSpec } from '@crewline/protocol';
import { runBriefly } from '../shared/process.ts';
import { findProgram, parseVersion, versionIn, type Program } from '../shared/program.ts';
import { obj } from '../shared/text.ts';
import { EngineError } from '../shared/wire.ts';
import { openApprovals, type Approvals } from './approvals.ts';
import { buildArgs } from './args.ts';
import { ClaudeSession } from './session.ts';

const LABEL = 'Claude';
/** Written against the documentation for these versions. Older ones lack flags this needs. */
const TESTED = { from: '2.1.302', before: '2.2.0' };
/** A command line has a limit (about 32,000 characters on Windows), so long instructions go through a file. */
const INLINE_MAX = 8000;

const CAPABILITIES: Capabilities = {
  resume: 'yes', approvals: 'interactive', systemPrompt: 'append', mcp: { stdio: true, http: true }, models: 'free-text', steer: true,
  usage: 'per-model', cost: 'estimated', readOnly: 'enforced', ignoresRepoConfig: 'yes',
};
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Names that always mean the newest of their kind. Any full model name works too. */
const MODELS: EngineModel[] = [
  { id: 'fable', label: 'Fable', efforts: EFFORTS }, { id: 'opus', label: 'Opus', efforts: EFFORTS }, { id: 'sonnet', label: 'Sonnet', efforts: EFFORTS }, { id: 'haiku', label: 'Haiku' },
];

export interface ClaudeOptions {
  /** Runs this instead of looking for the installed program. For tests. */
  program?: Program;
  /** Folders to look in after PATH. A server started by the system often has a short PATH. */
  dirs?: string[];
  stopMs?: number;
}

/** Drives the person's own, unmodified Claude Code program, through its documented command line. */
export function createClaudeProvider(options: ClaudeOptions = {}): AgentProvider {
  const dirs = options.dirs ?? [join(homedir(), '.local', 'bin'), ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : ['/usr/local/bin'])];
  const find = (env: Record<string, string>): Program | null => options.program ?? findProgram('claude', env, dirs);
  const install = process.platform === 'win32' ? 'winget install Anthropic.ClaudeCode' : 'curl -fsSL https://claude.ai/install.sh | bash';

  return {
    id: 'claude', label: LABEL, tier: 'supported',
    setup: { install, signIn: 'claude auth login', docs: 'https://code.claude.com/docs/en/setup', terms: 'https://code.claude.com/docs/en/legal-and-compliance' },

    async probe(env: Record<string, string>, launch: Launcher): Promise<Probe> {
      const base = { capabilities: CAPABILITIES, models: MODELS };
      const missing: Probe = { ...base, installed: false, auth: 'unknown', problems: [{ code: 'not-installed', message: "Claude isn't installed, or Crewline can't find it.", fix: install }] };
      const program = find(env);
      if (!program) return missing;
      const run = (...args: string[]) => runBriefly(launch, { file: program.file, args: [...program.args, ...args], cwd: tmpdir(), env });
      const said = await run('--version');
      const version = parseVersion(said?.stdout ?? '');
      if (!said || !version) return { ...missing, problems: [{ code: 'not-working', message: "Claude is installed, but it didn't start.", fix: 'claude doctor' }] };
      const versionOk = versionIn(version, TESTED.from, TESTED.before);
      const problems: Probe['problems'] = versionOk ? [] : [{ code: 'version', message: `Crewline was made for Claude ${TESTED.from} and later 2.1 versions. You have ${version}.`, fix: 'claude update' }];
      const auth = readAuth(env, (await run('auth', 'status'))?.stdout ?? '');
      if (auth === 'signed-out') problems.push({ code: 'signed-out', message: 'Claude is signed out.', fix: 'claude auth login' });
      return { ...base, installed: true, version, versionOk, auth, problems };
    },

    async open(spec: SessionSpec, host: Host, signal: AbortSignal): Promise<AgentSession> {
      signal.throwIfAborted();
      const program = find(spec.env);
      if (!program) throw new EngineError('unknown', "Claude isn't installed, or Crewline can't find it.");
      if (spec.resume && spec.resume.engine !== 'claude') throw new EngineError('protocol', "Claude can't carry on a conversation that another engine started.");
      const ref = { engine: 'claude' as const, nativeId: spec.resume?.nativeId ?? randomUUID(), cwd: spec.cwd };
      let session: ClaudeSession | null = null, approvals: Approvals | null = null, dir: string | null = null;
      const cleanUp = async (): Promise<void> => {
        await approvals?.close();
        if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      };
      try {
        approvals = await openApprovals((ask, gone) => session?.answer(ask, gone) ?? Promise.resolve({ behavior: 'deny', message: 'Not ready yet.' }));
        let instructions: { text: string } | { file: string } = { text: spec.instructions };
        if (spec.instructions.length > INLINE_MAX) {
          // The agent may run as another system user: it can read this file by name, but nobody can list the folder.
          dir = await mkdtemp(join(tmpdir(), 'crewline-'));
          await chmod(dir, 0o711);
          instructions = { file: join(dir, `${randomBytes(12).toString('hex')}.md`) };
          await writeFile(instructions.file, spec.instructions, { mode: 0o644 });
        }
        signal.throwIfAborted();
        const args = [...program.args, ...buildArgs(spec, { id: ref.nativeId, resume: !!spec.resume }, approvals, instructions)];
        const proc = spec.launch({ file: program.file, args, cwd: spec.cwd, env: spec.env, signal });
        session = new ClaudeSession({ proc, ref, host, capabilities: CAPABILITIES, label: LABEL, servers: spec.mcpServers.map((s) => s.name), cleanUp, stopMs: options.stopMs });
        return session;
      } catch (err) { await cleanUp(); throw err; }
    },
  };
}

/** Only the kind of sign-in is kept. The rest of the answer, an email address included, is dropped here. */
function readAuth(env: Record<string, string>, stdout: string): Probe['auth'] {
  if (env.ANTHROPIC_API_KEY) return 'api-key';
  let method: unknown;
  try { method = obj(JSON.parse(stdout)).authMethod; } catch { return 'unknown'; }
  switch (method) {
    case 'none': return 'signed-out';
    case 'claude.ai': case 'oauth_token': return 'subscription';
    case 'api_key': case 'api_key_helper': case 'third_party': return 'api-key';
    default: return 'unknown';
  }
}
