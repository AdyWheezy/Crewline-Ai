import { IconX } from '@tabler/icons-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { call } from '../../lib/api.ts';
import { cx } from '../../lib/cx.ts';
import { WIDE, useMedia } from '../../lib/media.ts';
import { to } from '../../routes.ts';
import { useApp, useAppList, usePrefs, useTold } from '../../state/hooks.ts';
import { setPrefs } from '../../state/prefs.ts';
import { crew, isAside, projects } from '../../state/select.ts';
import { app, put } from '../../state/store.ts';
import { useCan, useKeys, useTitle } from '../../state/ui.ts';
import { ErrorBoundary } from '../../ui/ErrorBoundary.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { AskBox } from '../ask/AskBox.tsx';
import { NoEngine } from '../now/NoEngine.tsx';
import { Welcome } from '../now/Welcome.tsx';
import { isLive } from './feed.ts';
import { Feed } from './Feed.tsx';
import { Avatar, useHue } from './parts.tsx';
import { WorkPanel } from './WorkPanel.tsx';

const JobPage = lazy(() => import('../job/JobPage.tsx'));

/** Brings in what was said in a project. The rows then live in the store and stay up to date by themselves. */
function useFeedRows(projectId: string | null): { loading: boolean; more: boolean; older: () => void } {
  const epoch = useApp((s) => s.epoch), [state, setState] = useState<{ for: string; loading: boolean; more: boolean }>({ for: '', loading: true, more: false });
  const key = `${projectId} ${epoch}`;
  useEffect(() => {
    if (!projectId) return;
    let here = true;
    void call('project.feed', { projectId }).then((r) => { if (here) { put(r.changes); setState({ for: key, loading: false, more: r.more }); } }, () => { if (here) setState({ for: key, loading: false, more: false }); });
    return () => { here = false; };
  }, [projectId, key]);
  const older = (): void => {
    if (!projectId) return;
    const s = app.getState().data, first = Object.values(s.message).filter((m) => s.job[m.jobId]?.projectId === projectId).map((m) => m.id).sort()[0];
    void call('project.feed', { projectId, ...(first ? { before: first } : {}) }).then((r) => { put(r.changes); setState((was) => ({ ...was, more: r.more })); }, () => {});
  };
  return state.for === key ? { loading: state.loading, more: state.more, older } : { loading: true, more: false, older };
}

/**
 * The home screen: one project's chat. You ask here, the crew answers here, and what needs you is asked here.
 * A job opens beside the chat, like a thread, with everything about it.
 */
