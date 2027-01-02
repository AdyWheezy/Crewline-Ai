import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { useMedia } from '../../lib/media.ts';
import { asJobTab, JOB_TABS, to, type JobPageProps, type JobTab } from '../../routes.ts';
import { useApp, useJobRows } from '../../state/hooks.ts';
import { openIn, runsOf, tasksOf } from '../../state/select.ts';
import { app } from '../../state/store.ts';
import { useCan, useKeys, useTitle } from '../../state/ui.ts';
import { EmptyLine, Problem, Skeleton } from '../../ui/Quiet.tsx';
import { TabPanel, Tabs } from '../../ui/Tabs.tsx';
import { keepFocus } from './bar/answer.ts';
import { Bar } from './bar/Bar.tsx';
import { Changes } from './changes/Changes.tsx';
import { firstTab, focusOf, tabsOf } from './focus.ts';
import { Header } from './Header.tsx';
import { PlanTab } from './plan/PlanTab.tsx';
import { Review } from './review/Review.tsx';
import { Compose } from './talk/Compose.tsx';
import { Talk } from './talk/Talk.tsx';
import { useShown, ViewContext, type View } from './view.ts';
import { Work } from './work/Work.tsx';

const LABEL: Record<JobTab, string> = { review: 'Review', plan: 'Plan', work: 'Work', changes: 'Changes', talk: 'Talk' };

/** One job: what came of it, how it is going, and the one thing to decide. */
export default function JobPage({ id, tab: asked }: JobPageProps) {
  const rows = useJobRows(id), job = useApp((s) => s.data.job[id]);
  useTitle(job?.title ?? '');
  if (!job) {
    return <div className="px-8 py-4 max-sm:px-4">{rows.loading ? <Skeleton lines={4} label="Opening the job" /> : rows.error && rows.error.code !== 'not-found' && rows.error.code !== 'invalid' ? <Problem onRetry={rows.again}>{rows.error.message}</Problem> : <EmptyLine>There is no job at this address. It may have been removed.</EmptyLine>}</div>;
  }
  return <Open id={id} asked={asked} loading={rows.loading} problem={rows.error?.message ?? null} again={rows.again} />;
}

