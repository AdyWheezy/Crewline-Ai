import { useState } from 'react';
import { ApiError, call, sayError } from '../../lib/api.ts';
import { useApp } from '../../state/hooks.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { KeyForm } from '../settings/KeyForm.tsx';
import { FolderPicker } from './FolderPicker.tsx';
import { Head } from './Head.tsx';
import { draftOf, isAddress, type Draft } from './steps.ts';

/** Explorer copies a path with quotes around it. */
const tidy = (source: string): string => source.trim().replace(/^"(.*)"$/, '$1');
/** A folder or an address. Looking at it changes nothing and runs nothing. */
export function PickProject({ start, onFound }: { start: string; onFound: (d: Draft) => void }) {
  const owner = useCan('owner'), hasKey = useApp((s) => Object.values(s.data.connection).some((c) => c.kind === 'github' && c.ok !== false));
  const [source, setSource] = useState(start), [picking, setPicking] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const look = async (at = source): Promise<void> => {
    const clean = tidy(at);
    if (!clean) return setError('Choose a folder, or paste an address.');
    setBusy(true); setError(null);
    try {
      const found = await call('project.inspect', { source: clean });
      if (found.ok) onFound(draftOf(clean, found)); else setError(found.problem ?? "Crewline can't use that repository.");
    } catch (e) { setError(`${sayError(e)}${e instanceof ApiError && e.code === 'not-found' ? ` Check how it is written${owner ? ', or choose a folder' : ''}.` : ''}`); } finally { setBusy(false); }
  };
  const locked = !!error && !hasKey && owner && /^https:\/\/([\w-]+@)?github\.com\//i.test(source.trim());
  return (
    <>
      <Head title="Which project?">Any Git repository: a folder where Crewline runs, or an address to copy it from.</Head>
      <form className="max-w-xl" onSubmit={(e) => { e.preventDefault(); void look(); }}>
        <TextField label="Folder or address" value={source} mono spellCheck={false} autoComplete="off" autoCapitalize="off" autoFocus onChange={(e) => { setSource(e.target.value); setError(null); }} error={error} placeholder="https://github.com/you/project" hint={isAddress(source) ? 'Crewline makes its own copy, and pushes finished work back.' : 'Agents work in their own copies. Your folder only changes when something merges.'} />
        <div className="mt-4 flex flex-wrap gap-2"><Button type="submit" look="main" busy={busy}>Look at it</Button>{owner && <Button onClick={() => setPicking(true)}>Choose a folder</Button>}</div>
      </form>
      {locked && <div className="mt-6 max-w-xl border-t pt-4"><h2 className="font-mid">Is it private?</h2><p className="mt-1 mb-2 text-ink-2">Then Crewline needs a GitHub key to reach it.</p><KeyForm kind="github" onDone={() => void look()} /></div>}
      {picking && <FolderPicker start={isAddress(source) ? undefined : tidy(source)} onClose={() => setPicking(false)} onPick={(path) => { setPicking(false); setSource(path); void look(path); }} />}
    </>
  );
}
