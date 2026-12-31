import { useMemo } from 'react';
import type { CodeProps, StageProps } from './CodeDiff.tsx';
import { PlainDiff } from './PlainDiff.tsx';
import { parsePatch } from './patch.ts';

/** Stands in for the full viewer when that can't be loaded or stumbles over a file. */
export default function PlainCode({ patch, marked, under, onLine }: CodeProps) {
  const parts = useMemo(() => parsePatch(patch), [patch]);
  return <PlainDiff parts={parts} numbers onLine={onLine && ((line) => onLine(line, false))} under={(line) => (marked.includes(line) ? <div className="sticky left-0 w-fit max-w-full font-sans whitespace-normal">{under(line)}</div> : null)} />;
}
export const PlainStage = ({ children }: StageProps) => <>{children}</>;
