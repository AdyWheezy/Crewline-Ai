import { useApp } from '../../../state/hooks.ts';
import { decisionLine } from '../../../state/say.ts';
import { useView } from '../view.ts';
import { AnswerBar } from './AnswerBar.tsx';
import { Frame } from './Frame.tsx';
import { LandBar } from './LandBar.tsx';
import { PlanBar } from './PlanBar.tsx';
import { StateBar } from './StateBar.tsx';

/** Always in the same place, and about one thing at a time. */
export function Bar() {
  const { focus, can, job } = useView(), d = focus.decision, line = useApp((s) => (d ? decisionLine(s.data, d) : '')), owner = useApp((s) => s.data.member[job.ownerId]?.name);
  if (!d) return <StateBar key={focus.task?.id} />;
  if (!can) return <Frame label="Waiting" title={line} about={`This waits for ${owner ?? 'someone'}, or anyone else who may decide.`} />;
  if (d.kind === 'land') return <LandBar key={d.id} d={d} />;
  if (d.kind === 'plan') return <PlanBar key={d.id} d={d} />;
  return <AnswerBar key={d.id} d={d} />;
}
