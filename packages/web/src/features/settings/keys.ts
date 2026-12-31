import type { Connection } from '@crewline/protocol';
import { act, type Acted } from '../../state/act.ts';

export type KeyKind = Connection['kind'];
/** The kinds that belong to a service. A model server's key is asked for where the server is set up. */
export const KEYS: Record<KeyKind, { name: string; about: string; where: string | null; how: string; looks: RegExp | null }> = {
  github: { name: 'GitHub', about: 'To copy private repositories, push finished work and open pull requests.', where: 'https://github.com/settings/personal-access-tokens/new', how: 'Make a fine-grained token for the repositories you want, with read and write access to Contents and Pull requests.', looks: /^(gh[a-z]_|github_pat_)/ },
  anthropic: { name: 'Anthropic', about: 'Claude then uses this key instead of your own plan.', where: 'https://platform.claude.com/settings/keys', how: 'Make a key in the Claude Console. Work is billed to that account.', looks: /^sk-ant-api/ },
  openai: { name: 'OpenAI', about: 'Codex then uses this key instead of your own plan.', where: 'https://platform.openai.com/api-keys', how: 'Make a key in the OpenAI platform. Work is billed to that account.', looks: /^sk-/ },
  google: { name: 'Google', about: 'For engines you allow to use Google models.', where: 'https://aistudio.google.com/apikey', how: 'Make a key in Google AI Studio.', looks: null },
  'openai-compatible': { name: 'Model server', about: 'For a model server that asks for a key.', where: null, how: '', looks: null },
};

/** Why this can't be right, before it leaves the page. A plan's sign-in is for its own program only, so Crewline never takes one. */
export function wrongKey(kind: KeyKind, secret: string): string | null {
  const key = secret.trim();
  if (!key) return 'Paste the key first.';
  if (/^sk-ant-(oat|ort|sid)/.test(key)) return "That is the sign-in of a personal plan, and it should stay with Claude itself. To use your plan, sign in with Claude's own program. Here, use an API key.";
  if (key.startsWith('eyJ') || (key.startsWith('{') && /token/i.test(key))) return 'That is a sign-in, not an API key. Sign in with the program itself, or make an API key.';
  if (/\s/.test(key)) return 'A key has no spaces or line breaks in it. Copy it again.';
  if (kind !== 'openai-compatible') for (const other of Object.keys(KEYS) as KeyKind[]) if (other !== kind && other !== 'openai' && KEYS[other].looks?.test(key) && !KEYS[kind].looks?.test(key)) return `That looks like a key for ${KEYS[other].name}.`;
  if (kind === 'openai' && key.startsWith('sk-ant-')) return 'That looks like a key for Anthropic.';
  return null;
}

/** Stores a key and tries it at once, without running a model. */
export async function saveKey(kind: KeyKind, secret: string, more: { baseUrl?: string; label?: string } = {}): Promise<Acted<'connection.test'>> {
  const saved = await act('connection.save', { kind, secret: secret.trim(), ...more }, { quiet: true });
  return saved.ok ? act('connection.test', { id: saved.value.id }, { quiet: true }) : saved;
}
