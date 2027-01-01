import { IconArrowBackUp, IconHistory, IconList, IconPlus, IconSearch, IconSelector, IconSettings, IconUser, IconUsers, IconLayoutList } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { allowNotify, canNotify } from '../../lib/notify.ts';
import { to } from '../../routes.ts';
import { leaveNow, retryNow } from '../../state/boot.ts';
import { useApp, usePrefs, useTold } from '../../state/hooks.ts';
import { setPrefs, type Prefs } from '../../state/prefs.ts';
import { activeRuns, crew, needsCount, projects } from '../../state/select.ts';
import { toast } from '../../state/toast.ts';
import { openMenu, ui, useCan } from '../../state/ui.ts';
import { Count } from '../../ui/Badge.tsx';
import { Kbd } from '../../ui/Kbd.tsx';
import { Menu, MenuChoices, MenuItem, MenuLabel, MenuLine } from '../../ui/Menu.tsx';

export type Place = 'now' | 'jobs' | 'crew' | 'history' | null;
const PLACES = [
  { id: 'now', label: 'Now', href: to.now(), icon: IconLayoutList }, { id: 'jobs', label: 'Jobs', href: to.jobs(), icon: IconList },
  { id: 'crew', label: 'Crew', href: to.crew(), icon: IconUsers }, { id: 'history', label: 'History', href: to.history(), icon: IconHistory },
] as const;
/** Only for somebody who may decide. Nothing waits for a person who can just look. */
export const useNeeds = (): number => { const can = useCan('member'); return useTold((s, now) => (can ? needsCount(s.data, now) : 0)); };

export function TopBar({ place }: { place: Place }) {
  const needs = useNeeds();
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 px-5 max-sm:pr-2 max-sm:pl-4">
      <Link href={to.now()} className="mr-3 flex items-center rounded-control text-[15px] font-strong pointer-coarse:h-11">Crewline</Link>
      <ProjectMenu />
      <nav aria-label="Main" className="ml-4 flex h-full gap-5 max-sm:hidden">
        {PLACES.map((p) => (
          <Link key={p.id} href={p.href} aria-current={place === p.id ? 'page' : undefined}
            className={cx('relative flex items-center gap-1.5 rounded-control pointer-coarse:px-1', place === p.id ? "font-strong after:absolute after:inset-x-0 after:bottom-2.5 after:h-0.5 after:bg-ink after:content-['']" : 'text-ink-2 hover:text-ink')}>
            {p.label}{p.id === 'now' && place !== 'now' && <Count n={needs} look="you" label={`${needs} need you`} />}
          </Link>
        ))}
      </nav>
      <span className="flex-1" />
      <Working />
      <button type="button" onClick={openMenu} aria-label="Search or do anything" className="flex h-8 items-center gap-2 rounded-control px-2 text-ink-3 hover:bg-hover hover:text-ink pointer-coarse:min-h-11 pointer-coarse:min-w-11 max-sm:justify-center">
        <IconSearch size={18} className="lg:hidden" /><span className="max-lg:hidden">Search or do anything</span><Kbd keys="mod+K" className="max-lg:hidden" />
      </button>
      <You />
    </header>
  );
}

function Working() {
  const busy = useApp((s) => new Set(activeRuns(s.data).map((r) => r.agentId)).size), all = useApp((s) => crew(s.data).length);
  if (!all) return null;
  return <Link href={to.crew()} className="mr-2 flex h-8 items-center rounded-control px-2 text-ink-2 hover:bg-hover hover:text-ink max-sm:hidden">{busy ? `${busy} of ${all} agents working` : 'No agent working'}</Link>;
}

function ProjectMenu() {
  const list = useApp((s) => projects(s.data)), chosen = usePrefs((p) => p.projectId), can = useCan('admin');
  if (!list.length) return null;
  const one = list.length === 1, now = one ? list[0] : list.find((p) => p.id === chosen);
  return (
    <Menu trigger={
      <button type="button" aria-label={`Project: ${now?.name ?? 'All projects'}`} className="flex h-8 min-w-0 items-center gap-1 rounded-control px-2 hover:bg-hover pointer-coarse:min-h-11"><span className="truncate">{now?.name ?? 'All projects'}</span><IconSelector size={14} className="shrink-0 text-ink-3" /></button>
    }>
      <MenuChoices label="Project" value={now?.id ?? ''} onChange={(id) => setPrefs({ projectId: id || null })} choices={[...(one ? [] : [{ value: '', label: 'All projects' }]), ...list.map((p) => ({ value: p.id, label: p.name, ...(p.frozenReason ? { hint: 'Merging is stopped' } : {}) }))]} />
      <MenuLine />
      {now && <MenuItem href={to.project(now.id)} icon={<IconSettings size={16} className="text-ink-3" />}>{now.name} settings</MenuItem>}
      {can && <MenuItem href={to.start('project')} icon={<IconPlus size={16} className="text-ink-3" />}>Add a project</MenuItem>}
    </Menu>
  );
}