function Open({ id, asked, loading, problem, again }: { id: string; asked?: string; loading: boolean; problem: string | null; again: () => void }) {
  const [, navigate] = useLocation(), can = useCan('member'), wanted = new URLSearchParams(useSearch()).get('task');
  const [picked, setPicked] = useState<string | null>(null), [reading, setReading] = useState<string | null>(null), scroller = useRef<HTMLDivElement>(null), phone = useMedia('(max-width: 699.98px), (max-height: 619.98px)');
  const job = useApp((s) => s.data.job[id])!, project = useApp((s) => s.data.project[job.projectId]);
  // These keep their identity while nothing in them changes, so news about other jobs doesn't redraw this page.
  const tasks = useApp((s) => tasksOf(s.data, id)), open = useApp((s) => openIn(s.data, id)), worked = useApp((s) => runsOf(s.data, id).length > 0);
  const focus = useMemo(() => {
    const found = focusOf(app.getState().data, id, wanted ?? reading, Date.now()), turned = picked ? found.others.find((d) => d.id === picked) : null;
    return turned ? { ...found, decision: turned, others: [found.decision!, ...found.others.filter((d) => d !== turned)] } : found;
  }, [id, wanted, reading, picked, tasks, open]);
  const tabs = useMemo(() => tabsOf(app.getState().data, job, focus.tasks), [job, focus, worked]), shown = useShown(focus.task);

  // Chosen once: a page that changes under somebody who is reading is worse than one that is a moment behind.
  const [first] = useState(() => firstTab(tabs, job, focus)), named = asJobTab(asked);
  const tab = named && tabs.includes(named) ? named : tabs.includes(first) ? first : firstTab(tabs, job, focus);

  const go = useCallback<View['go']>((next, q = {}) => {
    const now = new URLSearchParams(location.search);
    navigate(to.job(id, next, { task: q.task === undefined ? now.get('task') : q.task, file: q.file, run: q.run }));
  }, [id, navigate]);
  const turnTo = useCallback<View['turnTo']>((decisionId) => {
    const s = app.getState().data, d = s.decision[decisionId];
    if (!d) return;
    setPicked(decisionId);
    const next = focusOf(s, id, d.taskId, Date.now());
    go(firstTab(tabsOf(s, s.job[id]!, next.tasks), s.job[id]!, { ...next, decision: d }), { task: d.taskId });
    setTimeout(() => keepFocus(), 0);
  }, [id, go]);
  // Whoever is reading about one task stays with it, also when it is decided and another one asks. There is no more work to watch on one that merged.
  const settled = focus.task?.phase === 'done' || focus.task?.phase === 'dropped';
  useEffect(() => setReading(tab === 'review' || tab === 'changes' || (tab === 'work' && !settled) ? focus.task?.id ?? null : null), [tab, focus.task?.id, settled]);
  // Another tab starts at its top. Work and Talk go to their end by themselves.
  useEffect(() => { if (tab !== 'work' && tab !== 'talk') scroller.current?.scrollTo(0, 0); }, [tab, focus.task?.id]);
  useKeys(Object.fromEntries(JOB_TABS.map((t, i) => [`${i + 1}`, () => (tabs.includes(t) ? go(t) : false)])));

  // The tabs measure and move the page they are in, so they are drawn once it exists.
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => setReady(true), []);
  const talked = useApp((s) => Object.values(s.data.message).reduce((n, m) => n + (m.jobId === id ? 1 : 0), 0)), asks = focus.decision?.kind;
  // Two boxes to write in, one above the other, would leave you guessing which one answers.
  const asksForWords = !!focus.decision?.allowText && asks !== 'land' && asks !== 'plan';
  const view = useMemo<View>(() => ({ job, project, focus, shown, tab, tabs, loading, can, scroller, go, turnTo }), [job, project, focus, shown.candidate, shown.newer, tab, tabs, loading, can, go, turnTo]);
  const items = tabs.map((t) => ({ value: t, label: LABEL[t], count: t === 'changes' ? shown.candidate?.files.length : t === 'talk' ? talked : undefined, you: can && ((t === 'plan' && asks === 'plan') || (t === 'review' && (asks === 'land' || asks === 'dispute'))) }));
  // Messages stay above what you write and decide with, however tall that is.
  const foot = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const root = document.documentElement.style, seen = new ResizeObserver(() => root.setProperty('--foot', `${el.offsetHeight}px`));
    seen.observe(el);
    return () => { seen.disconnect(); root.removeProperty('--foot'); };
  }, []);
  // With room for it, the log scrolls by itself and everything around it stays in place.
  const framed = tab === 'work' && !phone;

  return (
    <ViewContext value={view}>
      <div ref={scroller} data-scroller="" className="@container min-h-0 flex-1 overflow-y-auto [--tabs:--spacing(9)] pointer-coarse:[--tabs:--spacing(11)]">
        <div className={framed ? 'flex h-full min-h-130 flex-col' : 'flex min-h-full flex-col'}>
          <Header />
          <Tabs value={tab} onChange={(t) => go(t)} items={items} label="Parts of this job" className="flex min-h-0 flex-1 flex-col" listClassName="sticky top-0 z-20 shrink-0 bg-sheet mx-8 max-sm:mx-0 max-sm:px-4">
            <TabPanel value={tab} className="flex min-h-0 flex-1 flex-col px-8 max-sm:px-4">
              {problem && <Problem onRetry={again}>{problem}</Problem>}
              {!ready ? null : tab === 'review' ? <Review /> : tab === 'plan' ? <PlanTab /> : tab === 'work' ? <Work framed={framed} /> : tab === 'changes' ? <Changes /> : <Talk />}
            </TabPanel>
          </Tabs>
        </div>
      </div>
      <div ref={foot} className="shrink-0">
        {(tab === 'talk' || (tab === 'work' && !asksForWords)) && can && <Compose key={tab === 'work' ? focus.task?.id : id} about={tab === 'work' ? focus.task : null} />}
        <Bar />
      </div>
    </ViewContext>
  );
}
