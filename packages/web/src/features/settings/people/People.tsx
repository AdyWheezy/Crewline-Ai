import type { Member, Role } from '@crewline/protocol';
import { IconDots } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { count } from '../../../lib/time.ts';
import { act } from '../../../state/act.ts';
import { useApp, useAsk } from '../../../state/hooks.ts';
import { toast } from '../../../state/toast.ts';
import { useCan } from '../../../state/ui.ts';
import { Button } from '../../../ui/Button.tsx';
import { confirm } from '../../../ui/confirm.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Menu, MenuChoices, MenuItem, MenuLabel, MenuLine } from '../../../ui/Menu.tsx';
import { Section } from '../../../ui/Page.tsx';
import { RelativeTime } from '../../../ui/RelativeTime.tsx';
import { Invite } from './Invite.tsx';
import { LinkDialog, type OneLink } from './LinkDialog.tsx';
import { given, RANK, ROLES } from './roles.ts';

/** Who can sign in here, and what each may do. Only on a server that a team shares. */
export default function People() {
  const members = useApp((s) => s.data.member), me = useApp((s) => s.me)!, can = useCan('admin'), [inviting, setInviting] = useState(false), [link, setLink] = useState<OneLink | null>(null);
  const all = Object.values(members).sort((a, b) => RANK[b.role] - RANK[a.role] || a.name.localeCompare(b.name)), here = all.filter((m) => !m.disabledAt), gone = all.filter((m) => m.disabledAt);
  const row = (m: Member) => <PersonRow key={m.id} member={m} me={me} onLink={setLink} />;
  return (
    <>
      <Section title="People" count={here.length} actions={can && <Button size="sm" onClick={() => setInviting(true)}>Invite someone</Button>}><ul className="border-b">{here.map(row)}</ul></Section>
      {can && <OpenInvites me={me} making={inviting} />}
      {can && gone.length > 0 && <Section title="Removed" count={gone.length}><ul className="border-b">{gone.map(row)}</ul></Section>}
      <Section title="What each role may do"><dl className="border-b">{(['owner', 'admin', 'member', 'viewer'] as const).map((r) => <div key={r} className="grid gap-x-8 border-t py-2 sm:grid-cols-[8rem_1fr]"><dt className="font-mid">{ROLES[r].name}</dt><dd className="text-ink-2">{ROLES[r].about}</dd></div>)}</dl></Section>
      {inviting && <Invite me={me} onClose={() => setInviting(false)} />}
      {link && <LinkDialog link={link} onClose={() => setLink(null)} />}
    </>
  );
}

const until = (at: string): string => { const days = Math.round((Date.parse(at) - Date.now()) / 86_400_000); return days < 1 ? 'within a day' : `in ${count(days, 'day')}`; };

/** Invites that still work. Nothing tells the page when one is used, so it asks again when somebody joins or an invite was made. */
function OpenInvites({ me, making }: { me: Member; making: boolean }) {
  const members = useApp((s) => s.data.member), asked = useAsk('member.invites', {}), { refetch } = asked, people = Object.keys(members).length, open = asked.data?.invites ?? [];
  useEffect(() => { if (!making) void refetch(); }, [making, people, refetch]);
  const cancel = async (id: string): Promise<void> => { const r = await act('member.cancelInvite', { id }); if (r.ok) toast('That invite no longer works'); void refetch(); };
  if (!open.length) return null;
  return (
    <Section title="Open invites" count={open.length}><ul className="border-b">{open.map((i) => (
      <li key={i.id} className="flex items-center gap-4 border-t py-2.5">
        <div className="min-w-0 flex-1"><p className="truncate font-mid">{i.label || 'No name given'}</p><p className="text-small text-ink-3">{members[i.by] ? `From ${members[i.by]!.name}. ` : ''}Ends {until(i.expiresAt)}</p></div>
        <span className="text-ink-2">{ROLES[i.role].name}</span>
        {RANK[i.role] <= RANK[me.role] && <Button size="sm" look="quiet" aria-label={`Cancel the invite for ${i.label || `${ROLES[i.role].name}`}`} onClick={() => void cancel(i.id)}>Cancel</Button>}
      </li>
    ))}</ul></Section>
  );
}

function PersonRow({ member: m, me, onLink }: { member: Member; me: Member; onLink: (l: OneLink) => void }) {
  // The server holds the same line: you can only change people below you, and nobody changes the owner.
  const below = RANK[me.role] >= RANK.admin && RANK[m.role] < RANK[me.role], first = m.name.split(' ')[0]!;
  const role = async (next: Role): Promise<void> => { if (next !== m.role && next !== 'owner') { const r = await act('member.setRole', { id: m.id, role: next }); if (r.ok) toast(`${first} is now ${next === 'admin' ? 'an' : 'a'} ${next}`); } };
  const remove = async (): Promise<void> => {
    if (!(await confirm({ title: `Remove ${m.name}?`, about: 'They are signed out at once. Their jobs and history stay, and you can let them back in.', yes: 'Remove', danger: true }))) return;
    const r = await act('member.disable', { id: m.id, disabled: true });
    if (r.ok) toast(`${first} is removed`, { undo: () => void act('member.disable', { id: m.id, disabled: false }) });
  };
  const newLink = async (): Promise<void> => { const r = await act('member.signInLink', { id: m.id }); if (r.ok) onLink({ ...r.value, title: `A sign-in link for ${first}`, about: `${first} opens it and chooses a new password. It works once.` }); };
  return (
    <li className="flex items-center gap-4 border-t py-2.5">
      <div className="min-w-0 flex-1"><p className="font-mid">{m.name}{m.id === me.id && <span className="font-normal text-ink-3"> (you)</span>}</p><p className="text-small text-ink-3">{m.email && <span className="max-sm:hidden">{m.email}. </span>}{m.lastSeenAt ? <>Here <RelativeTime at={m.lastSeenAt} as="ago" /></> : 'Never signed in'}</p></div>
      <span className="text-ink-2">{ROLES[m.role].name}</span>
      <span className="flex w-9 justify-end">{below && (m.disabledAt ? null : (
        <Menu align="end" trigger={<IconButton size="sm" label={`More about ${m.name}`}><IconDots size={16} /></IconButton>}>
          <MenuLabel>Role</MenuLabel><MenuChoices label="Role" value={m.role} onChange={(r) => void role(r)} choices={given(me.role).map((r) => ({ value: r as Role, label: ROLES[r].name, hint: ROLES[r].about }))} /><MenuLine />
          <MenuItem onClick={() => void newLink()} hint="For someone who can't sign in any more">Make a sign-in link</MenuItem><MenuItem danger onClick={() => void remove()}>Remove</MenuItem>
        </Menu>
      ))}</span>
      {below && m.disabledAt && <Button size="sm" onClick={() => void act('member.disable', { id: m.id, disabled: false })}>Let back in</Button>}
    </li>
  );
}
