import type { Candidate, CheckResult } from '@crewline/protocol';
import { IconChevronRight } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { cx } from '../../../lib/cx.ts';
import { span } from '../../../lib/time.ts';
import { to } from '../../../routes.ts';
import { EmptyLine } from '../../../ui/Quiet.tsx';
import { StateMark, type Mark } from '../../../ui/StateMark.tsx';
import { useView } from '../view.ts';
import { CheckOutput } from './CheckOutput.tsx';
import { useOwnResults, useResults } from './evidence.ts';

const SAY: Record<CheckResult['status'], { word: string; mark: Mark }> = {
  queued: { word: 'Waiting', mark: 'waiting' }, running: { word: 'Running', mark: 'working' }, pass: { word: 'Passed', mark: 'pass' }, fail: { word: 'Failed', mark: 'fail' }, timeout: { word: 'Took too long', mark: 'fail' }, error: { word: "Couldn't run", mark: 'fail' },
};

/** Every command that was run on this work, with what it printed. */
export function Checks({ candidate }: { candidate: Candidate }) {
  const { project } = useView(), own = useOwnResults(candidate), all = useResults(candidate.taskId), checks = project?.checks.filter((c) => c.approvedBy) ?? [];
  // Run on this work merged with the latest main, just before it goes in.
  const combined = checks.map((c) => all.findLast((r) => r.on === 'combined' && r.checkId === c.id && r.createdAt >= candidate.createdAt)).filter((r): r is CheckResult => !!r);
  if (!checks.length) return <EmptyLine action={project && <Link href={to.project(project.id, 'checks')} className="text-link underline underline-offset-2">Add a check</Link>}>This project has no checks, so nothing is tested by Crewline.</EmptyLine>;
  return (
    <ul className="border-b">
      {checks.map((c) => <Row key={c.id} name={c.name} command={c.command} required={c.required} result={own.get(c.id)} />)}
      {combined.map((r) => <Row key={r.id} name={`${r.name}, with the latest ${project!.defaultBranch}`} command={checks.find((c) => c.id === r.checkId)!.command} required result={r} />)}
    </ul>
  );
}

function Row({ name, command, required, result: r }: { name: string; command: string; required: boolean; result: CheckResult | undefined }) {
  const [open, setOpen] = useState(false), say = r ? SAY[r.status] : { word: "Didn't run", mark: 'waiting' as const }, bad = say.mark === 'fail', can = !!r && r.status !== 'queued';
  const notes = [r?.ms ? span(r.ms) : '', r?.reused ? 'same code as before' : '', r?.flaky ? 'passed only on a second try' : '', required ? '' : "isn't required"].filter(Boolean).join(', ');
  return (
    <li className="border-t">
      <button type="button" disabled={!can} aria-expanded={can ? open : undefined} onClick={() => setOpen(!open)} className="group flex min-h-9 w-full items-center gap-x-2 py-1.5 text-left hover:bg-sunk pointer-coarse:min-h-11">
        <StateMark mark={say.mark} /><span className={cx('w-22 shrink-0 font-mid', bad && required ? 'text-fail' : say.mark === 'pass' ? 'text-pass' : '')}>{say.word}</span>
        <span className="min-w-0 flex-1">{name} <code className="ml-1 text-ink-3 @max-[560px]:hidden">{command}</code></span>
        <span className="text-small text-ink-3">{notes}</span>
        <IconChevronRight size={14} className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-90', !can && 'invisible')} />
      </button>
      {open && r && <div className="pb-3"><CheckOutput result={r} /></div>}
    </li>
  );
}
