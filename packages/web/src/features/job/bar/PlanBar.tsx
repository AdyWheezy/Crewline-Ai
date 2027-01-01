import type { Decision } from '@crewline/protocol';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { count } from '../../../lib/time.ts';
import { act } from '../../../state/act.ts';
import { app } from '../../../state/store.ts';
import { toast } from '../../../state/toast.ts';
import { useKeys } from '../../../state/ui.ts';
import { Button } from '../../../ui/Button.tsx';
import { problemOf, setPlanDraft, toCommand, usePlanDraft } from '../plan/draft.ts';
import { useView } from '../view.ts';
import { useAsking } from '../changes/notes.ts';
import { useAnswer, wasMeantForTheLast } from './answer.ts';
import { AskForChanges } from './AskForChanges.tsx';
import { Frame } from './Frame.tsx';
import { More } from './More.tsx';
import { Others } from './Others.tsx';

/** Start the work, with your own changes to the plan if you made any. */
export function PlanBar({ d }: { d: Decision }) {
  const { job, tab, go } = useView(), plan = usePlanDraft(job), { busy, answer } = useAnswer(d), [asking, setAsking] = useAsking(d.id), [saving, setSaving] = useState(false);
  useKeys({ r: () => setAsking(true) }, { on: !asking });
  const away = tab !== 'plan', since = useRef(0);
  // “Read the plan” becomes “Start” in the same place, and a double click must not do both.
  useEffect(() => { since.current = Date.now(); }, [away]);
  if (asking) return <AskForChanges d={d} onClose={() => setAsking(false)} />;
  const tasks = plan?.draft.tasks ?? [], problem = plan?.changed ? problemOf(plan.draft) : null, first = tasks.filter((t) => !t.dependsOn.length).length;

  const start = async (e: MouseEvent): Promise<void> => {
    if (wasMeantForTheLast(e.nativeEvent, since.current)) return;
    if (!plan?.changed) { await answer('start'); return; }
    setSaving(true);
    const saved = await act('job.editPlan', toCommand(job.id, plan.draft));
    if (saved.ok) {
      setPlanDraft(job.id, null);
      // The question is asked anew about the changed plan, so the answer has to wait for it to get here.
      const now = await questionFor(job.id, saved.value.plan?.version ?? 0);
      if (now) await act('decision.answer', { id: now.id, version: now.version, option: 'start' }); else toast('Your changes are saved. Press Start once more.');
    }
    setSaving(false);
  };
  const about = away ? 'Have a look at the plan first. You can change it.' : tasks.length === 1 ? 'Work starts right away. You still decide about the merge if it needs you.' : first === tasks.length ? 'They all start right away.' : `${first === 1 ? 'The first starts' : `${first} of them start`} right away, the others when what they wait for is merged.`;
  return (
    <Frame you label="Decide" title={plan?.changed ? 'Start with your changes?' : tasks.length === 1 ? 'Start this?' : `Start these ${count(tasks.length, 'task')}?`} about={<>{problem ?? about}<Others /></>} actions={<>
      <More d={d} onDrop={() => void answer('drop')} />
      {plan?.changed ? <Button onClick={() => setPlanDraft(job.id, null)}>Undo my changes</Button> : <Button aria-keyshortcuts="r" onClick={() => setAsking(true)}>Ask for changes</Button>}
      {away ? <Button look="main" onClick={() => go('plan')}>Read the plan</Button> : <Button look="main" busy={busy || saving} why={problem} onClick={(e) => void start(e)}>{plan?.changed ? 'Save and start' : 'Start'}</Button>}
    </>} />
  );
}

/** Waits for the open question that belongs to this version of the plan. */
function questionFor(jobId: string, version: number): Promise<Decision | null> {
  const find = (): Decision | undefined => Object.values(app.getState().truth.decision).find((d) => d.jobId === jobId && d.kind === 'plan' && d.status === 'open' && d.payload?.planVersion === version);
  return new Promise((resolve) => {
    const here = find();
    if (here) { resolve(here); return; }
    const end = (d: Decision | null): void => { off(); clearTimeout(late); resolve(d); };
    const off = app.subscribe(() => { const d = find(); if (d) end(d); }), late = setTimeout(() => end(null), 5000);
  });
}
