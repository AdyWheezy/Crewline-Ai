import type { Probe } from '@crewline/protocol';
import { list, obj, str } from '../shared/text.ts';

/** Coding agents read whole files and keep long conversations. Below this they forget what they were doing. */
const TOO_SMALL = 32_000;
const WISE = 'OLLAMA_CONTEXT_LENGTH=64000';

export interface ServedModel {
  id: string; label: string;
  /** How much it can hold as it runs now, or could at most when only that is known. */
  contextTokens?: number;
  /** Whether that is what it really runs with. */
  sure: boolean;
}
export interface ModelServer { name: string; baseUrl: string; models: ServedModel[]; problems: Probe['problems'] }

/** Looks at a model server that a person runs or rents, by plain HTTP. It asks what there is, and never asks a model anything. */
export async function readModelServer(address: string, key: string | undefined, timeoutMs = 4000): Promise<ModelServer> {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || !/^https?:$/.test(url.protocol)) return { name: 'Model server', baseUrl: address, models: [], problems: [{ code: 'model-server', message: "The address of the model server isn't a web address. It should look like http://localhost:11434/v1." }] };
  // People often leave out the last part, and every server of this kind has it.
  const path = url.pathname.replace(/\/+$/, ''), root = url.origin + path.replace(/\/(v1|api)$/, ''), baseUrl = url.origin + (path === '' || path === '/api' ? '/v1' : path);
  const ask = async (at: string, body?: object): Promise<Record<string, unknown> | null> => {
    try {
      const r = await fetch(at, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (r.status === 401 || r.status === 403) refused = true;
      return r.ok ? obj(await r.json()) : null;
    } catch { return null; }
  };
  let refused = false;
  const [tags, studio, plain] = await Promise.all([ask(`${root}/api/tags`), ask(`${root}/api/v0/models`), ask(`${baseUrl}/models`)]);

  if (Array.isArray(tags?.models)) {
    const running = new Map(list((await ask(`${root}/api/ps`))?.models).map((m) => [str(m.model) ?? str(m.name), size(m.context_length)]));
    const found = await Promise.all(list(tags.models).slice(0, 100).map(async (m) => {
      const id = str(m.model) ?? str(m.name);
      return id ? ollamaModel(id, running.get(id), obj(await ask(`${root}/api/show`, { model: id }))) : null;
    }));
    return checked('Ollama', baseUrl, found.filter((m) => m !== null), WISE);
  }
  if (list(studio?.data).some((m) => 'max_context_length' in m)) {
    const models = list(studio!.data).filter((m) => m.type !== 'embeddings' && str(m.id)).map((m): ServedModel => {
      const now = size(m.loaded_context_length), most = size(m.max_context_length);
      return { id: String(m.id), label: String(m.id), sure: Boolean(now), ...(now ?? most ? { contextTokens: now ?? most } : {}) };
    });
    return checked('LM Studio', baseUrl, models);
  }
  if (Array.isArray(plain?.data)) {
    const models = list(plain.data).filter((m) => str(m.id) && usesTools(m.supported_parameters) && !/embed/i.test(String(m.id))).map((m): ServedModel => {
      const room = size(m.max_model_len) ?? size(m.context_length) ?? size(m.context_window);
      return { id: String(m.id), label: str(m.name) ?? String(m.id), sure: Boolean(room), ...(room ? { contextTokens: room } : {}) };
    });
    return checked('Model server', baseUrl, models);
  }
  return { name: 'Model server', baseUrl, models: [], problems: [refused ? { code: 'model-server-key', message: `The model server at ${url.host} refused the key. Save the right one under Settings.` } : { code: 'model-server', message: `Crewline couldn't get a list of models from ${url.host}. Start the model server, then check again.` }] };
}

/** Null for a model that can't use tools, because then it can't do anything here. */
function ollamaModel(id: string, running: number | undefined, show: Record<string, unknown>): ServedModel | null {
  if (Array.isArray(show.capabilities) && !show.capabilities.includes('tools')) return null;
  const set = size(Number(/^num_ctx\s+(\d+)/m.exec(str(show.parameters) ?? '')?.[1]));
  const most = size(Object.entries(obj(show.model_info)).find(([k]) => k.endsWith('.context_length'))?.[1]);
  const now = running ?? set, room = now ?? most;
  return { id, label: id, sure: Boolean(now), ...(room ? { contextTokens: room } : {}) };
}

function checked(name: string, baseUrl: string, models: ServedModel[], fix?: string): ModelServer {
  const problems: Probe['problems'] = [], extra = fix ? { fix } : {};
  const small = models.filter((m) => m.contextTokens && m.contextTokens < TOO_SMALL);
  if (!models.length) problems.push({ code: 'no-models', message: `${name} has no model that can use tools. Add one, then check again.` });
  if (small.length) problems.push({ code: 'small-context', message: `${small.slice(0, 3).map((m) => `${m.label} (${m.contextTokens!.toLocaleString('en')} tokens)`).join(', ')}${small.length > 3 ? ` and ${small.length - 3} more` : ''} can't hold enough for coding work. Agents forget what they were doing. Give ${small.length > 1 ? 'them' : 'it'} 64,000 tokens or more${fix ? ', by starting Ollama with this setting' : ''}.`, ...extra });
  // Ollama picks a size when it loads a model, and that is often far less than the model could take.
  else if (fix && models.some((m) => !m.sure)) problems.push({ code: 'context-unknown', message: 'Ollama often gives models too little room for coding work, and only shows how much once a model is running. Starting it with this setting makes sure.', ...extra });
  return { name, baseUrl, models, problems };
}
const size = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? Math.round(v) : undefined);
const usesTools = (v: unknown): boolean => !Array.isArray(v) || v.includes('tools');
