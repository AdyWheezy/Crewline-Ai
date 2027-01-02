import type { UpdateStatus } from '@crewline/protocol';
import { useEffect, useRef, useState } from 'react';
import { act } from '../../state/act.ts';
import { queries, useApp, useAsk } from '../../state/hooks.ts';
import { settings } from '../../state/select.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { CodeBlock } from '../../ui/CodeBlock.tsx';
import { confirm } from '../../ui/confirm.ts';
import { Section } from '../../ui/Page.tsx';
import { Problem, Skeleton } from '../../ui/Quiet.tsx';
import { RelativeTime } from '../../ui/RelativeTime.tsx';
import { Switch } from '../../ui/Switch.tsx';

const show = (s: UpdateStatus): void => { queries.setQueryData(['system.updates', {}], s); };
const short = (commit: string): string => commit.slice(0, 7);
/** Where the steps are in the order they come, so that somebody can see how far it is without being promised a time. */
const STEPS = ['Getting the new version', 'Installing what it needs', 'Building it', 'Trying it out', 'Putting it in place', 'Switching over'];

/** Whether there is a newer Crewline where this one came from, and the button that changes to it. */
export function Update() {
  const [target, setTarget] = useState<string | null>(null), daily = useApp((s) => settings(s.data)?.checkUpdates !== false), owner = useCan('owner');
  const asked = useAsk('system.updates', {}, { every: (s) => (target || (s && s.state !== 'idle') ? 1500 : false) }), s = asked.data, looked = useRef(false), [looking, setLooking] = useState(false);
  const look = async (): Promise<void> => { setLooking(true); const r = await act('system.checkUpdates', {}, { quiet: true }); if (r.ok) show(r.value); setLooking(false); };
  // Opening this page is asking, unless somebody chose that Crewline doesn't look by itself.
  useEffect(() => { if (s && !looked.current && daily && s.state === 'idle' && (!s.checkedAt || Date.now() - Date.parse(s.checkedAt) > 600_000)) { looked.current = true; void look(); } }, [s, daily]);
  // The new version brings a new page with it.
  useEffect(() => {
    if (!target || !s || asked.isError || s.state !== 'idle') return;
    if (s.commit === target) location.reload(); else if (s.problem || (s.last?.to === target && !s.last.ok)) { setTarget(null); if (!s.checkedAt) void look(); }
  }, [target, s, asked.isError]);

  const start = async (): Promise<void> => {
    const to = s?.newest?.commit;
    if (!to || !(await confirm({ title: 'Update Crewline?', about: 'The new version is built and tried out beside this one, which takes a few minutes. Then Crewline starts again: agents that are working stop with their work saved, and carry on afterwards. Your data is saved first, and if the new version does not start, Crewline goes back to this one.', yes: 'Update' }))) return;
    const r = await act('system.update', { commit: to });
    if (r.ok) { show(r.value); setTarget(to); }
  };

  if (!s) return <Section title="Updates" className="mt-8">{asked.error ? <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem> : <Skeleton lines={2} />}</Section>;
  const busy = s.state === 'building' || s.state === 'restarting' || !!target, newer = !!s.newest, at = STEPS.indexOf(s.step ?? '');
  return (
    <Section title="Updates" className="mt-8" actions={!busy && <Button size="sm" busy={looking || s.state === 'checking'} onClick={() => void look()}>Look now</Button>}>
      <div className="flex flex-col items-start gap-3 border-t pt-4">
        {busy ? (
          <div role="status" className="w-full">
            <p className="font-mid">{asked.isError || s.state === 'restarting' ? 'Crewline is starting again. This page comes back by itself.' : 'Updating. You can go on working until it starts again.'}</p>
            <ol className="mt-2 grid gap-1">{STEPS.map((t, i) => <li key={t} aria-current={i === at ? 'step' : undefined} className={i === at ? 'flex items-center gap-2' : i < at ? 'flex items-center gap-2 text-ink-3' : 'flex items-center gap-2 text-ink-3 opacity-60'}><span className="w-4 text-center">{i < at ? '✓' : i === at ? <i className="beat" /> : '·'}</span>{t}</li>)}</ol>
          </div>
        ) : s.behind === 0 ? <p>This is the newest version{s.branch ? <> on <code>{s.branch}</code></> : null}.</p>
          : newer ? <p className="font-mid">{s.behind ? (s.behind === 1 ? 'There is 1 newer change.' : `There are ${s.behind} newer changes.`) : 'There is a newer version.'}</p>
          : !s.problem && <p className="text-ink-2">{s.kind === 'package' ? 'Crewline was installed as a package. Install the newest version the same way.' : 'Crewline has not looked yet.'}</p>}
        {!busy && s.last && !s.last.ok && (!s.newest || s.last.to === s.newest.commit) && <p role="alert" className="text-fail">The last try to update did not start, so Crewline went back to the version before it. Nothing was lost. What it said is in the terminal or the log of the service.</p>}
        {!busy && s.problem && <div role="alert"><p className="text-fail">{s.problem}</p>{s.detail && <details className="mt-1 text-small text-ink-2"><summary className="cursor-pointer">What it said</summary><CodeBlock text={s.detail} /></details>}</div>}
        {!busy && s.changes.length > 0 && <ul className="w-full border-y" aria-label="What is newer">{s.changes.map((c) => <li key={c.commit} className="flex items-baseline gap-3 border-t py-1.5 first:border-t-0"><code className="text-ink-3">{short(c.commit)}</code><span className="min-w-0 flex-1">{c.title}</span><RelativeTime at={c.at} className="text-small text-ink-3" /></li>)}{(s.behind ?? 0) > s.changes.length && <li className="border-t py-1.5 text-small text-ink-3">And {s.behind! - s.changes.length} more</li>}</ul>}
        {!busy && s.can && <Button look="main" why={owner ? null : 'Only the owner can update Crewline, because it replaces the program on the server'} onClick={() => void start()}>Update to {short(s.newest!.commit)}</Button>}
        {!busy && newer && !s.can && !s.problem && s.command && <div className="w-full"><p className="mb-1.5 text-ink-2">{s.kind === 'container' ? 'A container can’t replace itself. Run this on the computer it runs on, in Crewline’s folder:' : 'You can also do it in a terminal, in Crewline’s folder:'}</p><CodeBlock text={s.command} /></div>}
        <Switch on={daily} onChange={(checkUpdates) => void act('settings.save', { checkUpdates }, { quiet: true })} about={`It asks ${s.from ?? 'the place it came from'} which version is the newest, and says nothing about you or your work.`}>Look once a day</Switch>
        {s.checkedAt && !busy && <p className="text-small text-ink-3">Looked <RelativeTime at={s.checkedAt} />{s.commit && <>. You have <code>{short(s.commit)}</code></>}</p>}
      </div>
    </Section>
  );
}