export default function ChatPage({ projectId, jobId, tab }: { projectId?: string; jobId?: string; tab?: string }) {
  const list = useApp((s) => projects(s.data)), last = usePrefs((p) => p.chat), ofJob = useApp((s) => (jobId ? s.data.job[jobId]?.projectId : undefined));
  const id = projectId ?? ofJob ?? (list.some((p) => p.id === last) ? last : [...list].sort((a, b) => b.jobCount - a.jobCount)[0]?.id) ?? null;
  const project = useApp((s) => (id ? s.data.project[id] : undefined)), any = useApp((s) => !!id && Object.values(s.data.job).some((j) => j.projectId === id)), can = useCan('member'), [, go] = useLocation(), wide = useMedia(WIDE);
  const rows = useFeedRows(project ? id : null), planner = useApp((s) => (project ? crew(s.data).find((a) => a.id === project.plannerId)?.name ?? crew(s.data).find((a) => a.role === 'planner' && !a.paused)?.name : undefined));
  useTitle(jobId ? '' : project?.name ?? '');
  useEffect(() => { if (project && last !== project.id) setPrefs({ chat: project.id }); }, [project, last]);
  // Escape in a box only leaves the box. Anywhere else it closes the job beside the chat.
  useKeys({ escape: (e) => { if (!jobId || (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable=true]')) return false; go(to.chat(id)); } }, { on: !!jobId, base: true });

  if (!list.length) return <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto"><Welcome project={false} /></main>;
  if (!project || !id) return <main id="main" tabIndex={-1} className="min-h-0 flex-1 px-6"><EmptyLine action={<Link className="text-link underline underline-offset-2" href="/">Go to the chat</Link>}>There is no project at this address.</EmptyLine></main>;
  return (
    <div className="flex min-h-0 flex-1">
      <main {...(jobId ? {} : { id: 'main', tabIndex: -1 })} aria-label={`${project.name} chat`} className={cx('flex min-w-0 flex-1 flex-col', jobId && 'max-lg:hidden')}>
        <Head projectId={id} under={!!jobId} />
        {any || rows.loading ? <Feed key={id} projectId={id} loading={rows.loading} more={rows.more} older={rows.older} /> : <div className="min-h-0 flex-1 overflow-y-auto"><Welcome project /></div>}
        {can && any && <div className="shrink-0 px-6 pb-4 max-sm:px-4 max-sm:pb-3"><NoEngine className="mb-2" /><AskBox projectId={id} onMade={wide ? (made) => go(to.job(made)) : undefined} placeholder={`Message ${project.name}. ${planner ? `${planner} plans new requests.` : 'New requests go to the crew.'}`} /></div>}
      </main>
      {jobId ? (
        <aside {...{ id: 'main', tabIndex: -1 }} aria-label="The job" className="relative flex min-h-0 w-[43vw] max-w-180 min-w-115 flex-col border-l bg-sheet max-lg:w-full max-lg:max-w-none max-lg:min-w-0 max-lg:border-l-0">
          <IconButton label="Close the job" keys="Esc" onClick={() => go(to.chat(id))} className="absolute top-4 right-14 z-30 max-sm:top-2.5"><IconX size={18} /></IconButton>
          <ErrorBoundary key={jobId}><Suspense fallback={null}><JobPage key={jobId} id={jobId} tab={tab} /></Suspense></ErrorBoundary>
        </aside>
      ) : <WorkPanel projectId={id} className="max-[1200px]:hidden" />}
    </div>
  );
}

const TAB = 'relative -mb-px flex h-9.5 shrink-0 items-center gap-1.5 border-b-2 border-transparent whitespace-nowrap text-ink-2 hover:text-ink pointer-coarse:h-11';
function Head({ projectId, under }: { projectId: string; /** A job is open beside the chat, and its name is the page's title. */ under: boolean }) {
  const project = useApp((s) => s.data.project[projectId])!, can = useCan('member'), admin = useCan('admin'), [, go] = useLocation();
  const needs = useTold((s, now) => Object.values(s.data.decision).filter((d) => d.projectId === projectId && d.status === 'open' && !isAside(d, now)).length);
  const open = useApp((s) => Object.values(s.data.job).filter((j) => j.projectId === projectId && j.state !== 'done' && j.state !== 'dropped').length);
  const busy = useAppList((s) => [...new Set(Object.values(s.data.run).filter((r) => r.projectId === projectId && isLive(r)).map((r) => r.agentId))]);
  const source = project.source.kind === 'local' ? project.source.path.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : project.source.url.replace(/^\w+:\/\/|\.git$/g, '');
  const Name = under ? 'h2' : 'h1';
  return (
    <header className="shrink-0 border-b px-6 pt-3.5 max-sm:px-4 max-sm:pt-2">
      <div className="flex items-baseline gap-3"><Name className="shrink-0 text-[18px] leading-6 font-strong">{project.name}</Name><span className="min-w-0 truncate text-small text-ink-3">{source} · <code className="text-ink-2">{project.defaultBranch}</code></span></div>
      {project.frozenReason && <p className="mt-2 rounded-control bg-you-wash px-3 py-1.5 text-small">Merging is stopped: {project.frozenReason} <Link href={to.project(projectId)} className="underline underline-offset-2">See what's wrong</Link></p>}
      <nav aria-label={`Parts of ${project.name}`} className="mt-1 flex items-center gap-5.5 overflow-x-auto">
        <span aria-current="page" className={cx(TAB, 'border-act! font-mid text-ink!')}>Chat</span>
        <a href={to.jobs()} onClick={(e) => { e.preventDefault(); setPrefs({ projectId }); go(to.jobs()); }} className={TAB}>Jobs{open > 0 && <span className="num text-small text-ink-3">{open}</span>}</a>
        <Link href={to.map()} className={TAB}>Live map</Link>
        <Link href={to.history(null, { project: projectId })} className={TAB}>History</Link>
        {admin && <Link href={to.project(projectId)} className={TAB}>Settings</Link>}
        <span className="flex-1" />
        {busy.length > 0 && <span aria-label={`${busy.length} working here`} className="flex pl-1.5 max-sm:hidden">{busy.slice(0, 6).map((a) => <Face key={a} id={a} />)}</span>}
        {needs > 0 ? <Link href={to.needs()} className="shrink-0 rounded-control bg-you-wash px-2.5 py-1 text-small font-mid text-you-text">{needs === 1 ? `1 ${can ? 'needs you' : 'waits'}` : `${needs} ${can ? 'need you' : 'wait'}`}</Link> : null}
      </nav>
    </header>
  );
}
function Face({ id }: { id: string }) {
  const name = useApp((s) => s.data.agent[id]?.name ?? '?'), hue = useHue(id);
  return <Avatar name={name} hue={hue} className="-ml-1.5 shadow-[0_0_0_2px_var(--field)]" />;
}
