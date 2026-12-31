import type { AgentProvider } from '@crewline/protocol';
import { createAcpProviders } from './acp/index.ts';
import { createClaudeProvider } from './claude/index.ts';
import { createCodexProvider } from './codex/index.ts';
import { createDemoProvider } from './demo/index.ts';
import type { CustomEngine } from './shared/types.ts';

export type { CustomEngine };

/** Every engine Crewline can drive, best supported first. Making the list starts nothing and reads nothing. */
export function createProviders(custom: CustomEngine[], opts: { demoSpeed: number }): AgentProvider[] {
  return [createClaudeProvider(), createCodexProvider(), ...createAcpProviders(custom), createDemoProvider(opts.demoSpeed)];
}
