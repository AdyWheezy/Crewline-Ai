import { useState } from 'react';
import { useApp } from '../../../state/hooks.ts';
import { decisionLine } from '../../../state/say.ts';
import { useKeys } from '../../../state/ui.ts';
import { useView } from '../view.ts';
import { AnswerBar } from './AnswerBar.tsx';
import { Frame } from './Frame.tsx';
import { LandBar } from './LandBar.tsx';
import { PlanBar } from './PlanBar.tsx';
import { StateBar } from './StateBar.tsx';

/** Always in the same place, and about one thing at a time. What arrives while somebody reads is also said to a screen reader. */
export function Bar() {
  const { focus } = useView(), d = focus.decision, line = useApp((s) => (d ? decisionLine(s.data, d) : '')), [first] = useState(d?.id);
  useKeys({
    // The buttons are after everything there is to read, which is a long way with the tab key. A merge has its own way to them.
    m: () => {
      if (!d || d.kind === 'land') return false;
      const choices = [...document.querySelectorAll<HTMLElement>('[data-decide] button:not([data-small]):not(:disabled)')];
      (choices.find((x) => x.dataset.look === 'main') ?? choices[0])?.focus();
    },
  });
  return <><p role="status" className="sr-only">{d && d.id !== first ? `Needs you: ${line}` : ''}</p><Now /></>;
}
function Now() {
  const { focus, can, job } = useView(), d = focus.decision, line = useApp((s) => (d ? decisionLine(s.data, d) : '')), owner = useApp((s) => s.data.member[job.ownerId]?.name);
  if (!d) return <StateBar key={focus.task?.id} />;
  if (!can) return <Frame label="Waiting" title={line} about={`This waits for ${owner ?? 'someone'}, or anyone else who may decide.`} />;
  if (d.kind === 'land') return <LandBar key={d.id} d={d} />;
  if (d.kind === 'plan') return <PlanBar key={d.id} d={d} />;
  return <AnswerBar key={d.id} d={d} />;
}
