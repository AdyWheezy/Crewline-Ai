import type { Decision } from '@crewline/protocol';
import { useEffect, useRef, type MouseEvent } from 'react';
import { useLocation } from 'wouter';
import { firstLine } from '../../../lib/format.ts';
import { count } from '../../../lib/time.ts';
import { to } from '../../../routes.ts';
import { useApp } from '../../../state/hooks.ts';
import { useKeys } from '../../../state/ui.ts';
import { Button } from '../../../ui/Button.tsx';
import { isAside } from '../../../state/select.ts';
import { toast } from '../../../state/toast.ts';
import { useAsking, useDraft } from '../changes/notes.ts';
import { useEvidence } from '../review/evidence.ts';
import { useView } from '../view.ts';
import { caveats } from '../words.ts';
import { useAnswer, wasMeantForTheLast, wordsKey } from './answer.ts';
import { AskForChanges } from './AskForChanges.tsx';
import { Frame } from './Frame.tsx';
import { More } from './More.tsx';
import { Others } from './Others.tsx';


/**
 * Merge, or not. The button is only here while the exact work it merges, and what shows that it works, are on screen.
 * Anywhere else, and whenever something stands in the way, its place is taken by the next useful thing.
 */
export function LandBar({ d }: { d: Decision }) {
  const { focus, project, shown, tab, loading, go, turnTo } = useView(), [, visit] = useLocation(), { busy, answer } = useAnswer(d);
  const [asking, setAsking] = useAsking(d.id), merge = useRef<HTMLButtonElement>(null), wanted = useRef(false), since = useRef(Date.now());
  const rows = useEvidence(shown.candidate), notes = useDraft(wordsKey(d)).comments.length, away = useApp((s) => s.link === 'lost');
  const known = useApp((s) => (shown.candidate ? caveats(rows, shown.candidate, project, s.data) : []).join('. '));
  const c = shown.candidate, exact = !!c && c.id === d.candidateId && !c.voided && !shown.newer, into = project?.defaultBranch ?? 'main', pull = project?.landing === 'pull_request';
  const block = shown.newer ? 'newer' : project?.frozenReason ? 'frozen' : tab !== 'review' ? 'elsewhere' : !exact || loading ? 'loading' : null;

  // Also when “Review it” has just become “Merge” under the pointer.
  useEffect(() => { since.current = Date.now(); }, [block]);
  useEffect(() => { if (wanted.current && !block) { wanted.current = false; merge.current?.focus(); } }, [block]);
  useKeys({
    r: () => setAsking(true),
    // Goes to the button. Pressing it is a second, separate act.
    m: () => { if (merge.current) merge.current.focus(); else if (block === 'elsewhere') { wanted.current = true; go('review'); } },
  }, { on: !asking });
  if (asking) return <AskForChanges d={d} onClose={() => setAsking(false)} />;

  const decide = (e: MouseEvent): void => {
    if (wasMeantForTheLast(e.nativeEvent, since.current)) return;
    const next = focus.others.find((x) => !isAside(x, Date.now()));
    void answer('merge', { candidateId: c!.id });
    if (next) { toast(pull ? `${name} becomes a pull request` : `${name} is being merged`); turnTo(next.id); }
  };
  const several = focus.tasks.length > 1, name = focus.task ? `“${firstLine(focus.task.title, 70)}”` : 'This work', size = c ? count(c.commits, 'commit') : 'this work', what = several ? name : size;
  const act = pull ? `Open a pull request for ${what}?` : `Merge ${what} into ${into}?`;
  const next = pull ? `It becomes a pull request against ${into}.` : 'It is checked with the latest code first, and you can undo it.';
  const title = block === 'newer' ? 'Newer work came in while you were reading' : block === 'elsewhere' ? `${several ? name : 'This'} is ready to merge` : block === 'frozen' ? `Ready, but merging is stopped in ${project?.name}` : act;
  const about = block === 'newer' ? 'Look at it before you decide. What you were reading can no longer be merged.' : block === 'frozen' ? project!.frozenReason : block === 'elsewhere' ? 'See what shows that it works, then decide.' : <>{several && c && `${size.charAt(0).toUpperCase()}${size.slice(1)}. `}{known ? `${known}.` : next}</>;
  const main = block === 'newer' ? <Button look="main" onClick={shown.catchUp}>Show the newer work</Button>
    : block === 'frozen' ? <Button look="main" onClick={() => visit(to.now())}>See what's wrong</Button>
      : block === 'elsewhere' ? <Button look="main" onClick={() => go('review')}>Review it</Button>
        : <Button ref={merge} look="main" busy={busy} why={block === 'loading' ? 'The results are still loading' : away ? "Crewline can't be reached right now" : null} aria-keyshortcuts="m" onClick={decide}>{pull ? 'Open pull request' : 'Merge'}</Button>;
  return (
    <Frame you label="Decide" title={title} about={<>{about}<Others /></>} actions={<>
      <More d={d} take onDrop={() => void answer('drop')} />
      {block !== 'newer' && <Button aria-keyshortcuts="r" onClick={() => setAsking(true)}>Ask for changes{notes > 0 && <span className="num font-normal text-ink-3">{notes}</span>}</Button>}
      {main}
    </>} />
  );
}
