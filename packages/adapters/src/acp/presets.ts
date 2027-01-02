import type { AcpEngine } from './engine.ts';

const preset = (name: string, label: string, programs: string[], args: string[], install: string, docs: string, more: Partial<AcpEngine> = {}): AcpEngine =>
  ({ id: `acp:${name}`, label, tier: 'experimental', programs, args, ...more, setup: { install, docs, ...more.setup } });

/** Each command comes from the makers' own documentation, or from what they registered with the protocol. They are experimental because we have not seen each of them do a whole job. */
export const PRESETS: AcpEngine[] = [
  preset('antigravity', 'Antigravity', ['agy'], ['acp'], 'See https://antigravity.google/docs/getting-started/?tab=cli', 'https://antigravity.google/docs/ide/extensions'),
  preset('gemini', 'Gemini CLI', ['gemini'], ['--acp'], 'npm install -g @google/gemini-cli', 'https://geminicli.com/docs/cli/acp-mode/'),
  preset('copilot', 'GitHub Copilot', ['copilot'], ['--acp', '--stdio'], 'npm install -g @github/copilot', 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server'),
  preset('qwen', 'Qwen Code', ['qwen'], ['--acp'], 'npm install -g @qwen-code/qwen-code', 'https://qwenlm.github.io/qwen-code-docs/'),
  // Its sign-in is kept in the desktop's keyring, which can wait for an answer that nobody is there to give.
  preset('goose', 'Goose', ['goose'], ['acp'], 'See https://goose-docs.ai/docs/getting-started/installation', 'https://goose-docs.ai/docs/oi-kit/acp/', { async prepare() { return { env: { GOOSE_DISABLE_KEYRING: '1' } }; } }),
  preset('cursor', 'Cursor', ['cursor-agent'], ['acp'], 'See https://cursor.com/cli', 'https://cursor.com/cli'),
];
