import type { AgentProvider } from '@crewline/protocol';
import type { CustomEngine } from '../shared/types.ts';
import type { AcpEngine } from './engine.ts';
import { opencode } from './opencode.ts';
import { PRESETS } from './presets.ts';
import { createAcpProvider } from './provider.ts';

/** OpenCode, the presets, and whatever people added themselves. Adding one under the name of a preset replaces it. */
export function createAcpProviders(custom: CustomEngine[]): AgentProvider[] {
  const own = custom.filter((c) => c.engine.startsWith('acp:')).map((c): AcpEngine => {
    const known = PRESETS.find((p) => p.id === c.engine);
    return { ...known, id: c.engine, label: c.label, tier: 'experimental', programs: [c.command], args: c.args, setup: known?.setup ?? { install: '', docs: 'https://agentclientprotocol.com' } };
  });
  return [opencode, ...PRESETS.filter((p) => !own.some((c) => c.id === p.id)), ...own].map((e) => createAcpProvider(e));
}
