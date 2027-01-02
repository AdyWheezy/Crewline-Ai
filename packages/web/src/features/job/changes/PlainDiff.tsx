import { Fragment, type ReactNode } from 'react';
import { cx } from '../../../lib/cx.ts';
import type { PatchLine, PatchPart } from './patch.ts';

const LOOK: Record<PatchLine['kind'], string> = { same: '', add: 'bg-pass-wash', del: 'bg-fail-wash' }, SIGN: Record<PatchLine['kind'], string> = { same: ' ', add: '+', del: '−' };

/** A change without colours for the language: light enough for the review page, and what is left if the full viewer can't load. */
export function PlainDiff({ parts, numbers, onLine, under }: {
  parts: PatchPart[]; numbers?: boolean; /** Pressing a line number of the new file. */ onLine?: (line: number) => void; /** Goes under a line, for notes. */ under?: (line: number) => ReactNode;
}) {
  return (
    <div className="overflow-x-auto bg-sheet py-1 text-code" tabIndex={0} role="group" aria-label="The change">
      <div className="w-max min-w-full font-mono whitespace-pre [tab-size:4]">
        {parts.map((p, i) => (
          <Fragment key={i}>
            {(i > 0 || p.start > 1) && <div className="px-3 text-ink-3 select-none"><span className="font-sans">Line {p.start}</span>{p.about && `  ${p.about}`}</div>}
            {p.lines.map((l, j) => (
              <Fragment key={j}>
                <div className={cx('flex pr-3', LOOK[l.kind])}>
                  {numbers && (l.now !== null && onLine ? <button type="button" aria-label={`Write a note on line ${l.now}`} onClick={() => onLine(l.now!)} className="w-12 shrink-0 pr-2 text-right text-ink-3 hover:text-ink hover:underline">{l.now}</button> : <span className="w-12 shrink-0 pr-2 text-right text-ink-3 select-none">{l.now ?? l.old}</span>)}
                  <span className={cx('w-7 shrink-0 text-center select-none', !numbers && 'pl-1')}>{SIGN[l.kind]}</span><span>{l.text || ' '}</span>
                </div>
                {l.now !== null && under?.(l.now)}
              </Fragment>
            ))}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
