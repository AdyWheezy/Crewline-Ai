import type { Project } from '@crewline/protocol';
import { IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { act } from '../../state/act.ts';
import { toast } from '../../state/toast.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { FIELD } from '../../ui/TextField.tsx';
import { cx } from '../../lib/cx.ts';
import { Edit, Item, Items, lines } from '../settings/parts.tsx';

/** What every agent is told about this project before it starts. */
export function Knows({ project: p }: { project: Project }) {
  const can = useCan('admin');
  return (
    <Items label="What agents know">
      <Edit label="Instructions" about="How you want work done here. Agents also read an AGENTS.md in the repository." rows={6} value={p.instructions} max={8000} disabled={!can} placeholder="Keep public functions documented. Never change the database by hand." onSave={(instructions) => act('project.update', { id: p.id, instructions }, { quiet: true })} />
      <Notes project={p} />
      <Edit label="Test files" about="Crewline tells you when existing tests are changed. This is how it finds them." rows={3} mono disabled={!can} value={p.testPaths.join('\n')} placeholder="**/*.test.*" check={(t) => (lines(t).length > 50 ? 'Use at most 50 paths.' : null)} hint="One on each line. Leave it empty to use the usual names." onSave={(t) => act('project.update', { id: p.id, testPaths: lines(t) }, { quiet: true })} />
      <Edit label="Files that clash easily" about="Tasks that touch the same one run one after the other." rows={3} mono disabled={!can} value={p.exclusivePaths.join('\n')} placeholder="package-lock.json" check={(t) => (lines(t).length > 50 ? 'Use at most 50 paths.' : null)} hint="One on each line, such as lockfiles and database changes." onSave={(t) => act('project.update', { id: p.id, exclusivePaths: lines(t) }, { quiet: true })} />
    </Items>
  );
}

function Notes({ project: p }: { project: Project }) {
  const can = useCan('admin'), [text, setText] = useState(''), full = p.notes.length >= 40;
  const save = (notes: string[]) => act('project.update', { id: p.id, notes }, { guess: [{ table: 'project', id: p.id, patch: { notes } }] });
  const add = async (): Promise<void> => {
    const note = text.trim();
    if (!note) return;
    if (p.notes.includes(note)) { setText(''); return; }
    if ((await save([...p.notes, note])).ok) setText('');
  };
  const drop = (note: string): void => { const before = p.notes; void save(before.filter((n) => n !== note)).then((r) => { if (r.ok) toast('Forgotten', { undo: () => void save(before) }); }); };
  return (
    <Item label="What the crew learned" about="Short facts from earlier work, given to every agent. Take out what is wrong.">
      {p.notes.length ? <ul className="-mt-1.5">{p.notes.map((n) => <li key={n} className="flex items-start gap-2 border-b py-1.5"><span className="min-w-0 flex-1 py-1">{n}</span>{can && <IconButton size="sm" label="Forget this" onClick={() => drop(n)}><IconX size={14} /></IconButton>}</li>)}</ul> : <EmptyLine className="pt-0">Nothing yet. It grows as work is merged, or add something yourself.</EmptyLine>}
      {can && !full && <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}><input aria-label="Add a fact" placeholder="Dates are stored in UTC." value={text} maxLength={500} onChange={(e) => setText(e.target.value)} className={cx(FIELD, 'h-9 min-w-0 flex-1 pointer-coarse:h-11')} /><Button type="submit" disabled={!text.trim()}>Add</Button></form>}
      {full && <p className="mt-2 text-small text-ink-3">That is as many as agents can use. Take one out to add another.</p>}
    </Item>
  );
}