const THEMES: { value: Prefs['theme']; label: string }[] = [{ value: 'system', label: 'Same as the system' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }];
function You() {
  const name = useApp((s) => s.me?.name), solo = useApp((s) => s.edition === 'solo'), theme = usePrefs((p) => p.theme), telling = usePrefs((p) => p.notify);
  const tell = async (): Promise<void> => {
    if (telling) return setPrefs({ notify: false });
    if (await allowNotify()) { setPrefs({ notify: true }); toast('You get a message when something needs you'); }
    else toast('Your browser blocks messages from this page. You can change that in its site settings.');
  };
  return (
    <Menu align="end" trigger={<button type="button" aria-label="You and settings" className="flex size-8 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:size-11"><IconUser size={18} /></button>}>
      {!solo && name && <MenuLabel>{name}</MenuLabel>}
      <MenuItem href={to.settings()}>Settings</MenuItem>
      {(telling || canNotify()) && <MenuItem onClick={() => void tell()}>{telling ? "Don't tell me when I'm away" : 'Tell me when something needs me'}</MenuItem>}
      <MenuItem keys="?" onClick={() => ui.setState({ keys: true })}>Keys</MenuItem>
      <MenuLine />
      <MenuLabel>Light or dark</MenuLabel>
      <MenuChoices label="Light or dark" value={theme} onChange={(t) => setPrefs({ theme: t })} choices={THEMES} />
      <MenuLine />
      <MenuItem onClick={() => void leaveNow()}>Sign out</MenuItem>
    </Menu>
  );
}

export function BottomBar({ place }: { place: Place }) {
  const needs = useNeeds();
  return (
    <nav aria-label="Main" className="grid shrink-0 grid-cols-4 border-t bg-field pb-[env(safe-area-inset-bottom)] sm:hidden">
      {PLACES.map((p) => (
        <Link key={p.id} href={p.href} aria-current={place === p.id ? 'page' : undefined} className={cx('flex h-14 flex-col items-center justify-center gap-0.5 text-key focus-visible:-outline-offset-2', place === p.id ? 'font-strong text-ink' : 'text-ink-2')}>
          <span className="relative"><p.icon size={20} stroke={place === p.id ? 2.25 : 1.75} />{p.id === 'now' && needs > 0 && <span className="absolute -top-1.5 left-4.5"><Count n={needs} look="you" label={`${needs} need you`} /></span>}</span>
          {p.label}
        </Link>
      ))}
    </nav>
  );
}

/** Said only after two seconds: most breaks are shorter than that, and nobody has to know. */
export function LinkLine() {
  const link = useApp((s) => s.link), lostAt = useApp((s) => s.lostAt), old = useApp((s) => s.old);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (link !== 'lost' || lostAt === null) { setLate(false); return; }
    const t = setTimeout(() => setLate(true), Math.max(0, lostAt + 2000 - Date.now()));
    return () => clearTimeout(t);
  }, [link, lostAt]);
  if (!late) return null;
  return (
    <p role="status" className="flex shrink-0 items-center justify-center gap-3 border-y bg-sunk px-4 py-1.5 text-small text-ink-2">
      <span>{old ? 'Reconnecting. This is how things were when you last looked.' : 'Reconnecting. What you see may be a little behind.'}</span>
      <button type="button" onClick={retryNow} className="inline-flex items-center gap-1 text-link underline underline-offset-2 pointer-coarse:min-h-11">Try now</button>
    </p>
  );
}
export function DemoBanner() {
  const demo = useApp((s) => s.demo);
  if (!demo) return null;
  return <p className="shrink-0 bg-act px-4 py-1.5 text-center text-small text-act-ink">This is a demo. The agents are simulated<span className="max-sm:hidden">, and nothing here touches your code</span>.</p>;
}
/** Above a job on narrow screens, where the job covers the list. */
export function BackRow() {
  const [, go] = useLocation(), list = usePrefs((p) => p.list);
  return <div className="flex shrink-0 border-b bg-sheet px-3 max-sm:border-b-0 max-sm:px-2 max-sm:pt-1 lg:hidden"><button type="button" onClick={() => go(list === 'jobs' ? to.jobs() : to.now())} className="flex h-10 items-center gap-1.5 rounded-control px-2 text-ink-2 hover:text-ink pointer-coarse:h-11"><IconArrowBackUp size={16} />{list === 'jobs' ? 'Jobs' : 'Now'}</button></div>;
}
