import type { Member } from '@crewline/protocol';
import { useState } from 'react';
import { act } from '../../../state/act.ts';
import { Button } from '../../../ui/Button.tsx';
import { Dialog } from '../../../ui/Dialog.tsx';
import { Problem } from '../../../ui/Quiet.tsx';
import { TextField } from '../../../ui/TextField.tsx';
import { Options } from '../parts.tsx';
import { LinkDialog, type OneLink } from './LinkDialog.tsx';
import { given, ROLES } from './roles.ts';

export function Invite({ me, onClose }: { me: Member; onClose: () => void }) {
  const [role, setRole] = useState<'admin' | 'member' | 'viewer'>('member'), [label, setLabel] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [link, setLink] = useState<OneLink | null>(null);
  const make = async (): Promise<void> => {
    setBusy(true); setError(null);
    const r = await act('member.invite', { role, label: label.trim() }, { quiet: true });
    setBusy(false);
    if (r.ok) setLink({ ...r.value, title: label.trim() ? `A link for ${label.trim()}` : 'Your invite link', about: `Whoever opens it joins as ${role === 'admin' ? 'an' : 'a'} ${role}, and chooses a name and password. It works once.` }); else setError(r.error.message);
  };
  if (link) return <LinkDialog link={link} onClose={onClose} />;
  return (
    <Dialog open onClose={onClose} title="Invite someone" about="You get a link to send them. Crewline doesn't send any email." footer={<><Button look="quiet" onClick={onClose}>Cancel</Button><Button look="main" busy={busy} onClick={() => void make()}>Make the link</Button></>}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void make(); }}>
        <Options label="Role" value={role} onChange={setRole} choices={given(me.role).map((r) => ({ value: r, label: ROLES[r].name, hint: ROLES[r].about }))} />
        <TextField label="Who is it for?" value={label} maxLength={60} autoComplete="off" onChange={(e) => setLabel(e.target.value)} hint="Only a reminder for you. You can leave it empty." />
        {error && <Problem>{error}</Problem>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
