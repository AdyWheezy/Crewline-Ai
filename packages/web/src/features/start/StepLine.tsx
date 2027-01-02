import { cx } from '../../lib/cx.ts';
import { StateMark } from '../../ui/StateMark.tsx';
import { STEPS, type Step } from './steps.ts';

const NAME: Record<Step, string> = { engines: 'Engine', project: 'Project', checks: 'Checks', ask: 'First job' };
/** The way from nothing to a first job, drawn like the strand of a job: the line ends where you are. */
export function StepLine({ at, engine }: { at: Step; /** One is ready. It may also be done later. */ engine: boolean }) {
  const here = STEPS.indexOf(at), done = (i: number): boolean => i < here && (i > 0 || engine);
  return (
    <ol aria-label="Setting up" className="mb-9 grid grid-cols-4">
      {STEPS.map((s, i) => (
        <li key={s} aria-current={i === here ? 'step' : undefined} className={cx('relative border-t-[2.5px] pt-2 text-small', done(i) ? 'border-ink-2 text-ink-2' : i === here ? 'font-mid text-ink' : 'text-ink-3')}>
          {i === here && <StateMark mark="you" className="absolute -top-[7px] -left-0.5" />}
          {done(i) && <span className="sr-only">Done: </span>}{NAME[s]}{i < here && !done(i) && <span className="max-sm:sr-only">, still to do</span>}
        </li>
      ))}
    </ol>
  );
}
