import type { EngineModel } from '@crewline/protocol';
import { list, obj, str } from '../shared/text.ts';
import { wordsOf } from './failure.ts';
import type { AcpClient, Json } from './client.ts';

interface Choice { value: string; name: string }
interface Option { id: string; current: string | undefined; choices: Choice[] }

/** What a session lets us choose: its model, how hard it thinks, and its mode. */
export class Options {
  #options: Json[] = [];
  /** An older way to offer models, which some engines still use. */
  #models: Json = {};

  read(answer: Json): void {
    if (Array.isArray(answer.configOptions)) this.#options = list(answer.configOptions);
    if (Array.isArray(obj(answer.models).availableModels)) this.#models = obj(answer.models);
  }
  #find(category: string, ids: string[]): Option | null {
    const found = this.#options.find((o) => o.category === category) ?? this.#options.find((o) => ids.includes(String(o.id)));
    if (!found) return null;
    const choices = list(found.options).flatMap((o) => (Array.isArray(o.options) ? list(o.options) : [o])).flatMap((o) => { const value = str(o.value); return value ? [{ value, name: str(o.name) ?? value }] : []; });
    return { id: String(found.id), current: str(found.currentValue), choices };
  }
  get #model(): Option | null {
    const older = list(this.#models.availableModels).flatMap((m) => { const value = str(m.modelId); return value ? [{ value, name: str(m.name) ?? value }] : []; });
    return this.#find('model', ['model']) ?? (older.length ? { id: '', current: str(this.#models.currentModelId), choices: older } : null);
  }

  get model(): string | null { return this.#model?.current ?? null; }
  /** Effort levels are only known for the model that is chosen now. */
  models(): EngineModel[] {
    const model = this.#model, efforts = this.#find('thought_level', ['effort'])?.choices.map((c) => c.value);
    return (model?.choices ?? []).map((c) => ({ id: c.value, label: c.name, ...(c.value === model!.current && efforts?.length ? { efforts } : {}) }));
  }

  /** Null when it worked, or else why not. A name that isn't in the list is tried too: the list can be behind, and some engines take more names than they show. */
  async setModel(client: AcpClient, sessionId: string, wanted: string, timeoutMs: number): Promise<string | null> {
    const model = this.#model;
    if (model?.current === wanted) return null;
    if (!model) return `It doesn't let Crewline choose a model, so ${wanted} can't be used.`;
    try {
      if (model.id) await this.#set(client, sessionId, model.id, wanted, timeoutMs);
      else { await client.call('session/set_model', { sessionId, modelId: wanted }, timeoutMs); this.#models = { ...this.#models, currentModelId: wanted }; }
      return null;
    } catch (err) {
      if (client.wire.exit) throw err;
      return wordsOf(err);
    }
  }
  async setEffort(client: AcpClient, sessionId: string, wanted: string, timeoutMs: number): Promise<boolean> {
    const effort = this.#find('thought_level', ['effort']);
    if (effort?.current === wanted) return true;
    if (!effort?.choices.some((c) => c.value === wanted)) return false;
    await this.#set(client, sessionId, effort.id, wanted, timeoutMs);
    return true;
  }
  /** Somebody may have told this engine to approve everything by itself. Then it would never ask, so it goes back to its default. */
  async askFirst(client: AcpClient, sessionId: string, timeoutMs: number): Promise<void> {
    const mode = this.#find('mode', ['mode']);
    if (!mode?.current || !/yolo|bypass|auto.?(approve|edit)|accept.?edits|full.?access|dont.?ask/i.test(mode.current)) return;
    const calm = mode.choices.find((c) => /^(default|ask|normal|manual|approve)$/i.test(c.value));
    if (calm) await this.#set(client, sessionId, mode.id, calm.value, timeoutMs);
  }
  async #set(client: AcpClient, sessionId: string, configId: string, value: string, timeoutMs: number): Promise<void> {
    this.read(await client.call('session/set_config_option', { sessionId, configId, value }, timeoutMs));
  }
}
