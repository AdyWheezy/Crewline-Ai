import type { Project } from '@crewline/protocol';
import { IconPlus } from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { cx } from '../../lib/cx.ts';
import { list } from '../../lib/format.ts';
import { act } from '../../state/act.ts';
import { Button } from '../../ui/Button.tsx';
import { Problem } from '../../ui/Quiet.tsx';
import { FIELD, TextField } from '../../ui/TextField.tsx';
import { Head } from './Head.tsx';
import { approved, withSetup, type Draft } from './steps.ts';

/** What Crewline found, and the exact commands it would run. Nothing has run yet, and only what is ticked ever will. */
export function ApproveChecks({ draft: d, onChange, onBack, onAdded }: { draft: Draft; onChange: (d: Draft) => void; onBack: () => void; onAdded: (p: Project) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<{ field: string | null; text: string } | null>(null), send = approved(d), none = !send.checks.length;
  const set = (i: number, patch: Partial<Draft['checks'][number]>): void => onChange({ ...d, checks: d.checks.map((c, n) => (n === i ? { ...c, ...patch } : c)) });
  const add = async (): Promise<void> => {
    if (!d.name.trim()) return setError({ field: 'name', text: 'Give it a name.' });
    setBusy(true); setError(null);
    const r = await act('project.create', { name: d.name.trim(), source: d.source, ...(d.found.defaultBranch ? { defaultBranch: d.found.defaultBranch } : {}), ...send }, { quiet: true });
    setBusy(false);
    if (r.ok) onAdded(r.value); else setError({ field: r.error.field, text: r.error.message });
  };
  return (
    <>
      <Head title={d.checks.length ? 'How do we know that work is good?' : 'No checks were found'}>{d.checks.length ? 'Crewline runs these commands itself after every change. Nothing has run yet, and it only runs what you approve.' : 'A check is a command that shows whether work is good, such as your tests. Without one, every merge waits for you.'}</Head>
      <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className="max-w-xl"><TextField label="Project name" value={d.name} maxLength={80} autoComplete="off" onChange={(e) => onChange({ ...d, name: e.target.value })} error={error?.field === 'name' ? error.text : null} hint={<><code>{d.source}</code>{d.found.defaultBranch && <>, branch <code>{d.found.defaultBranch}</code></>}</>} /></div>
        {d.found.dirty && <Note>This folder has changes that aren't committed. Agents start from your last commit, so they won't see those.</Note>}
        {d.found.agentConfig.length > 0 && <Note>This repository brings its own settings for coding agents: {list(d.found.agentConfig)}. Some engines load these. If the code isn't yours, read them first.</Note>}
        <ul aria-label="Commands to approve" className="mt-6 border-b">
          <Line on={d.setupOn} onToggle={(setupOn) => onChange({ ...d, setupOn })} name="Setup" why={d.found.setup ? 'Runs first, in every clean copy' : 'Runs first, in every clean copy. Leave it empty if nothing has to be installed'} command={d.setup} example="npm ci" onCommand={(setup) => onChange(withSetup(d, setup))} />
          {d.checks.map((c, i) => <Line key={i} on={c.on} onToggle={(on) => set(i, { on })} name={c.name} why={c.why} command={c.command} onCommand={(command) => set(i, { command })} />)}
        </ul>
        <Button size="sm" look="quiet" className="mt-2 -ml-2.5" icon={<IconPlus size={14} />} onClick={() => onChange({ ...d, checks: [...d.checks, { name: d.checks.length ? 'Check' : 'Tests', command: '', why: 'Must pass before anything merges', on: true }] })}>Add a command</Button>
        {error && error.field !== 'name' && <Problem>{error.text}</Problem>}
        {none && d.checks.length > 0 && <p className="mt-3 text-ink-2">Without a check, every merge waits for you.</p>}
        <div className="mt-5 flex flex-wrap gap-2"><Button type="submit" look="main" busy={busy}>{none ? 'Add the project without checks' : 'Approve and add the project'}</Button><Button look="quiet" onClick={onBack}>Back</Button></div>
        {busy && <p role="status" className="mt-2 text-small text-ink-3">Making a copy. A large repository can take a minute.</p>}
      </form>
    </>
  );
}
const Note = ({ children }: { children: ReactNode }) => <p className="mt-4 max-w-xl border-l-2 border-line-strong pl-3 text-ink-2">{children}</p>;

function Line({ on, onToggle, name, why, command, onCommand, example = 'npm test' }: { example?: string; on: boolean; onToggle: (on: boolean) => void; name: string; why: string; command: string; onCommand: (c: string) => void }) {
  return (
    <li className="grid items-center gap-x-6 gap-y-2 border-t py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <label className="flex items-start gap-3 pointer-coarse:min-h-11 pointer-coarse:items-center"><input type="checkbox" checked={on} onChange={(e) => onToggle(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-act" /><span><span className="font-mid">{name}</span><span className="block text-small text-ink-3">{why}</span></span></label>
      <input aria-label={`Command for ${name}`} value={command} maxLength={500} spellCheck={false} autoCapitalize="off" autoComplete="off" placeholder={example} onChange={(e) => onCommand(e.target.value)} className={cx(FIELD, 'h-9 font-mono text-code pointer-coarse:h-11', !on && 'opacity-60')} />
    </li>
  );
}
