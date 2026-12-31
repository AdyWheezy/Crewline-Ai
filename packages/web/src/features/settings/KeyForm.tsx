import { useState } from 'react';
import { toast } from '../../state/toast.ts';
import { Button } from '../../ui/Button.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { KEYS, saveKey, wrongKey, type KeyKind } from './keys.ts';
import { Out } from './parts.tsx';

/** Takes one key, stores it and tries it. It is never put back on the screen. */
export function KeyForm({ kind, onDone, onCancel, replace }: { kind: KeyKind; onDone: () => void; onCancel?: () => void; replace?: boolean }) {
  const [secret, setSecret] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), about = KEYS[kind];
  const save = async (): Promise<void> => {
    const wrong = wrongKey(kind, secret);
    if (wrong) return setError(wrong);
    setBusy(true); setError(null);
    const r = await saveKey(kind, secret);
    setBusy(false);
    if (!r.ok) return setError(r.error.message);
    if (r.value.problem) return setError(r.value.problem);
    setSecret('');
    toast(`The ${about.name} key works`);
    onDone();
  };
  return (
    <form className="flex max-w-xl flex-col gap-3 py-1" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="text-small text-ink-2">{about.how} {about.where && <Out href={about.where}>Open that page</Out>}</p>
      <TextField label={replace ? `New ${about.name} key` : `${about.name} key`} type="password" autoComplete="off" spellCheck={false} mono autoFocus value={secret} error={error} onChange={(e) => { setSecret(e.target.value); setError(null); }} hint="Stored encrypted on the server. After this, only its last four characters are shown." />
      <div className="flex gap-2"><Button type="submit" look="main" size="sm" busy={busy}>Save and test</Button>{onCancel && <Button size="sm" look="quiet" onClick={onCancel}>Cancel</Button>}</div>
    </form>
  );
}
