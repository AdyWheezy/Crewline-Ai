import { IconAdjustmentsHorizontal, IconFiles } from '@tabler/icons-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearch } from 'wouter';
import { cx } from '../../../lib/cx.ts';
import { PHONE, useMedia } from '../../../lib/media.ts';
import { count } from '../../../lib/time.ts';
import { useApp, useAsk } from '../../../state/hooks.ts';
import { useKeys } from '../../../state/ui.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Menu, MenuItem } from '../../../ui/Menu.tsx';
import { EmptyLine, Problem, Skeleton } from '../../../ui/Quiet.tsx';
import { TaskLine } from '../TaskLine.tsx';
import { useView } from '../view.ts';
import { FilePane, loadViewer, type PaneProps } from './FilePane.tsx';
import { groupFiles } from './groups.ts';
import { addNote, changeNote, dropNote, noteLooked, setViewed, useDraft, useLooked, useViewed } from './notes.ts';
import { setDiffView, useDiffView } from './options.ts';
import { PlainStage } from './PlainCode.tsx';
import { markOf } from './patch.ts';
import { Size } from './Size.tsx';

const Stage = lazy(() => loadViewer().then((m) => ({ default: m.Stage }), () => ({ default: PlainStage })));
const NONE: never[] = [];

/** Every changed line, in the order that is easiest to read. */
export function Changes() {
  const { shown, focus, loading, scroller, can } = useView(), c = shown.candidate, taskId = focus.task?.id ?? null, wanted = new URLSearchParams(useSearch()).get('file');
  const looked = useLooked(taskId), before = useApp((s) => { const b = looked && looked.now === c?.id && looked.before ? s.data.candidate[looked.before] : undefined; return b && b.taskId === taskId ? b : null; });
  const [whole, setWhole] = useState(false), since = before && !whole ? before.id : null;
  const asked = useAsk('candidate.diff', c ? { id: c.id, ...(since ? { since } : {}) } : null, { forever: true }), files = asked.data?.files ?? NONE;
  const groups = useMemo(() => groupFiles(files, c?.startHere.map((s) => s.path) ?? []), [files, c]), order = useMemo(() => groups.flatMap((g) => g.files.map((f) => ({ f, folded: g.folded }))), [groups]);
  const builder = useApp((s) => s.data.agent[focus.task?.builderId ?? '']?.name);
  const viewed = useViewed(), look = useDiffView(), phone = useMedia(PHONE), wrap = look.wrap ?? phone;
  const draftKey = c?.id ?? '', draft = useDraft(draftKey), d = focus.decision, asking = can && d?.kind === 'land' && d.candidateId === c?.id && !shown.newer;
  const [opened, setOpened] = useState<Record<string, boolean>>({}), [writing, setWriting] = useState<{ path: string; at: { line: number | null; removed?: number } } | null>(null);
  useEffect(() => { if (c) noteLooked(c.taskId, c.id); }, [c]);

  const marks = useMemo(() => new Map(files.map((f) => [f.path, markOf(f.patch ?? `${f.added} ${f.removed} ${c?.headSha}`)])), [files, c]);
  const viewKey = useCallback((path: string): string => (since ? `${since}>${path}` : path), [since]);
  const isViewed = (path: string): boolean => viewed[`${taskId} ${viewKey(path)}`] === marks.get(path);
  const isOpen = (x: (typeof order)[number]): boolean => opened[x.f.path] ?? !(x.folded || isViewed(x.f.path) || (x.f.change === 'deleted' && x.f.removed > 40));

  // Made once, so that a note in one file doesn't redraw the others.
  const onOpen = useCallback<PaneProps['onOpen']>((path, open) => setOpened((o) => ({ ...o, [path]: open })), []);
  const onViewed = useCallback<PaneProps['onViewed']>((path, yes) => { setViewed(taskId!, viewKey(path), yes ? marks.get(path)! : null); setOpened((o) => { const next = { ...o }; delete next[path]; return next; }); }, [taskId, viewKey, marks]);
  const onWrite = useCallback<NonNullable<PaneProps['onWrite']>>((path, at) => setWriting(at && { path, at }), []);
  const onSave = useCallback<PaneProps['onSave']>((path, text, line) => { addNote(draftKey, { path, line, text }); setWriting(null); }, [draftKey]);
  const onChange = useCallback<PaneProps['onChange']>((id, text) => changeNote(draftKey, id, text), [draftKey]), onDrop = useCallback<PaneProps['onDrop']>((id) => dropNote(draftKey, id), [draftKey]);

  const jump = useCallback((path: string, smooth = false): void => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`);
    el?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'instant' });
    el?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [scroller]);
  // From a link to one file. Heights settle a moment after the code is drawn, so it looks twice.
  const went = useRef<string | null>(null);
  useEffect(() => {
    if (!wanted || !files.length || went.current === `${c?.id}${wanted}`) return;
    went.current = `${c?.id}${wanted}`;
    setOpened((o) => ({ ...o, [wanted]: true }));
    const a = setTimeout(() => jump(wanted), 0), b = setTimeout(() => jump(wanted), 350);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [wanted, files, c, jump]);

  /** How far each file is below the bars that stay at the top. The one being read is the last that isn't. */
  const depths = (): number[] => { const box = scroller.current, top = box?.getBoundingClientRect().top ?? 0; return [...(box?.querySelectorAll<HTMLElement>('[data-file]') ?? [])].map((el) => el.getBoundingClientRect().top - top - parseFloat(getComputedStyle(el).scrollMarginTop)); };
  const here = (): number => depths().findLastIndex((d) => d <= 12);
  const step = (by: 1 | -1): void => {
    // Back first goes to the top of the file you are in.
    const at = here(), next = order[Math.max(0, by === -1 && at >= 0 && depths()[at]! < -12 ? at : at + by)];
    if (next) jump(next.f.path);
  };
  useKeys({ ']': () => step(1), '[': () => step(-1), v: () => { const x = order[Math.max(0, here())]; if (!x) return false; const done = isViewed(x.f.path); onViewed(x.f.path, !done); if (!done) setTimeout(() => { const n = order[Math.max(0, order.indexOf(x)) + 1]; if (n) jump(n.f.path); }, 0); } });

  if (!c) return <div className="pt-5"><TaskLine />{loading ? <Skeleton lines={5} label="Loading the changes" /> : <EmptyLine>Nothing has been handed in yet.</EmptyLine>}</div>;
  const seen = files.filter((f) => isViewed(f.path)).length, added = files.reduce((n, f) => n + f.added, 0), removed = files.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="flex-1 pt-5 pb-16 [--tools:--spacing(10)] pointer-coarse:[--tools:--spacing(12)]">
      <TaskLine />
      <div className="sticky top-(--tabs) z-15 -mx-8 flex h-(--tools) items-center gap-x-3 bg-sheet px-8 max-sm:-mx-4 max-sm:px-4">
        {before && <Scope n={before.n} whole={whole} onChange={setWhole} />}
        <p className="min-w-0 flex-1 truncate text-small text-ink-3">{files.length > 0 && <>{!before && <>{count(files.length, 'file')} <span className="font-mono text-code"><Size added={added} removed={removed} /></span>{'\u2002'}</>}{seen > 0 && `${seen} of ${files.length} viewed`}</>}</p>
        {files.length > 1 && (
          <Menu align="end" trigger={<button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-small text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11 @min-[1000px]:hidden"><IconFiles size={16} />Files</button>}>
            {order.map(({ f }) => <MenuItem key={f.path} onClick={() => setTimeout(() => jump(f.path), 0)} hint={f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : undefined}><span className={isViewed(f.path) ? 'text-ink-3' : undefined}>{f.path.split('/').at(-1)}</span> <Size added={f.added} removed={f.removed} /></MenuItem>)}
          </Menu>
        )}
        <Menu align="end" trigger={<IconButton size="sm" label="How code is shown"><IconAdjustmentsHorizontal size={16} /></IconButton>}>
          <MenuItem onClick={() => setDiffView({ split: !look.split })}>{look.split ? 'One column' : 'Old and new side by side'}</MenuItem>
          <MenuItem onClick={() => setDiffView({ wrap: !wrap })}>{wrap ? "Don't wrap long lines" : 'Wrap long lines'}</MenuItem>
        </Menu>
      </div>
      {asked.isPending ? <Skeleton lines={6} label="Loading the changes" /> : asked.error ? <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem>
        : !files.length ? <EmptyLine>{since ? 'Nothing changed since you last looked.' : 'There are no changes in this version.'}</EmptyLine> : (
          <div className="mt-1 @min-[1000px]:grid @min-[1000px]:grid-cols-[15rem_minmax(0,1fr)] @min-[1000px]:gap-6">
            <nav aria-label="Changed files" className="sticky top-[calc(var(--tabs)+var(--tools))] hidden max-h-[calc(100dvh-14rem)] self-start overflow-y-auto @min-[1000px]:block">
              {groups.map((g) => (
                <div key={g.title} className="mb-3">
                  {groups.length > 1 && <p className="pb-1 text-small text-ink-3">{g.title}</p>}
                  <ul>{g.files.map((f) => <li key={f.path}><button type="button" title={f.path} onClick={() => jump(f.path)} className="flex w-full items-baseline gap-2 rounded-control px-1.5 py-1 text-left hover:bg-sunk"><span className={cx('min-w-0 flex-1 truncate font-mono text-code', isViewed(f.path) && 'text-ink-3')}>{f.path.split('/').at(-1)}</span><span className="text-small"><Size added={f.added} removed={f.removed} /></span></button></li>)}</ul>
                </div>
              ))}
            </nav>
            <Suspense fallback={<Skeleton lines={6} label="Loading the changes" />}>
              <Stage scroller={scroller}>
                {groups.map((g) => (
                  <div key={g.title}>
                    {groups.length > 1 && <h2 className="pt-2 pb-1.5 text-ui font-strong">{g.title}{g.folded && <span className="ml-2 font-normal text-ink-3">{count(g.files.length, 'file')}, folded</span>}</h2>}
                    {g.files.map((f) => {
                      const mine = writing?.path === f.path ? writing.at : undefined, notes = draft.comments.some((n) => n.path === f.path) ? draft.comments.filter((n) => n.path === f.path) : NONE;
                      return <FilePane key={f.path} file={f} why={c.startHere.find((s) => s.path === f.path)?.why} by={builder} open={isOpen({ f, folded: g.folded })} viewed={isViewed(f.path)} split={look.split} wrap={wrap} notes={notes} writing={mine}
                        onOpen={onOpen} onViewed={onViewed} onWrite={asking ? onWrite : undefined} onSave={onSave} onChange={onChange} onDrop={onDrop} />;
                    })}
                  </div>
                ))}
                {asked.data?.truncated && <p className="py-2 text-small text-ink-3">Some of this is too large to show here. The files that were left out say so.</p>}
              </Stage>
            </Suspense>
          </div>
        )}
    </div>
  );
}

/** What was new since the last look, or everything. */
function Scope({ n, whole, onChange }: { n: number; whole: boolean; onChange: (whole: boolean) => void }) {
  const look = (on: boolean): string => cx('h-7 px-2.5 text-small pointer-coarse:min-h-11', on ? 'bg-act text-act-ink' : 'text-ink-2 hover:bg-hover hover:text-ink');
  return (
    <div role="group" aria-label="Which changes" className="flex shrink-0 overflow-hidden rounded-control border border-line-strong">
      <button type="button" aria-pressed={!whole} title={`Since version ${n}`} onClick={() => onChange(false)} className={look(!whole)}>Since I last looked</button><button type="button" aria-pressed={whole} onClick={() => onChange(true)} className={look(whole)}>Everything</button>
    </div>
  );
}
