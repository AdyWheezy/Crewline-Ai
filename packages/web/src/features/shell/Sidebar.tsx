import type { Agent, Project } from '@crewline/protocol';
import { IconArrowUp, IconHash, IconInbox, IconListCheck, IconPlus, IconSitemap } from '@tabler/icons-react';
import { memo, type ReactNode } from 'react';
import { Link } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { to } from '../../routes.ts';
import { useApp, useAsk, usePrefs } from '../../state/hooks.ts';
import { setPrefs } from '../../state/prefs.ts';
import { jobKey } from '../../state/say.ts';
import { crew, memo as remember, projects } from '../../state/select.ts';
import { openMenu, useCan } from '../../state/ui.ts';
import { Count } from '../../ui/Badge.tsx';
import { Kbd } from '../../ui/Kbd.tsx';
import { busyWith, runWord } from '../chat/feed.ts';
import { Avatar, Mark, tint, useHue } from '../chat/parts.tsx';
import { useNeeds, You, type Place } from './Bars.tsx';

const busy = remember((s) => [s.run, s.decision, s.task] as const, (run, decision, task) => busyWith({ run, decision, task }));
const asking = remember((s) => [s.decision] as const, (d): Record<string, number> => { const n: Record<string, number> = {}; for (const x of Object.values(d)) if (x.status === 'open') n[x.projectId] = (n[x.projectId] ?? 0) + 1; return n; });
const ROW = 'flex h-8 items-center gap-2.5 rounded-control px-2 text-ink-2 hover:bg-hover hover:text-ink focus-visible:-outline-offset-2 aria-[current=page]:bg-raised aria-[current=page]:text-ink';
const all = (): void => setPrefs({ projectId: null });

