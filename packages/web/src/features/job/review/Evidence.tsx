import type { Candidate, EvidenceRow, Shown } from '@crewline/protocol';
import { useState } from 'react';
import { cx } from '../../../lib/cx.ts';
import { EmptyLine } from '../../../ui/Quiet.tsx';
import { StateMark, type Mark } from '../../../ui/StateMark.tsx';
import { useView } from '../view.ts';
import { CheckOutput } from './CheckOutput.tsx';
import { useEvidence, useOwnResults } from './evidence.ts';

const SAY: Record<Shown, { word: string; look: string; mark: Mark }> = {
  shown: { word: 'Shown', look: 'text-pass', mark: 'pass' }, not_shown: { word: 'Not shown', look: 'text-ink', mark: 'waiting' }, broken: { word: 'Broken', look: 'text-fail', mark: 'fail' },
};

/** One row for each thing that was asked for. "Shown" is only ever said about something Crewline ran itself. */
export function Evidence({ candidate }: { candidate: Candidate }) {
  const rows = useEvidence(candidate);
  if (!rows.length) return <EmptyLine>Nothing was written down that could be shown to work.</EmptyLine>;
  return <ul className="border-b">{rows.map((r) => <Row key={r.criterion.id} row={r} candidate={candidate} />)}</ul>;
}

function Row({ row, candidate }: { row: EvidenceRow; candidate: Candidate }) {
  const { go } = useView(), [open, setOpen] = useState(false), say = SAY[row.state], [fact, ...opinion] = row.why.split(/(?<=\.) /), result = useOwnResults(candidate).get(row.checkId ?? '');
  return (
    <li className="border-t">
      <div className="grid gap-x-4 gap-y-0.5 py-2 @min-[640px]:grid-cols-[5.5rem_minmax(0,1fr)]">
        <span className={cx('flex items-center gap-1.5 font-strong', say.look)}><StateMark mark={say.mark} className="@min-[640px]:hidden" />{say.word}</span>
        <span>{row.criterion.text}</span>
        <span className="flex max-w-[80ch] flex-wrap items-baseline gap-x-2 text-small text-ink-3 @min-[640px]:col-start-2">
          {result ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-left text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink pointer-coarse:py-2">{fact!.replace(/\.$/, '')}</button> : <span>{row.why}</span>}
          {result && opinion.length > 0 && <span className="order-last w-full">{opinion.join(' ')}</span>}
          {row.files.map((f) => <button key={f} type="button" onClick={() => go('changes', { file: f })} className="text-left font-mono text-code text-link underline underline-offset-2 pointer-coarse:py-2">{f.split('/').at(-1)}</button>)}
        </span>
      </div>
      {open && result && <div className="pb-3"><CheckOutput result={result} /></div>}
    </li>
  );
}
