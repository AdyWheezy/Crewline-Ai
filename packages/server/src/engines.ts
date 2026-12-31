import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createProviders } from '@crewline/adapters';
import type { AgentProvider, Capabilities, Connection, Engine, EngineId, Launcher, Probe } from '@crewline/protocol';
import { baseEnv, pick } from './launch/env.ts';
import type { Processes } from './launch/index.ts';
import type { Config, Engines, Vault } from './ports.ts';
import type { Store } from './store/store.ts';

type Env = Record<string, string | undefined>;
export interface EngineOptions {
  store: Store; vault: Vault; processes: Processes; config: Pick<Config, 'dataDir' | 'isolation' | 'demo' | 'demoSpeed'>;
  create?: typeof createProviders;
  /** The server's environment. Only named, harmless values are ever taken from it. */
  env?: Env;
  probeMs?: number;
}

/** The row of an engine always has the same id, so it can be found without looking. */
export const engineRowId = (engine: EngineId): string => `eng_${engine.replace(':', '_')}`;

/** The key each engine may have, and the names it reads it under. No engine ever gets another one's. */
const KEYS: Record<Connection['kind'], string[]> = { github: [], anthropic: ['ANTHROPIC_API_KEY'], openai: ['OPENAI_API_KEY'], google: ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'], 'openai-compatible': ['OPENAI_COMPATIBLE_API_KEY'] };
const ADDRESS: Partial<Record<Connection['kind'], string>> = { anthropic: 'ANTHROPIC_BASE_URL', openai: 'OPENAI_BASE_URL' };
/** Where a person may have moved an engine's own settings and sign-in. Paths, not secrets. */
const PLACES: Partial<Record<EngineId, string[]>> = { claude: ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH'], codex: ['CODEX_HOME'], opencode: ['OPENCODE_CONFIG_DIR'] };
/** Networks that need a proxy or their own certificate don't work without these. */
const NETWORK = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_USE_SYSTEM_CA'];
const FOLDERS = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME'];

const NOTHING: Capabilities = { resume: 'no', approvals: 'preset-only', systemPrompt: 'prompt-only', mcp: { stdio: false, http: false }, models: 'free-text', steer: false, usage: 'none', cost: 'none', readOnly: 'requested', ignoresRepoConfig: 'no' };

export class EngineList implements Engines {
  readonly #o: EngineOptions;
  #providers = new Map<EngineId, AgentProvider>();
  readonly #probing = new Map<EngineId, Promise<void>>();

  constructor(options: EngineOptions) { this.#o = options; this.reload(); }

  /** Every engine there is, turned off or not. The demo engine only exists in the demo, where nothing costs anything. */
  list(): AgentProvider[] { return [...this.#providers.values()]; }
  get(id: EngineId): AgentProvider | null { return this.#row(id)?.enabled === false ? null : (this.#providers.get(id) ?? null); }

  reload(): void {
    const { store, config } = this.#o;
    const custom = store.list('engine').filter((e) => e.engine.startsWith('acp:') && e.config.command).map((e) => ({ engine: e.engine, label: e.label, command: e.config.command!, args: e.config.args ?? [] }));
    const made = (this.#o.create ?? createProviders)(custom, { demoSpeed: config.demoSpeed });
    this.#providers = new Map(made.filter((p) => config.demo || p.tier !== 'demo').map((p) => [p.id, p]));
    for (const p of this.#providers.values()) {
      const row = this.#row(p.id), setup = { ...p.setup };
      if (!row) {
        store.commit({ type: 'engine.added', text: `Added ${p.label}` }, (w) => w.add('engine', { id: engineRowId(p.id), engine: p.id, label: p.label, tier: p.tier, enabled: true, config: {}, setup, probe: null, probedAt: null, limits: [] }));
      } else if (row.tier !== p.tier || JSON.stringify(row.setup) !== JSON.stringify(setup)) {
        store.commit({ type: 'engine.changed', text: `Updated ${p.label}` }, (w) => w.set('engine', row, { tier: p.tier, setup }));
      }
    }
  }

  /** Two people pressing the button at once share one look. */
  probe(id: EngineId): Promise<void> {
    let going = this.#probing.get(id);
    if (!going) this.#probing.set(id, (going = this.#probe(id).finally(() => this.#probing.delete(id))));
    return going;
  }
  async probeAll(): Promise<void> {
    await Promise.all(this.list().filter((p) => this.#row(p.id)?.enabled !== false).map((p) => this.probe(p.id)));
  }

  env(id: EngineId, home: string): Record<string, string> {
    const from = this.#o.env ?? process.env, own = home === homedir();
    const env = { ...baseEnv(home, from), ...pick(from, NETWORK), ...(own ? pick(from, [...FOLDERS, ...(PLACES[id] ?? [])]) : {}) };
    // Without this, Windows looks for a program in the agent's folder first, and would run a git.exe that a repository brought along.
    if (process.platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1';
    const { baseUrl } = this.#row(id)?.config ?? {};
    // For engines that can use any model server. One on this computer often needs no key at all.
    if (baseUrl && id !== 'claude' && id !== 'codex') env.OPENAI_COMPATIBLE_BASE_URL = baseUrl;
    const connection = this.#connection(id), key = connection && this.#o.vault.get(connection.id);
    if (!connection || !key) return env;
    for (const name of KEYS[connection.kind]) env[name] = key;
    const address = ADDRESS[connection.kind];
    if (address && connection.baseUrl) env[address] = connection.baseUrl;
    return env;
  }

  launcher(opts: { home: string; workspace: string }): Launcher { return this.#o.processes.launcher(opts); }

  #row(id: EngineId): Engine | null { return this.#o.store.get('engine', engineRowId(id)); }

  #connection(id: EngineId): Connection | null {
    const { provider, baseUrl } = this.#row(id)?.config ?? {};
    const kind = id === 'claude' ? 'anthropic' : id === 'codex' ? 'openai' : id === 'demo' ? null
      // These can talk to anyone, so a person says whose key they get. By default they get none and use their own sign-in.
      : (Object.keys(KEYS) as Connection['kind'][]).find((k) => k === provider) ?? (baseUrl ? 'openai-compatible' : null);
    if (!kind || kind === 'github') return null;
    const all = this.#o.store.list('connection').filter((c) => c.kind === kind).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const same = (url: string | null | undefined): string => (url ?? '').replace(/\/+$/, '');
    // A key for one model server must not be sent to another.
    return (kind === 'openai-compatible' ? all.find((c) => same(c.baseUrl) === same(baseUrl)) : all[0]) ?? null;
  }

  async #probe(id: EngineId): Promise<void> {
    const provider = this.#providers.get(id);
    if (!provider) return;
    const { config, probeMs = 30_000 } = this.#o;
    const home = config.isolation === 'local' ? homedir() : join(config.dataDir, 'homes', 'look'), workspace = join(config.dataDir, 'look', engineRowId(id));
    const running = new Set<ReturnType<Launcher>>();
    let probe: Probe, timer: NodeJS.Timeout | undefined;
    try {
      mkdirSync(home, { recursive: true });
      // An empty folder, so that nothing a repository brings along is read.
      mkdirSync(workspace, { recursive: true });
      const launch = this.launcher({ home, workspace });
      probe = await Promise.race([
        provider.probe(this.env(id, home), (cmd) => { const p = launch(cmd); running.add(p); void p.exited.then(() => running.delete(p)); return p; }),
        new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`${provider.label} took too long to answer. Try again in a moment.`)), probeMs); }),
      ]);
    } catch (err) {
      const message = this.#o.vault.redact(err instanceof Error ? err.message : String(err)).slice(0, 500);
      probe = { installed: false, auth: 'unknown', capabilities: NOTHING, models: [], problems: [{ code: 'probe-failed', message }] };
    } finally {
      clearTimeout(timer);
      // A look leaves nothing behind, also when it was cut short.
      void Promise.all([...running].map((p) => p.kill().catch(() => {})));
    }
    const row = this.#row(id);
    if (!row) return;
    this.#o.store.commit({ type: 'engine.checked', text: `${provider.label} ${said(probe)}` }, (w) => w.set('engine', row, { probe, probedAt: this.#o.store.now().toISOString() }));
  }
}

function said(p: Probe): string {
  if (p.problems.some((x) => x.code === 'probe-failed')) return "couldn't be checked";
  if (!p.installed) return "isn't installed";
  return p.auth === 'signed-out' ? 'is installed, but not signed in' : 'is ready';
}
