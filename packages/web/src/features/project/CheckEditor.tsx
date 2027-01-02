import type { CheckDef, Project } from '@crewline/protocol';
import { useState } from 'react';
import { act } from '../../state/act.ts';
import { toast } from '../../state/toast.ts';
import { Button } from '../../ui/Button.tsx';
import { Dialog } from '../../ui/Dialog.tsx';
import { Problem } from '../../ui/Quiet.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';

/** Adds or changes a check. Saving is approving: the person has just read the exact command. */
export function CheckEditor({ project, check, onClose }: { project: Project; check: CheckDef | null; onClose: () => void }) {
  const [name, setName] = useState(check?.name ?? ''), [command, setCommand] = useState(check?.command ?? ''), [required, setRequired] = useState(check?.required ?? true), [minutes, setMinutes] = useState(String(Math.round((check?.timeoutSec ?? 600) / 6) / 10));
  const [busy, setBusy] = useState(false), [error, setError] = useState<{ field: string | null; text: string } | null>(null);
  const save = async (): Promise<void> => {
    const sec = Math.round(Number(minutes.replace(',', '.')) * 60);
    if (!name.trim()) return setError({ field: 'name', text: 'Give it a name.' });
    if (!command.trim()) return setError({ field: 'command', text: 'Enter the command to run.' });
    if (!(sec >= 5 && sec <= 3600)) return setError({ field: 'timeoutSec', text: 'Choose up to 60 minutes.' });
    setBusy(true); setError(null);
    const r = await act('project.setCheck', { projectId: project.id, checkId: check?.id, name: name.trim(), command: command.trim(), required, timeoutSec: sec }, { quiet: true });
    setBusy(false);
    if (!r.ok) return setError({ field: r.error.field ?? (/called/.test(r.error.message) ? 'name' : null), text: r.error.message });
    toast(`${name.trim()} is approved`);
    onClose();
  };
  const at = (field: string): string | null => (error?.field === field ? error.text : null);
  return (
    <Dialog open onClose={onClose} title={check ? `Change ${check.name}` : 'Add a check'} about="Crewline runs it in a clean copy of the work. It passes when the command ends without an error."
      footer={<><Button look="quiet" onClick={onClose}>Cancel</Button><Button look="main" busy={busy} onClick={() => void save()}>Save and approve</Button></>}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {error && !['name', 'command', 'timeoutSec'].includes(error.field ?? '') && <Problem>{error.text}</Problem>}
        <TextField label="Name" value={name} maxLength={60} autoFocus={!check} autoComplete="off" placeholder="Tests" onChange={(e) => setName(e.target.value)} error={at('name')} />
        <TextField label="Command" value={command} maxLength={500} mono spellCheck={false} autoComplete="off" autoCapitalize="off" placeholder="npm test" onChange={(e) => setCommand(e.target.value)} error={at('command')} hint={check?.approvedBy && command.trim() !== check.command ? 'Earlier results no longer count after this change.' : undefined} />
        <TextField label="Stop it after this many minutes" value={minutes} inputMode="decimal" className="max-w-60" onChange={(e) => setMinutes(e.target.value)} error={at('timeoutSec')} />
        <Switch on={required} onChange={setRequired} about="Nothing merges while it fails. Turn this off for one that only informs.">Must pass before merging</Switch>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