/** Always there on the left: what needs you, the projects, and the crew with what each agent is doing right now. */
export function Sidebar({ place, chat }: { place: Place; /** The project whose chat is open. */ chat: string | null }) {
  const list = useApp((s) => projects(s.data)), agents = useApp((s) => crew(s.data)), needs = useNeeds(), admin = useCan('admin'), scoped = usePrefs((p) => p.projectId);
  const working = useApp((s) => [...busy(s.data).values()].filter((b) => b.run).length);
  const here = (p: Project): boolean => (place === 'now' ? chat === p.id : (place === 'jobs' || place === 'history') && scoped === p.id);
  return (
    <aside aria-label="Crewline" className="flex w-66 shrink-0 flex-col border-r bg-sunk max-sm:hidden">
      <div className="flex-1 overflow-y-auto px-2.5 pt-3.5">
        <Link href={to.now()} className="flex items-center gap-2.5 rounded-control px-1.5 pb-3 text-[16px] font-strong"><Mark size={26} />Crewline</Link>
        <button type="button" onClick={openMenu} aria-label="Search or do anything" className="mb-2.5 flex h-8.5 w-full items-center justify-between rounded-control border bg-sheet px-2.5 text-ink-3 hover:border-line-strong"><span>Jump to…</span><Kbd keys="mod+K" /></button>
        <nav aria-label="Main" className="grid gap-px">
          <Link href={to.needs()} onClick={all} aria-current={place === 'needs' ? 'page' : undefined} className={cx(ROW, needs > 0 && 'font-mid text-ink')}><IconInbox size={17} stroke={1.6} /><span className="flex-1">Needs you</span><Count n={needs} look="you" label={`${needs} need you`} /></Link>
          <Link href={to.map()} aria-current={place === 'map' ? 'page' : undefined} className={ROW}><IconSitemap size={17} stroke={1.6} /><span className="flex-1">Live map</span>{working > 0 && <span className="flex items-center gap-1.5 text-small text-ink-3"><i className="beat" />{working} working</span>}</Link>
          <Link href={to.jobs()} onClick={all} aria-current={place === 'jobs' && !scoped ? 'page' : undefined} className={ROW}><IconListCheck size={17} stroke={1.6} /><span className="flex-1">All jobs</span></Link>
        </nav>
        <Group title="Projects" add={admin ? { href: to.start('project'), label: 'Add a project' } : null}>
          {list.map((p) => <ProjectRow key={p.id} project={p} on={here(p)} />)}
          {!list.length && <p className="px-2 py-1 text-small text-ink-3">No project yet</p>}
        </Group>
        <Group title="Channels">
          <Link href={to.history()} onClick={all} aria-current={place === 'history' && !scoped ? 'page' : undefined} className={ROW}><IconHash size={16} stroke={1.6} /><span className="flex-1">merged</span></Link>
          <Link href={to.history('log')} onClick={all} className={ROW}><IconHash size={16} stroke={1.6} /><span className="flex-1">activity</span></Link>
        </Group>
        <Group title="Crew" add={admin ? { href: to.crew(), label: 'Add an agent' } : null}>
          {agents.map((a) => <AgentRow key={a.id} agent={a} />)}
          {!agents.length && <Link href={to.crew()} className="px-2 py-1 text-small text-link underline underline-offset-2">Set up the crew</Link>}
        </Group>
      </div>
      <Newer />
      <You wide />
    </aside>
  );
}
/** Only there when a newer Crewline is. */
function Newer() {
  const admin = useCan('admin'), demo = useApp((s) => s.demo), { data } = useAsk('system.updates', admin && !demo ? {} : null, { every: () => 3_600_000 });
  if (!data?.newest) return null;
  return <Link href={to.settings('about')} className="mx-2.5 mb-2 flex h-9 shrink-0 items-center gap-2 rounded-control border px-2.5 text-ink-2 hover:bg-hover hover:text-ink"><IconArrowUp size={16} stroke={1.8} className="text-pass" /><span className="flex-1">A newer version is here</span></Link>;
}
const Group = ({ title, add, children }: { title: string; add?: { href: string; label: string } | null; children: ReactNode }) => (
  <section aria-label={title} className="mt-3.5">
    <h2 className="flex h-7 items-center justify-between pl-2 text-small font-mid text-ink-3">{title}{add && <Link href={add.href} aria-label={add.label} className="grid size-7 place-items-center rounded-control hover:bg-hover hover:text-ink"><IconPlus size={15} /></Link>}</h2>
    <div className="grid gap-px">{children}</div>
  </section>
);
const SQUARES = ['#ff6a3d', '#5aa9ff', '#3ddbb0', '#a78bfa', '#ffd166', '#ff6fae'];
const ProjectRow = memo(function ProjectRow({ project, on }: { project: Project; on: boolean }) {
  const n = useApp((s) => asking(s.data)[project.id] ?? 0), at = useApp((s) => projects(s.data).indexOf(project)), can = useCan('member');
  return (
    <Link href={to.chat(project.id)} aria-current={on ? 'page' : undefined} className={ROW}>
      <i aria-hidden style={tint(SQUARES[Math.max(0, at) % SQUARES.length]!)} className="mx-1 size-2.5 shrink-0 rounded-[3px] bg-(--c)" /><span className="min-w-0 flex-1 truncate">{project.name}</span>
      {project.frozenReason && <span className="text-key text-you-text">stopped</span>}{can && <Count n={n} look="you" label={`${n} need you`} />}
    </Link>
  );
});
const AgentRow = memo(function AgentRow({ agent }: { agent: Agent }) {
  const hue = useHue(agent.id), now = useApp((s) => busy(s.data).get(agent.id)), where = useApp((s) => { const j = now?.run ? s.data.job[now.run.jobId] : undefined; return j ? jobKey(s.data, j) : ''; });
  const words = agent.paused ? 'paused' : now?.asking ? 'asking you' : now?.run ? `${runWord(now.run)}${where ? ` · ${where}` : ''}` : 'free';
  return (
    <Link href={to.crew(agent.id)} className={cx(ROW, !now && 'opacity-60 hover:opacity-100')}>
      <Avatar name={agent.name} hue={hue} /><span className="min-w-0 flex-1 truncate">{agent.name}</span>
      <span className={cx('shrink-0 text-small whitespace-nowrap', now?.asking && !agent.paused ? 'text-you-text' : 'text-ink-3')}>{words}</span>
    </Link>
  );
});
