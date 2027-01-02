import { IconInbox, IconMessage, IconSearch, IconSettings, IconSitemap, IconUsers } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { allowNotify, canNotify } from '../../lib/notify.ts';
import { to } from '../../routes.ts';
import { leaveNow, retryNow } from '../../state/boot.ts';
import { useApp, usePrefs, useTold } from '../../state/hooks.ts';
import { setPrefs, type Prefs } from '../../state/prefs.ts';
import { needsCount } from '../../state/select.ts';
import { toast } from '../../state/toast.ts';
import { openMenu, ui, useCan } from '../../state/ui.ts';
import { Count } from '../../ui/Badge.tsx';
import { Menu, MenuChoices, MenuItem, MenuLabel, MenuLine } from '../../ui/Menu.tsx';
import { Avatar, Mark } from '../chat/parts.tsx';

export type Place = 'now' | 'needs' | 'map' | 'jobs' | 'crew' | 'history' | null;
const PLACES = [
  { id: 'now', label: 'Chat', href: to.now(), icon: IconMessage }, { id: 'needs', label: 'Needs you', href: to.needs(), icon: IconInbox },
  { id: 'map', label: 'Live map', href: to.map(), icon: IconSitemap }, { id: 'crew', label: 'Crew', href: to.crew(), icon: IconUsers },
] as const;
/** Only for somebody who may decide. Nothing waits for a person who can just look. */
export const useNeeds = (): number => { const can = useCan('member'); return useTold((s, now) => (can ? needsCount(s.data, now) : 0)); };

/** On a phone, where the sidebar has no room: the name, search, and you. The places are in the bar at the bottom. */
export function TopBar() {
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b pr-2 pl-4 sm:hidden">
      <Link href={to.now()} className="mr-auto flex h-11 items-center gap-2 rounded-control text-[15px] font-strong"><Mark size={22} />Crewline</Link>
      <button type="button" onClick={openMenu} aria-label="Search or do anything" className="flex size-11 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"><IconSearch size={18} /></button>
      <You />
    </header>
  );
}

const THEMES: { value: Prefs['theme']; label: string }[] = [{ value: 'system', label: 'Same as the system' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }];
export function You({ wide }: { /** At the foot of the sidebar, with your name beside it. */ wide?: boolean }) {
  const name = useApp((s) => s.me?.name), role = useApp((s) => s.me?.role), solo = useApp((s) => s.edition === 'solo'), theme = usePrefs((p) => p.theme), telling = usePrefs((p) => p.notify);
  const tell = async (): Promise<void> => {
    if (telling) return setPrefs({ notify: false });
    if (await allowNotify()) { setPrefs({ notify: true }); toast('You get a message when something needs you'); }
    else toast('Your browser blocks messages from this page. You can change that in its site settings.');
  };
  return (
    <Menu align={wide ? 'start' : 'end'} side={wide ? 'top' : 'bottom'} trigger={wide
      ? <button type="button" aria-label="You and settings" className="flex h-14 shrink-0 items-center gap-2.5 border-t px-4 text-left hover:bg-hover focus-visible:-outline-offset-2"><Avatar name={name || 'You'} /><span className="min-w-0 flex-1 leading-tight"><span className="block truncate">{solo ? 'You' : name}</span><span className="block text-key text-ink-3 capitalize">{role}</span></span><IconSettings size={17} stroke={1.6} className="text-ink-3" /></button>
      : <button type="button" aria-label="You and settings" className="flex size-11 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink"><IconSettings size={18} /></button>}>
      {!solo && name && <MenuLabel>{name}</MenuLabel>}
      <MenuItem href={to.settings()}>Settings</MenuItem>
      <MenuItem href={to.history('usage')}>Usage</MenuItem>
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
    <nav aria-label="Main" data-bottom-bar="" className="grid shrink-0 grid-cols-4 border-t bg-field pb-[env(safe-area-inset-bottom)] sm:hidden">
      {PLACES.map((p) => (
        <Link key={p.id} href={p.href} aria-current={place === p.id ? 'page' : undefined} className={cx('flex h-14 flex-col items-center justify-center gap-0.5 text-key focus-visible:-outline-offset-2', place === p.id ? 'font-strong text-ink' : 'text-ink-2')}>
          <span className="relative"><p.icon size={20} stroke={place === p.id ? 2.25 : 1.75} />{p.id === 'needs' && needs > 0 && <span className="absolute -top-1.5 left-4.5"><Count n={needs} look="you" label={`${needs} need you`} /></span>}</span>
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
  return <p className="shrink-0 border-b bg-sunk px-4 py-1 text-center text-small text-ink-2">This is a demo. The agents are simulated<span className="max-sm:hidden">, and nothing here touches your code</span>.</p>;
}

