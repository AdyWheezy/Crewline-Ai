import type { Decision } from '@crewline/protocol';
import { IconDots } from '@tabler/icons-react';
import { useState } from 'react';
import { useNow } from '../../../lib/clock.ts';
import { act } from '../../../state/act.ts';
import { isAside } from '../../../state/select.ts';
import { Menu, MenuItem, MenuLabel, MenuLine } from '../../../ui/Menu.tsx';
import { setAside } from '../../now/DecisionRow.tsx';
import { TakeOver } from './TakeOver.tsx';

/** What is left once the main choices have their own buttons. */
export function More({ d, onDrop, take }: { d: Decision; onDrop?: () => void; take?: boolean }) {
  const [taking, setTaking] = useState(false), aside = useNow((now) => isAside(d, now)), drop = d.options.find((o) => o.id === 'drop');
  return (
    <>
      <Menu side="top" align="end" trigger={<button type="button" data-small="" aria-label="More choices" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-line-strong text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:size-11"><IconDots size={18} /></button>}>
        {take && <><MenuItem onClick={() => setTaking(true)} hint="The commands to open it on your computer">Take over</MenuItem><MenuLine /></>}
        {aside ? <MenuItem onClick={() => void act('decision.snooze', { id: d.id, until: new Date().toISOString() })}>Bring it back to Needs you</MenuItem> : <>
          <MenuLabel>Set aside</MenuLabel>
          <MenuItem onClick={() => void setAside(d.id, null, 'Set aside until it changes')}>Until it changes</MenuItem>
          <MenuItem onClick={() => void setAside(d.id, new Date(Date.now() + 3_600_000).toISOString(), 'Set aside for an hour')}>For an hour</MenuItem>
        </>}
        {drop && onDrop && <><MenuLine /><MenuItem danger hint={drop.hint} onClick={onDrop}>{drop.label}</MenuItem></>}
      </Menu>
      {taking && d.taskId && <TakeOver taskId={d.taskId} onClose={() => setTaking(false)} />}
    </>
  );
}
