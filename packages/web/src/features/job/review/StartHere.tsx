import type { Candidate } from '@crewline/protocol';
import { useMemo } from 'react';
import { count } from '../../../lib/time.ts';
import { useApp, useAsk } from '../../../state/hooks.ts';
import { Section } from '../../../ui/Page.tsx';
import { Problem, Skeleton } from '../../../ui/Quiet.tsx';
import { sentence } from '../changes/FilePane.tsx';
import { parsePatch, shorten } from '../changes/patch.ts';
import { Size } from '../changes/Size.tsx';
import { PlainDiff } from '../changes/PlainDiff.tsx';
import { useView } from '../view.ts';

const LINES = 24;
/** The one or two changes that matter, before the rest of them. */
export function StartHere({ candidate: c }: { candidate: Candidate }) {
  const { go } = useView(), picks = c.startHere.filter((p) => c.files.some((f) => f.path === p.path)).slice(0, 2), asked = useAsk('candidate.diff', picks.length ? { id: c.id } : null, { forever: true }), rest = c.files.length - picks.length;
  const all = <button type="button" onClick={() => go('changes', { file: null })} className="text-link underline underline-offset-2 pointer-coarse:py-2">{picks.length ? rest ? `See all ${count(c.files.length, 'changed file')}` : 'See it with room for notes' : c.files.length === 1 ? 'See the changed file' : `See the ${count(c.files.length, 'changed file')}`}</button>;
  if (!picks.length) return <p className="mt-4 text-small">{all}<span className="ml-2 text-ink-3"><Size added={c.added} removed={c.removed} /></span></p>;
  return (
    <Section title={picks.length === 1 ? 'Start here: the change that matters most' : 'Start here: the changes that matter most'} className="mt-8" actions={rest > 0 && <span className="text-small">{all}</span>}>
      <div className="flex flex-col gap-3">
        {picks.map((p) => <Pick key={p.path} path={p.path} why={p.why} patch={asked.data?.files.find((f) => f.path === p.path)?.patch} waiting={asked.isPending} />)}
      </div>
      {asked.error && <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem>}
      {rest === 0 && <p className="mt-2 text-small">{all}</p>}
    </Section>
  );
}
function Pick({ path, why, patch, waiting }: { path: string; why: string; patch: string | null | undefined; waiting: boolean }) {
  const { go, focus } = useView(), by = useApp((s) => s.data.agent[focus.task?.builderId ?? '']?.name), part = useMemo(() => (patch ? shorten(parsePatch(patch), LINES) : null), [patch]);
  return (
    <figure className="overflow-hidden rounded-control border">
      <figcaption className="flex flex-wrap items-baseline gap-x-3 border-b bg-sunk px-3 py-1.5">
        <button type="button" onClick={() => go('changes', { file: path })} className="text-left font-mono text-code hover:underline pointer-coarse:py-1.5">{path}</button>{why && <span className="text-small text-ink-2"><span className="font-mid text-ink">{by ?? 'The agent'}</span> says: {sentence(why)}</span>}
      </figcaption>
      {part ? <PlainDiff parts={part.parts} /> : waiting ? <div className="px-3"><Skeleton lines={3} label="Loading the change" /></div> : <p className="px-3 py-2 text-small text-ink-3">This one is too large, or isn't text.</p>}
      {part && part.more > 0 && <button type="button" onClick={() => go('changes', { file: path })} className="block w-full border-t px-3 py-1.5 text-left text-small text-ink-2 hover:bg-sunk hover:text-ink pointer-coarse:min-h-11">{count(part.more, 'more line')}</button>}
    </figure>
  );
}
