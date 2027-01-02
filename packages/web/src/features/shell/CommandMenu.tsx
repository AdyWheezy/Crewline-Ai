import { Dialog } from '@base-ui/react/dialog';
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { useStore } from 'zustand';
import { useDebounced } from '../../lib/debounce.ts';
import { best } from '../../lib/match.ts';
import { cx } from '../../lib/cx.ts';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { leaveNow } from '../../state/boot.ts';
import { useApp, useAsk } from '../../state/hooks.ts';
import { setPrefs } from '../../state/prefs.ts';
import { crew, engineName, projects } from '../../state/select.ts';
import { faceWord, jobFace, jobKey } from '../../state/say.ts';
import { ui, useCan } from '../../state/ui.ts';
import { Kbd } from '../../ui/Kbd.tsx';
import { focusAsk } from '../ask/focus.ts';

interface Item { id: string; group: string; text: string; /** Extra words to find it by. */ also?: string; hint?: ReactNode; keys?: string; run: () => void }
const close = (): void => ui.setState({ menu: false });

/** One box that finds anything and does anything. Names are matched here at once; what was said inside jobs comes from the server. */
export default function CommandMenu() {
  const open = useStore(ui, (s) => s.menu);
  const [q, setQ] = useState(''), [at, setAt] = useState(0), list = useRef<HTMLUListElement>(null), input = useRef<HTMLInputElement>(null), listId = useId();
  const items = useItems(useDeferredValue(q));
  const here = Math.min(at, items.length - 1);
  useEffect(() => { setAt(0); }, [q]);
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [here]);
  const run = (item: Item | undefined): void => { if (item) { close(); item.run(); } };
  const onKey = (e: React.KeyboardEvent): void => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step && items.length) { e.preventDefault(); setAt(Math.abs(step) === 1 ? (here + step + items.length) % items.length : Math.max(0, Math.min(items.length - 1, here + step))); }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); run(items[here]); }
  };
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-shade" />
        <Dialog.Popup initialFocus={input} className="fixed inset-x-0 top-0 z-50 mx-auto flex max-h-[70dvh] w-full max-w-xl flex-col overflow-hidden border bg-raised shadow-menu outline-none sm:top-[12vh] sm:rounded-menu max-sm:max-h-dvh">
          <Dialog.Title className="sr-only">Search or do anything</Dialog.Title>
          <div className="flex items-center border-b pr-2">
            <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={items[here] ? `${listId}-${here}` : undefined} aria-autocomplete="list" aria-label="Search or do anything"
              placeholder="Search or do anything" autoComplete="off" spellCheck={false} className="h-12 min-w-0 flex-1 bg-transparent px-4 text-read outline-none" />
            <Dialog.Close className="rounded-control px-2 py-1 text-small text-ink-3 hover:text-ink pointer-coarse:min-h-11 pointer-coarse:min-w-11">Close</Dialog.Close>
          </div>
          <ul ref={list} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1">
            {items.map((item, i) => (
              <li key={item.id} role="presentation">
                {items[i - 1]?.group !== item.group && <div role="presentation" className="px-3 pt-2.5 pb-1 text-small text-ink-3">{item.group}</div>}
                <div id={`${listId}-${i}`} role="option" aria-selected={i === here} onPointerMove={() => { if (i !== here) setAt(i); }} onClick={() => run(item)}
                  className={cx('flex min-h-9 cursor-default items-center gap-3 rounded-control px-3 py-1.5 pointer-coarse:min-h-11', i === here && 'bg-sunk')}>
                  <span className="min-w-0 flex-1 truncate">{item.text}</span>{item.hint && <span className="max-w-[45%] truncate text-small text-ink-3">{item.hint}</span>}{item.keys && <span className="flex gap-1 pointer-coarse:hidden">{item.keys.split(' ').map((k) => <Kbd key={k} keys={k} />)}</span>}
                </div>
              </li>
            ))}
          </ul>
          <p role="status" className={items.length ? 'sr-only' : 'px-4 py-6 text-ink-3'}>{items.length ? `${items.length} results` : `Nothing matches “${q}”`}</p>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function useItems(q: string): Item[] {
  const [path, go] = useLocation(), data = useApp((s) => s.data), member = useCan('member'), admin = useCan('admin');
  const words = useDebounced(q.trim(), 150), found = useAsk('search', words.length > 1 ? { q: words } : null, { keep: true });
  const jobId = /^\/job\/([^/]+)/.exec(path)?.[1], job = jobId ? data.job[jobId] : undefined;

  const actions = useMemo((): Item[] => [
    ...(member ? [{ id: 'ask', group: 'Do', text: 'Ask for something', also: 'new job create', keys: 'C', run: () => { if (!focusAsk()) { go(to.now()); setTimeout(focusAsk, 60); } } }] : []),
    ...(member && job && job.state !== 'done' && job.state !== 'dropped' ? [{ id: 'pause', group: 'Do', text: job.paused ? `Carry on with “${job.title}”` : `Pause “${job.title}”`, also: 'stop resume', run: () => void act('job.pause', { id: job.id, paused: !job.paused }) }] : []),
    { id: 'now', group: 'Go to', text: 'Chat', also: 'home messages project', keys: 'G G', run: () => go(to.now()) }, { id: 'needs', group: 'Go to', text: 'Needs you', also: 'inbox decide waiting', keys: 'G N', run: () => go(to.needs()) },
    { id: 'map', group: 'Go to', text: 'Live map', also: 'agents working lines terminals who', keys: 'G M', run: () => go(to.map()) }, { id: 'jobs', group: 'Go to', text: 'All jobs', also: 'tasks work list', keys: 'G J', run: () => go(to.jobs()) },
    { id: 'crew', group: 'Go to', text: 'Crew', also: 'agents engines', keys: 'G C', run: () => go(to.crew()) }, { id: 'history', group: 'Go to', text: 'History', also: 'merged usage cost', keys: 'G H', run: () => go(to.history()) },
    { id: 'usage', group: 'Go to', text: 'Usage', also: 'cost tokens spending', run: () => go(to.history('usage')) }, { id: 'settings', group: 'Go to', text: 'Settings', also: 'preferences notifications connections keys people', run: () => go(to.settings()) },
    ...(admin ? [{ id: 'add', group: 'Do', text: 'Add a project', also: 'repository link', run: () => go(to.start('project')) }] : []),
    { id: 'keys', group: 'Do', text: 'Show keys', also: 'shortcuts keyboard help', keys: '?', run: () => ui.setState({ keys: true }) },
    ...(['light', 'dark', 'system'] as const).map((t) => ({ id: `theme-${t}`, group: 'Do', text: t === 'system' ? 'Light or dark like the system' : `Switch to ${t}`, also: 'theme mode colour', run: () => setPrefs({ theme: t }) })),
    { id: 'out', group: 'Do', text: 'Sign out', run: () => void leaveNow() },
  ], [member, admin, job, go]);

  return useMemo(() => {
    const at = (j: { updatedAt: string; doneAt: string | null }): string => j.doneAt ?? j.updatedAt;
    const jobs = Object.values(data.job).sort((a, b) => (at(a) < at(b) ? 1 : -1));
    const asJob = (j: (typeof jobs)[number]): Item => ({ id: j.id, group: 'Jobs', text: j.title, hint: `${jobKey(data, j)}, ${faceWord(jobFace(data, j), member).toLowerCase()}`, run: () => go(to.job(j.id)) });
    if (!q.trim()) return [...jobs.filter((j) => j.state !== 'done' && j.state !== 'dropped').slice(0, 5).map((j) => ({ ...asJob(j), group: 'Open jobs' })), ...actions.filter((a) => a.group === 'Do' && !a.id.startsWith('theme') && a.id !== 'out'), ...actions.filter((a) => a.group === 'Go to')];
    const hits = best(q, jobs, (j) => `${j.title} ${jobKey(data, j)}`, 8).map(asJob), shown = new Set(hits.map((h) => h.id));
    const places: Item[] = [
      ...projects(data).map((p) => ({ id: p.id, group: 'Projects', text: p.name, hint: p.key, run: () => go(to.chat(p.id)) })),
      ...crew(data).map((a) => ({ id: a.id, group: 'Crew', text: a.name, hint: engineName(data, a.engine), run: () => go(to.crew(a.id)) })),
    ];
    const said = (found.data?.hits ?? []).filter((h) => (h.kind === 'job' || h.kind === 'task' || h.kind === 'message') && h.jobId && !shown.has(h.jobId)).slice(0, 8)
      .map((h): Item => ({ id: `hit-${h.id}`, group: 'Found inside jobs', text: plainSnippet(h.snippet) || h.title, hint: h.title, run: () => go(to.job(h.jobId!, h.kind === 'message' ? 'talk' : null)) }));
    const act = best(q, actions, (a) => `${a.text} ${a.also ?? ''}`, 6).sort((a, b) => a.group.localeCompare(b.group));
    return [...hits, ...best(q, places, (p) => p.text, 5).sort((a, b) => b.group.localeCompare(a.group)), ...act, ...said];
  }, [q, data, actions, found.data, go, member]);
}
const plainSnippet = (s: string): string => s.replace(/<\/?(mark|b)>/g, '').replace(/\s+/g, ' ').trim();
