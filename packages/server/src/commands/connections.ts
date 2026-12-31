import type { Connection } from '@crewline/protocol';
import { githubHost } from '../git/access.ts';
import { Refused, type Handlers } from '../ports.ts';
import { actor, type Outside } from './shared.ts';

const LABELS: Record<Connection['kind'], string> = { github: 'GitHub', anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', 'openai-compatible': 'Model server' };

/** A question that only lists things, so it costs nothing and runs no model. */
function question(kind: Connection['kind'], secret: string, baseUrl: string | null): { url: string; headers: Record<string, string> } {
  const at = (standard: string, path: string) => `${(baseUrl ?? standard).replace(/\/+$/, '')}${path}`;
  switch (kind) {
    case 'github': return { url: `${githubHost(baseUrl).api}/user`, headers: { authorization: `Bearer ${secret}`, accept: 'application/vnd.github+json', 'user-agent': 'crewline' } };
    case 'anthropic': return { url: at('https://api.anthropic.com', '/v1/models?limit=1'), headers: { 'x-api-key': secret, 'anthropic-version': '2023-06-01' } };
    case 'google': return { url: at('https://generativelanguage.googleapis.com', '/v1beta/models?pageSize=1'), headers: { 'x-goog-api-key': secret } };
    case 'openai': return { url: at('https://api.openai.com', '/v1/models'), headers: { authorization: `Bearer ${secret}` } };
    case 'openai-compatible': return { url: at('', '/models'), headers: { authorization: `Bearer ${secret}` } };
  }
}

export const connections = ({ fetch }: Outside): Handlers => ({
  'connection.save'(s, { kind, label, secret, baseUrl }, by) {
    if (kind === 'openai-compatible' && !baseUrl) throw new Refused(422, 'Enter the address of the model server, for example http://localhost:11434/v1.');
    const name = label ?? LABELS[kind];
    // One key for each service, and one for each model server.
    const had = s.store.list('connection').find((c) => c.kind === kind && (kind !== 'openai-compatible' || c.baseUrl === baseUrl));
    const row = { kind, label: name, hint: secret.length >= 16 ? `…${secret.slice(-4)}` : '', baseUrl: baseUrl ?? null, ok: null, checkedAt: null, problem: null };
    const saved = s.store.tx(() => {
      const saved = s.store.commit({ type: 'connection.saved', text: `Saved the ${name} key`, actor: actor(by) }, (w) => (had ? w.set('connection', had, row) : w.add('connection', row)));
      s.vault.put(saved.id, secret);
      return saved;
    });
    s.engines.reload();
    s.supervisor.wake();
    return saved;
  },

  async 'connection.test'(s, { id }, by) {
    const before = s.store.must('connection', id), secret = s.vault.get(id);
    let problem: string | null = null;
    if (!secret) problem = 'The key is missing. Enter it again.';
    else try {
      const { url, headers } = question(before.kind, secret, before.baseUrl);
      // A redirect would carry the key somewhere else.
      const answer = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      await answer.body?.cancel();
      if (answer.status === 401 || answer.status === 403) problem = `${before.label} didn't accept this key.`;
      else if (!answer.ok && answer.status !== 429) problem = `${before.label} answered with an error (${answer.status}). Try again in a while.`;
    } catch { problem = `Couldn't reach ${before.label}. Check the connection${before.baseUrl ? ' and the address' : ''}.`; }
    return s.store.commit({ type: 'connection.checked', text: problem ?? `The ${before.label} key works`, actor: actor(by) },
      (w) => w.set('connection', s.store.must('connection', id), { ok: !problem, problem, checkedAt: s.store.now().toISOString() }));
  },

  'connection.remove'(s, { id }, by) {
    const had = s.store.must('connection', id);
    s.store.commit({ type: 'connection.removed', text: `Removed the ${had.label} key`, actor: actor(by) }, (w) => { w.remove('connection', id); s.vault.remove(id); });
    s.engines.reload();
    return null;
  },
});
