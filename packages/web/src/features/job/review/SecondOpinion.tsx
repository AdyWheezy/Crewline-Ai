import { isBlocking, type Candidate, type Finding, type Review } from '@crewline/protocol';
import { useState } from 'react';
import { count } from '../../../lib/time.ts';
import { act } from '../../../state/act.ts';
import { useApp, useAppList } from '../../../state/hooks.ts';
import { engineName } from '../../../state/select.ts';
import { Button } from '../../../ui/Button.tsx';
import { Section } from '../../../ui/Page.tsx';
import { EmptyLine } from '../../../ui/Quiet.tsx';
import { StateMark } from '../../../ui/StateMark.tsx';
import { FIELD } from '../../../ui/TextField.tsx';
import { cx } from '../../../lib/cx.ts';
import { useView } from '../view.ts';
import { personName } from '../words.ts';
import { useReviews } from './evidence.ts';

/** What another agent made of it. Advice from a model, so it is never mixed with what Crewline checked itself. */
export function SecondOpinion({ candidate }: { candidate: Candidate }) {
  const { focus, loading } = useView(), mine = useReviews(candidate.id), last = mine[0];
  const before = useAppList((s) => Object.values(s.data.review).filter((r) => r.taskId === candidate.taskId && r.candidateId !== candidate.id && r.status === 'done' && r.findings.length > 0 && r.createdAt < candidate.createdAt).sort((a, b) => b.round - a.round));
  const who = useApp((s) => (last ? `${last.reviewerName} (${engineName(s.data, last.engine)})` : s.data.agent[focus.task?.reviewerId ?? '']?.name)), builder = useApp((s) => s.data.agent[focus.task?.builderId ?? '']?.engine);
  if (loading && !last) return null;
  const twins = last && builder === last.engine ? ' It runs on the same engine as the builder.' : '';
  return (
    <Section title="Second opinion" className="mt-8" about={last?.status === 'done' ? `${who} looked at this work. ${last.findings.length ? `${count(last.findings.length, 'remark')}, ${blockers(last) ? `${blockers(last)} in the way of merging` : 'none in the way of merging'}.` : 'Nothing to remark on.'}${twins}` : undefined}>
      {!last ? <EmptyLine>{focus.task?.phase === 'proving' ? `${who ?? 'A reviewer'} looks at it once the checks have passed.` : 'Nobody else has looked at this version.'}</EmptyLine>
        : last.status === 'running' ? <EmptyLine>{who} is looking at it now.</EmptyLine> : last.status === 'failed' ? <EmptyLine>{who} couldn't finish the review.</EmptyLine>
          : last.findings.length > 0 && <ul className="mt-1 border-b">{last.findings.map((f) => <Item key={f.id} f={f} review={last} live />)}</ul>}
      {before.length > 0 && (
        <details className="mt-2">
          <summary className="w-fit rounded-control py-1 text-small text-ink-2 hover:text-ink pointer-coarse:py-3">Earlier remarks, and what the builder did about them</summary>
          <ul className="mt-1 border-b">{before.flatMap((r) => r.findings.map((f) => <Item key={`${r.id}${f.id}`} f={f} review={r} />))}</ul>
        </details>
      )}
    </Section>
  );
}
const blockers = (r: Review): number => r.findings.filter((f) => isBlocking(f) && !f.waivedBy).length;

function Item({ f, review, live }: { f: Finding; review: Review; live?: boolean }) {
  const { go, can } = useView(), stops = isBlocking(f), [why, setWhy] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const by = useApp((s) => (f.waivedBy ? personName(s.data, f.waivedBy, s.me?.id) : ''));
  const proof = f.evidence.kind === 'failing_command' ? (f.confirmed ? 'Crewline ran it too, and it fails.' : f.confirmed === false ? "Crewline ran it too, and it didn't fail." : "Crewline hasn't run it.") : '';
  const waive = async (): Promise<void> => {
    if (!why?.trim()) return;
    setBusy(true);
    const r = await act('finding.waive', { reviewId: review.id, findingId: f.id, reason: why.trim() });
    setBusy(false);
    if (r.ok) setWhy(null);
  };
  return (
    <li className="flex gap-2.5 border-t py-2.5">
      <StateMark mark={f.waivedBy || !stops ? 'waiting' : 'fail'} className="mt-1" />
      <div className="min-w-0 flex-1">
        <p className={cx('max-w-[72ch]', f.waivedBy && 'text-ink-3')}>{live && stops && !f.waivedBy && <strong className="text-fail">In the way. </strong>}{f.claim}</p>
        <p className="mt-0.5 max-w-[80ch] text-small text-ink-3">
          {f.file && <button type="button" onClick={() => go('changes', { file: f.file })} className="mr-2 font-mono text-code text-link underline underline-offset-2 pointer-coarse:py-2">{f.file.split('/').at(-1)}{f.line ? `:${f.line}` : ''}</button>}
          {f.evidence.kind === 'failing_command' ? <><code>{f.evidence.detail}</code> {proof}</> : f.evidence.kind === 'criterion' ? null : f.evidence.detail}
        </p>
        {f.answer && <p className="mt-1.5 max-w-[72ch] text-small text-ink-2"><strong>{f.answer.kind === 'fixed' ? 'The builder fixed it.' : 'The builder disagrees.'}</strong> {f.answer.why}</p>}
        {f.waivedBy && <p className="mt-1 text-small text-ink-3">{by === 'you' ? 'You' : by} let this go.</p>}
        {why !== null && (
          <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void waive(); }}>
            <input autoFocus aria-label="Why it can be let go" placeholder="Why is it fine?" value={why} maxLength={500} onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setWhy(null); } }} className={cx(FIELD, 'h-7 min-w-48 flex-1 text-small pointer-coarse:h-11')} />
            <Button type="submit" size="sm" busy={busy} disabled={!why.trim()}>Let it go</Button><Button size="sm" look="quiet" onClick={() => setWhy(null)}>Cancel</Button>
          </form>
        )}
      </div>
      {live && can && stops && !f.waivedBy && why === null && <Button size="sm" look="quiet" onClick={() => setWhy('')}>Let it go</Button>}
    </li>
  );
}
