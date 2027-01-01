import { lazy, Suspense, useEffect } from 'react';
import { Route, Switch, useLocation, useRoute } from 'wouter';
import { useStore } from 'zustand';
import { cx } from '../../lib/cx.ts';
import { PHONE, useMedia } from '../../lib/media.ts';
import { notify } from '../../lib/notify.ts';
import { tabTitle } from '../../lib/title.ts';
import { PATTERN, placeOf, to, type CrewPageProps, type HistoryPageProps, type JobPageProps, type ProjectPageProps, type SettingsPageProps, type StartPageProps } from '../../routes.ts';
import { usePrefs, useTold } from '../../state/hooks.ts';
import { prefs, setPrefs } from '../../state/prefs.ts';
import { needsCount } from '../../state/select.ts';
import { app } from '../../state/store.ts';
import { listenForKeys, openMenu, ui, useKeys } from '../../state/ui.ts';
import { asking } from '../../ui/confirm.ts';
import { ErrorBoundary } from '../../ui/ErrorBoundary.tsx';
import { loadMenus } from '../../ui/Menu.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { stepRow } from '../../ui/Row.tsx';
import { focusAsk } from '../ask/focus.ts';
import { Desk } from './Desk.tsx';
import { BottomBar, DemoBanner, LinkLine, TopBar } from './Bars.tsx';

const load = {
  jobs: () => import('../jobs/JobsPage.tsx'), crew: () => import('../crew/CrewPage.tsx'), history: () => import('../history/HistoryPage.tsx'), settings: () => import('../settings/SettingsPage.tsx'),
  project: () => import('../project/ProjectPage.tsx'), start: () => import('../start/StartPage.tsx'), menu: () => import('./CommandMenu.tsx'), keys: () => import('./KeysSheet.tsx'), confirm: () => import('../../ui/ConfirmHost.tsx'), menus: loadMenus,
};
const JobsPage = lazy(load.jobs), CrewPage = lazy(load.crew), HistoryPage = lazy(load.history), SettingsPage = lazy(load.settings), ProjectPage = lazy(load.project), StartPage = lazy(load.start);
const CommandMenu = lazy(load.menu), KeysSheet = lazy(load.keys), ConfirmHost = lazy(load.confirm);

export function Shell() {
  const [path, go] = useLocation();
  const [inJob, job] = useRoute(PATTERN.job), list = usePrefs((p) => p.list);
  const desk = path === '/' || inJob, place = inJob ? list : placeOf(path);
  // On a phone an open job has the whole screen. Its own way back is above it.
  const alone = useMedia(PHONE) && inJob;
  useEffect(listenForKeys, []);
  // Fetched once the page is idle, so going somewhere later is instant.
  useEffect(() => { const t = setTimeout(() => { for (const f of Object.values(load)) void f().catch(() => {}); }, 1500); return () => clearTimeout(t); }, []);
  useEffect(() => { if (path === '/') setPrefs({ list: 'now' }); else if (path === '/jobs') setPrefs({ list: 'jobs' }); }, [path]);
  useTabTitle(path === '/');
  useNotifications(go);
  useKeys({
    'mod+k': openMenu, '/': openMenu, '?': () => ui.setState({ keys: true }), c: () => { if (!focusAsk()) { go(to.now()); setTimeout(focusAsk, 50); } },
    'g n': () => go(to.now()), 'g j': () => go(to.jobs()), 'g c': () => go(to.crew()), 'g h': () => go(to.history()),
    j: () => (stepRow(1) ? undefined : false), k: () => (stepRow(-1) ? undefined : false),
    n: () => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-needs] [data-row]')], next = rows[(rows.findLastIndex((r) => r.ariaCurrent === 'true') + 1) % rows.length];
      if (next) { next.focus(); next.click(); } else go(to.now());
    },
    escape: () => { if (!inJob) return false; go(list === 'jobs' ? to.jobs() : to.now()); },
    '[': () => { if (!desk) return false; setPrefs({ listHidden: !prefs.getState().listHidden }); },
  }, { base: true });

  return (
    <div className={cx('flex h-dvh flex-col', !alone && 'max-sm:[--bottom-bar:--spacing(14)]')}>
      <a href="#main" className="sr-only z-60 rounded-control bg-act px-3 py-2 text-act-ink focus:not-sr-only focus:absolute focus:top-2 focus:left-2">Skip to the page</a>
      <DemoBanner />
      {!alone && <TopBar place={place} />}
      <LinkLine />
      <ErrorBoundary key={desk ? 'desk' : path.split('/')[1]}>
        <Suspense fallback={<div className="flex-1" />}>
          {desk ? <Desk {...((inJob ? job : {}) as Partial<JobPageProps>)} /> : (
              <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto">
                <Switch>
                  <Route path={PATTERN.jobs}><JobsPage /></Route>
                  <Route path={PATTERN.crew}>{(p) => <CrewPage {...(p as CrewPageProps)} />}</Route>
                  <Route path={PATTERN.history}>{(p) => <HistoryPage {...(p as HistoryPageProps)} />}</Route>
                  <Route path={PATTERN.settings}>{(p) => <SettingsPage {...(p as SettingsPageProps)} />}</Route>
                  <Route path={PATTERN.project}>{(p) => <ProjectPage key={(p as unknown as ProjectPageProps).id} {...(p as unknown as ProjectPageProps)} />}</Route>
                  <Route path={PATTERN.start}>{(p) => <StartPage {...(p as StartPageProps)} />}</Route>
                  <Route><div className="px-5"><EmptyLine action={<a className="text-link underline underline-offset-2" href="/">Go to Now</a>}>There is nothing at this address.</EmptyLine></div></Route>
                </Switch>
              </main>
          )}
        </Suspense>
      </ErrorBoundary>
      {!alone && <BottomBar place={place} />}
      <Suspense fallback={null}><OnTop /></Suspense>
    </div>
  );
}

function OnTop() {
  const menu = useStore(ui, (s) => s.menu), keySheet = useStore(ui, (s) => s.keys), question = useStore(asking, (s) => !!s.now);
  return <>{menu && <CommandMenu />}{keySheet && <KeysSheet />}{question && <ConfirmHost />}</>;
}

/** On Now a job may be open beside the list, but the page is still Now. */
function useTabTitle(now: boolean): void {
  const title = useStore(ui, (s) => (now ? 'Now' : s.title)), needs = useTold((s, now) => needsCount(s.data, now));
  useEffect(() => { document.title = tabTitle(title, needs); }, [title, needs]);
}

function useNotifications(go: (path: string) => void): void {
  useEffect(() => {
    const seen = new Set(Object.keys(app.getState().data.decision));
    return app.subscribe((s, before) => {
      if (s.data.decision === before.data.decision) return;
      for (const d of Object.values(s.data.decision)) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        const job = d.jobId ? s.data.job[d.jobId] : null;
        // On a shared server, only the person who asked for the work hears about it.
        if (d.status === 'open' && prefs.getState().notify && (!job || job.ownerId === s.me?.id)) notify(d, job?.title ?? 'Needs you', () => go(job ? to.job(job.id) : to.now()));
      }
    });
  }, [go]);
}
