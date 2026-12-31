import { IconDots } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { money, short, tokens, usageLine } from '../../lib/format.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { jobKey } from '../../state/say.ts';
import { toast } from '../../state/toast.ts';
import { confirm } from '../../ui/confirm.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { Menu, MenuItem, MenuLine } from '../../ui/Menu.tsx';
import { RelativeTime } from '../../ui/RelativeTime.tsx';
import { FIELD } from '../../ui/TextField.tsx';
import { cx } from '../../lib/cx.ts';
import { Budget } from './Budget.tsx';
import { TakeOver } from './bar/TakeOver.tsx';
import { useView } from './view.ts';
import { crewLine, personName } from './words.ts';

export function Header() {
  const { job, focus, can } = useView(), [open, setOpen] = useState<'name' | 'budget' | 'take' | null>(null);
  const key = useApp((s) => jobKey(s.data, job)), by = useApp((s) => personName(s.data, job.ownerId, s.me?.id)), who = useApp((s) => crewLine(s.data, job, focus.tasks));
  const over = job.state === 'done' || job.state === 'dropped', close = (): void => setOpen(null);
  const stop = async (): Promise<void> => {
    const merged = focus.tasks.some((t) => t.phase === 'done');
    if (await confirm({ title: 'Stop this job?', about: `The agents stop now, and nothing more is merged.${merged ? ' What is already merged stays.' : ''} The branches are kept for 14 days.`, yes: 'Stop the job', danger: true })) await act('job.drop', { id: job.id });
  };
  const pause = async (): Promise<void> => { const r = await act('job.pause', { id: job.id, paused: !job.paused }); if (r.ok) toast(r.value.paused ? 'Paused. The work so far is kept' : 'It carries on'); };
  return (
    <header className="px-8 pt-5 pb-3 max-sm:px-4 max-sm:pt-3">
      <div className="flex items-start gap-3">
        {open === 'name' ? <Rename onDone={close} /> : <h1 className="min-w-0 flex-1 text-title font-strong">{job.title}</h1>}
        <Menu align="end" trigger={<IconButton label="More about this job"><IconDots size={18} /></IconButton>}>
          {can && <MenuItem onClick={() => setOpen('name')}>Rename</MenuItem>}
          {can && !over && <MenuItem onClick={() => void pause()} hint={job.paused ? undefined : 'The agents stop, and carry on when you say so'}>{job.paused ? 'Carry on' : 'Pause the job'}</MenuItem>}
          {can && !over && <MenuItem onClick={() => setOpen('budget')}>Set a limit on what it may use</MenuItem>}
          {can && focus.task?.candidateId && <MenuItem onClick={() => setOpen('take')}>Open the work on your computer</MenuItem>}
          <MenuItem onClick={() => void navigator.clipboard?.writeText(location.origin + `/job/${job.id}`).then(() => toast('Link copied'))}>Copy a link to this job</MenuItem>
          {can && !over && <><MenuLine /><MenuItem danger onClick={() => void stop()}>Stop the job</MenuItem></>}
        </Menu>
      </div>
      <p className="mt-0.5 text-small text-ink-3">
        {key}, asked by {by} <RelativeTime at={job.createdAt} as="ago" />. {who && `${who}. `}
        <span className="max-sm:hidden">{focus.tasks.length === 1 && focus.task?.branch && <><code>{focus.task.branch}</code>{'\u2002'}</>}<Used /></span>
      </p>
      {open === 'budget' && <Budget onClose={close} />}
      {open === 'take' && focus.task && <TakeOver taskId={focus.task.id} onClose={close} />}
    </header>
  );
}

function Used() {
  const { job } = useView(), u = job.usage, all = tokens(u);
  if (!all) return null;
  const limit = job.budgetUsd !== null && u.costUsd !== null ? `${money(u.costUsd)} of ${money(job.budgetUsd)}` : job.budgetTokens !== null ? `${short(u.input + u.output)} of ${short(job.budgetTokens)} tokens` : null;
  return <span className="whitespace-nowrap" title={usageLine(u)}>{limit ? `Used ${limit}` : u.costUsd === null ? usageLine(u) : `${u.costBasis === 'client-estimate' ? 'About ' : ''}${money(u.costUsd)} so far`}</span>;
}

function Rename({ onDone }: { onDone: () => void }) {
  const { job } = useView(), [title, setTitle] = useState(job.title), box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.select(); }, []);
  const save = (): void => { onDone(); if (title.trim() && title.trim() !== job.title) void act('job.rename', { id: job.id, title: title.trim() }); };
  return (
    <form className="min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <input ref={box} autoFocus aria-label="Name of the job" value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onDone(); } }} className={cx(FIELD, '-my-1 -ml-3 h-9 w-full text-title! font-strong')} />
    </form>
  );
}
