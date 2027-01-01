import type { Access, AgentProvider, Capabilities, EngineId, EngineModel, Probe } from '@crewline/protocol';
import type { Program } from '../shared/program.ts';

export interface Prepared { env: Record<string, string>; auth?: Probe['auth']; models?: EngineModel[]; problems?: Probe['problems'] }

/** What makes one engine of this protocol different from the next. Everything else is the same code. */
export interface AcpEngine {
  id: EngineId; label: string; tier: AgentProvider['tier']; setup: AgentProvider['setup'];
  /** Names to look for, best first, and how to make it speak the protocol. */
  programs: string[]; args: string[];
  /** Used instead of looking for one. For tests. */
  program?: Program;
  tested?: { from: string; before: string };
  steers?: boolean; usage?: Capabilities['usage']; cost?: Capabilities['cost'];
  /** Only when `prepare` makes sure of it. */
  ignoresRepoConfig?: Capabilities['ignoresRepoConfig'];
  /** Settings for one run, handed over in the environment and never written into the repository. */
  prepare?(at: { env: Record<string, string>; access: Access; servers: string[]; model?: string }): Promise<Prepared>;
}
