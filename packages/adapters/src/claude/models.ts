import type { EngineModel, Launcher } from '@crewline/protocol';
import type { Program } from '../shared/program.ts';
import { list, obj, str } from '../shared/text.ts';
import { Wire } from '../shared/wire.ts';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Names that always mean the newest of their kind. Used when the program doesn't say what it has. Any full model name works too. */
export const ALIASES: EngineModel[] = [
  { id: 'fable', label: 'Fable', efforts: EFFORTS }, { id: 'opus', label: 'Opus', efforts: EFFORTS }, { id: 'sonnet', label: 'Sonnet', efforts: EFFORTS }, { id: 'haiku', label: 'Haiku' },
];

/** Asks the program itself, with the request its SDK starts every session with. Nothing is sent to a model, and no settings are loaded. */
export async function readModels(launch: Launcher, program: Program, cwd: string, env: Record<string, string>, timeoutMs = 10_000): Promise<EngineModel[]> {
  const args = ['-p', '--input-format=stream-json', '--output-format=stream-json', '--verbose', '--setting-sources=', '--strict-mcp-config', '--no-chrome', '--no-session-persistence'];
  let timer: NodeJS.Timeout | undefined, heard!: (models: Record<string, unknown>[]) => void;
  const answer = new Promise<Record<string, unknown>[]>((done) => { heard = done; });
  const wire = new Wire(launch({ file: program.file, args: [...program.args, ...args], cwd, env }), {
    message: (m) => { if (m.type === 'control_response') heard(list(obj(obj(m.response).response).models)); }, bad() {},
  });
  try {
    wire.send({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } });
    const late = new Promise<never[]>((done) => { timer = setTimeout(() => done([]), timeoutMs); });
    const models = (await Promise.race([answer, wire.ended.then(() => []), late])).flatMap((m) => toModel(m) ?? []);
    return models.length ? models : ALIASES;
  } finally { clearTimeout(timer); await wire.close(500); }
}

function toModel(m: Record<string, unknown>): EngineModel | null {
  const id = str(m.value), name = str(m.displayName), says = str(m.description)?.split(' · ')[0];
  // Leaving the model out already means the default one.
  if (!id || id === 'default') return null;
  const efforts = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.map(String) : [];
  // The description starts with the full name, such as "Opus 5.5", where the name alone has no version.
  return { id, label: name && says?.startsWith(name) && says.length < 40 ? says : name ?? id, ...(efforts.length ? { efforts } : {}) };
}
