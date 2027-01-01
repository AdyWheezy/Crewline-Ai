import type { Access } from '@crewline/protocol';
import type { AcpEngine, Prepared } from './engine.ts';
import { readModelServer } from './model-server.ts';
import type { ModelServer } from './model-server.ts';

/** The name OpenCode knows the person's own model server by. Its models are then called "local/<name>". */
const LOCAL = 'local';
export const ADDRESS = 'OPENAI_COMPATIBLE_BASE_URL', KEY = 'OPENAI_COMPATIBLE_API_KEY', CONFIG = 'OPENCODE_CONFIG_CONTENT';
/** Leaves out all a repository brings with it: settings, plugins, tool servers and skills. Its AGENTS.md too, which the brief tells agents to read. */
const ALONE = { OPENCODE_DISABLE_PROJECT_CONFIG: '1' };
type Rule = { action: string; resource: string; effect: 'allow' | 'ask' | 'deny' };

/**
 * Everything that matters asks first, so that Crewline's own policy decides, also with full access. The last rule that
 * fits is the one that counts. This is handed over in the environment, which goes above the files in a repository.
 */
export function rules(access: Access, servers: string[]): Rule[] {
  const rule = (effect: Rule['effect'], action: string, resource = '*'): Rule => ({ action, resource, effect });
  return [
    rule('ask', '*'),
    ...['read', 'glob', 'grep', 'subagent', 'skill'].map((a) => rule('allow', a)),
    rule('ask', 'read', '*.env'), rule('ask', 'read', '*.env.*'), rule('allow', 'read', '*.env.example'),
    rule('ask', 'external_directory'),
    ...(access === 'read-only' ? [rule('deny', 'edit')] : []),
    // Agents ask people through Crewline's own tool, where the question also reaches somebody who isn't looking.
    rule('deny', 'question'),
    // Tools from tool servers are otherwise called from inside a script, where nobody sees them one by one.
    rule('deny', 'execute'),
    ...servers.map((s) => rule('allow', `${s.replace(/[^\w-]/g, '_')}_*`)),
  ];
}

export function configFor(at: { access: Access; servers: string[]; model?: string; server?: ModelServer | null; hasKey: boolean }): Record<string, unknown> {
  const { server } = at, permissions = rules(at.access, at.servers), prefix = `${LOCAL}/`;
  // A model that was picked still works when the server didn't say what it has.
  const models = [...(server?.models ?? [])], picked = at.model?.startsWith(prefix) ? at.model.slice(prefix.length) : null;
  if (server && picked && !models.some((m) => m.id === picked)) models.push({ id: picked, label: picked, sure: false });
  const model = at.model ?? (models[0] && `${prefix}${models[0].id}`);
  return {
    permissions, agents: { build: { permissions } }, default_agent: 'build', update: 'disable', share: 'disabled', automations: false, ...(model ? { model } : {}),
    ...(server ? { providers: { [LOCAL]: {
      name: server.name, package: '@opencode/ai/providers/openai-compatible', env: [KEY],
      settings: { baseURL: server.baseUrl, ...(at.hasKey ? { apiKey: `{env:${KEY}}` } : {}) },
      models: Object.fromEntries(models.map((m) => [m.id, { name: m.label, capabilities: { tools: true }, ...(m.contextTokens ? { limit: { context: m.contextTokens, output: Math.min(8192, Math.floor(m.contextTokens / 4)) } } : {}) }])),
    } } } : {}),
  };
}

export const opencode: AcpEngine = {
  id: 'opencode', label: 'OpenCode', tier: 'supported', programs: ['opencode'], args: ['acp'],
  setup: { install: 'npm install -g @opencode/cli', signIn: 'opencode auth login', docs: 'https://opencode.ai/docs/acp' },
  /** Written against 2.7. Version 2 changed how permissions are written, so an older one would not ask first. */
  tested: { from: '2.0.0', before: '3.0.0' }, steers: true, usage: 'per-turn', cost: 'estimated', ignoresRepoConfig: 'yes',
  async prepare({ env, access, servers, model }): Promise<Prepared> {
    const address = env[ADDRESS], server = address ? await readModelServer(address, env[KEY]) : null;
    return {
      env: { ...ALONE, [CONFIG]: JSON.stringify(configFor({ access, servers, model, server, hasKey: Boolean(env[KEY]) })) },
      ...(server ? { auth: 'local' as const, problems: server.problems, models: server.models.map((m) => ({ id: `${LOCAL}/${m.id}`, label: `${server.name}: ${m.label}`, ...(m.contextTokens ? { contextTokens: m.contextTokens } : {}) })) } : {}),
    };
  },
};
