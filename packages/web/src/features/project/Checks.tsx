import type { CheckDef, Decision, Project } from '@crewline/protocol';
import { IconDots, IconPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { toast } from '../../state/toast.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { confirm } from '../../ui/confirm.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { Menu, MenuItem } from '../../ui/Menu.tsx';
import { Section } from '../../ui/Page.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { StateMark } from '../../ui/StateMark.tsx';
import { Edit } from '../settings/parts.tsx';
import { CheckEditor } from './CheckEditor.tsx';

/** The commands that prove work. A suggested one is only words until somebody has read its command and approved it. */
export function Checks({ project: p }: { project: Project }) {
  const can = useCan('admin'), [editing, setEditing] = useState<CheckDef | 'new' | null>(null), proven = p.checks.some((c) => c.required && c.approvedBy);
  return (
    <>
      <Section title="Checks" about="Crewline runs these itself, in a clean copy of the work. An agent saying that it works doesn't count." actions={can && <Button size="sm" icon={<IconPlus size={14} />} onClick={() => setEditing('new')}>Add a check</Button>}>
        {!proven && <p className="mb-3 flex max-w-[66ch] items-start gap-2"><StateMark mark="fail" className="mt-1" /><span>Nothing here can show that work is good yet, so every merge waits for you. {p.checks.length ? 'Approve a check and let it be required.' : 'Add the command that runs your tests.'}</span></p>}
        {p.checks.length ? <ul aria-label="Checks" className="border-b">{p.checks.toSorted((a, b) => Number(!!a.approvedBy) - Number(!!b.approvedBy)).map((c) => <CheckRow key={c.id} project={p} check={c} onEdit={() => setEditing(c)} />)}</ul> : <EmptyLine>No checks yet.</EmptyLine>}
      </Section>
      <Section title="Before the checks" className="mt-8">
        <Edit label="Setup command" about="Runs once in each clean copy, before the checks. Usually this installs what the project needs." mono value={p.setup?.command ?? ''} placeholder="npm ci" max={500} disabled={!can}
          hint={p.setup && !p.setup.approvedBy ? 'This was suggested, and nobody has approved it. It does not run yet.' : 'Saving it approves it. Leave it empty if there is nothing to set up.'}
          onSave={(command) => act('project.update', { id: p.id, setup: command ? { command, timeoutSec: p.setup?.timeoutSec ?? 600 } : null }, { quiet: true })} />
        {p.setup && !p.setup.approvedBy && can && <Button size="sm" look="you" onClick={() => void act('project.update', { id: p.id, setup: { command: p.setup!.command, timeoutSec: p.setup!.timeoutSec } })}>Approve this command</Button>}
      </Section>
      {editing && <CheckEditor project={p} check={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

const minutes = (sec: number): string => (sec < 60 ? `${sec} seconds` : `${Math.round(sec / 6) / 10} ${sec === 60 ? 'minute' : 'minutes'}`);
function CheckRow({ project, check: c, onEdit }: { project: Project; check: CheckDef; onEdit: () => void }) {
  const can = useCan('admin'), waiting = !c.approvedBy, decisions = useApp((s) => s.data.decision), who = useApp((s) => (c.approvedBy ? s.data.member[c.approvedBy]?.name : null)), team = useApp((s) => s.edition === 'team');
  // The same question may also wait in Now. Answering it there and approving it here are one act.
  const asked = Object.values(decisions).find((d: Decision) => d.status === 'open' && d.kind === 'check' && d.payload?.checkId === c.id && d.options.some((o) => o.id === 'approve'));
  const save = (patch: Partial<CheckDef> = {}) => act('project.setCheck', { projectId: project.id, checkId: c.id, name: c.name, command: c.command, required: c.required, timeoutSec: c.timeoutSec, ...patch });
  const approve = async (): Promise<void> => {
    const r = asked ? await act('decision.answer', { id: asked.id, version: asked.version, option: 'approve' }) : await save();
    if (r.ok) toast(`${c.name} is approved`);
  };
  const remove = async (): Promise<void> => {
    if (await confirm({ title: `Remove ${c.name}?`, about: c.required && c.approvedBy ? 'Work will merge without it.' : 'You can add it again later.', yes: 'Remove', danger: true })) void act('project.removeCheck', { projectId: project.id, checkId: c.id });
  };
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p className="flex flex-wrap items-baseline gap-x-3"><span className="font-mid">{c.name}</span><code className="text-ink-2">{c.command}</code></p>
        <p className="text-small text-ink-3">{waiting ? 'Suggested from your files. It runs only after you approve this command.' : `${c.required ? 'Must pass before merging' : 'Only informs'}. Stops after ${minutes(c.timeoutSec)}${team && who ? `. Approved by ${who}` : ''}`}</p>
      </div>
      {can && <span className="flex items-center gap-1">
        {waiting && <Button size="sm" look="you" onClick={() => void approve()}>Approve</Button>}
        <Menu align="end" trigger={<IconButton size="sm" label={`More about ${c.name}`}><IconDots size={16} /></IconButton>}>
          <MenuItem onClick={onEdit}>Change</MenuItem>
          {!waiting && <MenuItem onClick={() => void save({ required: !c.required })} hint={c.required ? 'Work can then merge while it fails' : 'Nothing merges while it fails'}>{c.required ? 'Let it only inform' : 'Make it required'}</MenuItem>}
          <MenuItem danger onClick={() => void remove()}>Remove</MenuItem>
        </Menu>
      </span>}
    </li>
  );
}
