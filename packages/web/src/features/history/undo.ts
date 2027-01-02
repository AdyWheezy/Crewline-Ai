import type { Landing } from '@crewline/protocol';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { toast } from '../../state/toast.ts';
import { confirm } from '../../ui/confirm.ts';

/** Undoes one merge, after asking. A job can have several, so what it says always names the one. */
export function useUndo(l: Landing | undefined, title: string, others = 0): { busy: boolean; undo: () => Promise<void> } {
  const [busy, setBusy] = useState(false), [, go] = useLocation();
  const undo = async (): Promise<void> => {
    const rest = others ? ` The ${others === 1 ? 'other task' : `${others} other tasks`} of this job ${others === 1 ? 'stays' : 'stay'} merged.` : '';
    if (!l || !(await confirm({ title: `Undo “${title}”?`, about: `Crewline makes the opposite change, runs the checks, and merges that into ${l.target}. Nothing is erased from the history.${rest}`, yes: 'Undo it' }))) return;
    setBusy(true);
    const r = await act('landing.revert', { landingId: l.id });
    setBusy(false);
    if (r.ok) toast(`Undoing “${title}”`, { action: { label: 'Open it', run: () => go(to.job(r.value.id)) } });
  };
  return { busy, undo };
}
