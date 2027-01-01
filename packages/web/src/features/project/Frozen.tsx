import type { Project } from '@crewline/protocol';
import { useState } from 'react';
import { Link } from 'wouter';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { toast } from '../../state/toast.ts';
import { useCan, useWhyNot } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { confirm } from '../../ui/confirm.ts';
import { StateMark } from '../../ui/StateMark.tsx';

const SAID: Record<string, string> = { fix: 'A fix is on its way', revert: 'The last merge is being undone', unfreeze: 'Merging starts again' };
/** Nothing merges, why, and every way out. The same question waits in Now, so an answer here settles both. */
export function Frozen({ project: p }: { project: Project }) {
  const d = useApp((s) => Object.values(s.data.decision).find((x) => x.kind === 'frozen' && x.projectId === p.id && x.status === 'open')), can = useCan('member'), admin = useCan('admin'), whyNot = useWhyNot(), [busy, setBusy] = useState(false);
  const works = async (): Promise<boolean> => confirm({ title: `Does ${p.defaultBranch} work again?`, about: 'Merging starts again at once. If it is still broken, the next merge will stop it again.', yes: 'It works again' });
  const answer = async (option: string): Promise<void> => {
    if (option === 'unfreeze' && !(await works())) return;
    setBusy(true);
    const r = d ? await act('decision.answer', { id: d.id, version: d.version, option }) : await act('project.unfreeze', { id: p.id });
    setBusy(false);
    if (r.ok) toast(SAID[option] ?? 'Done');
  };
  return (
    <section aria-label="Merging is stopped" className="mb-6 border-y-2 border-you bg-you-wash px-4 py-3.5">
      <h2 className="flex items-center gap-2 font-strong"><StateMark mark="you" />Merging is stopped</h2>
      <p className="mt-1 max-w-[66ch]">{p.frozenReason} Agents carry on, and what they finish waits.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {d ? can && d.options.map((o) => <Button key={o.id} size="sm" look={o.id === d.suggested ? 'main' : 'plain'} busy={busy} why={whyNot(d, o.id)} onClick={() => void answer(o.id)}>{o.label}</Button>)
          : admin ? <Button size="sm" look="main" busy={busy} onClick={() => void answer('unfreeze')}>It works again</Button> : <span className="text-small text-ink-2">An admin can start it again.</span>}
        <Link href={to.history('merged', { project: p.id })} className="self-center px-2 text-small underline underline-offset-2">See what merged last</Link>
      </div>
    </section>
  );
}
