import { lazy, Suspense, useEffect } from 'react';
import { Route, Switch, useLocation, useRoute } from 'wouter';
import { useStore } from 'zustand';
import { PHONE, useMedia } from '../../lib/media.ts';
import { notify } from '../../lib/notify.ts';
import { tabTitle } from '../../lib/title.ts';
import { PATTERN, placeOf, to, type CrewPageProps, type HistoryPageProps, type JobPageProps, type ProjectPageProps, type SettingsPageProps, type StartPageProps } from '../../routes.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { prefs } from '../../state/prefs.ts';
import { nowLists } from '../../state/select.ts';
import { app } from '../../state/store.ts';
import { listenForKeys, openMenu, ui, useKeys } from '../../state/ui.ts';
import { asking } from '../../ui/confirm.ts';
import { ErrorBoundary } from '../../ui/ErrorBoundary.tsx';
import { loadMenus } from '../../ui/Menu.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { stepRow } from '../../ui/Row.tsx';
import { focusAsk } from '../ask/focus.ts';
import ChatPage from '../chat/ChatPage.tsx';
import { BottomBar, DemoBanner, LinkLine, TopBar, useNeeds } from './Bars.tsx';
import { Sidebar } from './Sidebar.tsx';

const load = {
  jobs: () => import('../jobs/JobsPage.tsx'), crew: () => import('../crew/CrewPage.tsx'), history: () => import('../history/HistoryPage.tsx'), settings: () => import('../settings/SettingsPage.tsx'),
  project: () => import('../project/ProjectPage.tsx'), start: () => import('../start/StartPage.tsx'), map: () => import('../map/MapPage.tsx'), needs: () => import('../now/NowList.tsx').then((m) => ({ default: m.NowList })), words: () => import('../../ui/Markdown.tsx'), menu: () => import('./CommandMenu.tsx'), keys: () => import('./KeysSheet.tsx'), confirm: () => import('../../ui/ConfirmHost.tsx'), menus: loadMenus,
};
const JobsPage = lazy(load.jobs), CrewPage = lazy(load.crew), HistoryPage = lazy(load.history), SettingsPage = lazy(load.settings), ProjectPage = lazy(load.project), StartPage = lazy(load.start), MapPage = lazy(load.map), NowList = lazy(load.needs);
const CommandMenu = lazy(load.menu), KeysSheet = lazy(load.keys), ConfirmHost = lazy(load.confirm);

/** The frame around everything: the sidebar on the left, and one page beside it. The page you land on is a project's chat. */
export function Shell() {
  const [path, go] = useLocation();
  const [inJob, job] = useRoute(PATTERN.job), [inChat, chat] = useRoute(PATTERN.chat), home = path === '/' || inJob || inChat, place = placeOf(path);
  const jobId = inJob ? (job as unknown as JobPageProps).id : undefined, projectId = inChat ? (chat as { id: string }).id : undefined;
  const open = useApp((s) => projectId ?? (jobId ? s.data.job[jobId]?.projectId : undefined) ?? null), last = usePrefs((p) => p.chat);
  // On a phone an open job has the whole screen. Its own way back is above it.
  const alone = useMedia(PHONE) && inJob;
  useEffect(listenForKeys, []);
  // Fetched once the page is idle, so going somewhere later is instant.
  useEffect(() => { const t = setTimeout(() => { for (const f of Object.values(load)) void f().catch(() => {}); }, 1500); return () => clearTimeout(t); }, []);
  useTabTitle();
  useNotifications(go);
  useKeys({
    'mod+k': openMenu, '/': openMenu, '?': () => ui.setState({ keys: true }), c: () => { if (!focusAsk()) { go(to.now()); setTimeout(focusAsk, 50); } },
    'g n': () => go(to.needs()), 'g j': () => go(to.jobs()), 'g c': () => go(to.crew()), 'g h': () => go(to.history()), 'g m': () => go(to.map()), 'g g': () => go(to.now()),
    j: () => (stepRow(1) ? undefined : false), k: () => (stepRow(-1) ? undefined : false),
    n: () => {
      // The next thing that waits for you, after the job that is open. With nothing left, the list says so.
      const s = app.getState(), mine = nowLists(s.data, { projectId: null, meId: s.me?.id ?? null, team: s.edition !== 'solo', since: null, now: Date.now() }).mine.map((d) => s.data.decision[d]!);
      const at = mine.findLastIndex((d) => d.jobId === jobId), next = mine.slice(at + 1).concat(mine.slice(0, at + 1)).find((d) => d.jobId);
      go(next ? to.job(next.jobId!, null, { task: next.taskId }) : to.needs());
    },
  }, { base: true });

  return (
    <div className="flex h-dvh flex-col">
      <a href="#main" className="sr-only z-60 rounded-control bg-act px-3 py-2 text-act-ink focus:not-sr-only focus:absolute focus:top-2 focus:left-2">Skip to the page</a>
      <DemoBanner />
      {!alone && <TopBar />}
      <LinkLine />
      <div className="flex min-h-0 flex-1">
        <Sidebar place={place} chat={home ? open ?? last : null} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ErrorBoundary key={home ? 'chat' : path.split('/')[1]}>
            <Suspense fallback={<div className="flex-1" />}>
              {home ? <ChatPage projectId={projectId} jobId={jobId} tab={inJob ? (job as unknown as JobPageProps).tab : undefined} /> : (
                <Switch>
                  <Route path={PATTERN.map}><MapPage /></Route>
                  <Route path={PATTERN.needs}><main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-210"><NowList selected={null} /></div></main></Route>
                  <Route>
                    <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto">
                      <Switch>
                        <Route path={PATTERN.jobs}><JobsPage /></Route>
                        <Route path={PATTERN.crew}>{(p) => <CrewPage {...(p as CrewPageProps)} />}</Route>
                        <Route path={PATTERN.history}>{(p) => <HistoryPage {...(p as HistoryPageProps)} />}</Route>
                        <Route path={PATTERN.settings}>{(p) => <SettingsPage {...(p as SettingsPageProps)} />}</Route>
                        <Route path={PATTERN.project}>{(p) => <ProjectPage key={(p as unknown as ProjectPageProps).id} {...(p as unknown as ProjectPageProps)} />}</Route>
                        <Route path={PATTERN.start}>{(p) => <StartPage {...(p as StartPageProps)} />}</Route>
                        <Route><div className="px-5"><EmptyLine action={<a className="text-link underline underline-offset-2" href="/">Go to the chat</a>}>There is nothing at this address.</EmptyLine></div></Route>
                      </Switch>
                    </main>
                  </Route>
                </Switch>
              )}
            </Suspense>
          </ErrorBoundary>
        </div>
      </div>
      {!alone && <BottomBar place={place} />}
      <Suspense fallback={null}><OnTop /></Suspense>
    </div>
  );
}

function OnTop() {
  const menu = useStore(ui, (s) => s.menu), keySheet = useStore(ui, (s) => s.keys), question = useStore(asking, (s) => !!s.now);
  return <>{menu && <CommandMenu />}{keySheet && <KeysSheet />}{question && <ConfirmHost />}</>;
}

function useTabTitle(): void {
  const title = useStore(ui, (s) => s.title), needs = useNeeds();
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
        if (d.status === 'open' && prefs.getState().notify && s.me?.role !== 'viewer' && (!job || job.ownerId === s.me?.id)) notify(d, job?.title ?? 'Needs you', () => go(job ? to.job(job.id) : to.needs()));
      }
    });
  }, [go]);
}
