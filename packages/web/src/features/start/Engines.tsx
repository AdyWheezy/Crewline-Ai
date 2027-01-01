import type { Engine } from '@crewline/protocol';
import { IconRefresh } from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { list } from '../../lib/format.ts';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { app } from '../../state/store.ts';
import { Button } from '../../ui/Button.tsx';
import { howTo, isReady, sortEngines } from '../crew/engines.ts';
import { EngineRow } from '../crew/EngineRow.tsx';
import { Command, LINK, Out } from '../settings/parts.tsx';
import { Head } from './Head.tsx';

const SOON = 5000;
/**
 * Looks at every engine that can't work yet. It starts programs but never a model, so it costs nothing. It also looks by itself
 * when somebody comes back to this page, because they were most likely away to install one.
 */
function useLook(): { busy: boolean; looked: boolean; look: () => void } {
  const [busy, setBusy] = useState(false), [looked, setLooked] = useState(false), last = useRef(0);
  const look = useCallback((): void => {
    last.current = Date.now();
    setBusy(true);
    const waiting = Object.values(app.getState().data.engine).filter((e) => e.enabled && e.engine !== 'demo' && !isReady(e));
    void Promise.all(waiting.map((e) => act('engine.check', { engine: e.engine }, { quiet: true }))).finally(() => { setBusy(false); setLooked(true); });
  }, []);
  useEffect(() => {
    const back = (): void => { if (document.visibilityState === 'visible' && Date.now() - last.current > SOON) look(); };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [look]);
  return { busy, looked, look };
}

/** What can do the work on this computer, and how to get one going when nothing can. */
export function Engines({ onNext }: { onNext: () => void }) {
  const engines = useApp((s) => s.data.engine), demo = useApp((s) => s.demo), tryDemo = useApp((s) => s.tryDemo), { found, missing } = sortEngines(Object.values(engines), demo), ready = found.filter(isReady), { busy, looked, look } = useLook();
  return (
    <>
      <p role="status" className="sr-only">{ready.length ? `${list(ready.map((e) => e.label))} ${ready.length === 1 ? 'is' : 'are'} ready` : ''}</p>
      <Head title={ready.length ? 'Your agents can start' : found.length ? 'One thing is left before agents can work' : 'First, get an engine'}>
        {ready.length ? 'Crewline found what it needs. These programs do the work, with your own plan or key.' : found.length ? 'The program is here, but it isn’t ready yet.' : 'An engine is the coding agent that does the work, on the computer where Crewline runs. None was found there. One is enough, and you can add more later.'}
      </Head>
      {found.length > 0 && <ul aria-label="Engines" className="border-b">{found.map((e) => <EngineRow key={e.id} engine={e} brief />)}</ul>}
      {found.length > 0 ? missing.length > 0 && <details className="mt-3"><summary className="w-fit rounded-control text-ink-2 hover:text-ink pointer-coarse:py-3">Add another one <span className="num text-ink-3">{missing.length}</span></summary><div className="mt-4"><Choose engines={missing} /></div></details> : <Choose engines={missing} />}
      <div className="mt-7 flex flex-wrap items-center gap-2">
        {ready.length > 0 ? <Button look="main" onClick={onNext}>Go on</Button> : <><Button look="main" busy={busy} icon={<IconRefresh size={16} />} onClick={look}>Check again</Button><Button look="quiet" onClick={onNext}>Add a project first</Button></>}
      </div>
      {!ready.length && <p role="status" className="mt-2 max-w-xl text-small text-ink-3">{looked && !busy ? 'Not ready yet. If you have just installed it, start Crewline again: a program that is already running doesn’t notice new ones.' : 'Crewline also looks by itself when you come back to this page.'}</p>}
      {!ready.length && !demo && <div className="mt-10 max-w-xl border-t pt-4"><h2 className="font-mid">Only want to look around?</h2><p className="mt-1 mb-2 text-ink-2">The demo plays a whole job with made-up agents. It needs no engine and costs nothing.</p><Command text={tryDemo} /></div>}
    </>
  );
}

/** One at a time: a list of ten install commands is a list of nine you don't need. */
function Choose({ engines }: { engines: Engine[] }) {
  const known = engines.filter((e) => e.tier === 'supported'), others = engines.filter((e) => e.tier !== 'supported'), [id, setId] = useState(''), e = engines.find((x) => x.id === id) ?? known[0] ?? others[0];
  if (!e) return null;
  const way = howTo(e.setup.install);
  const pick = (x: Engine) => (
    <label key={x.id} className={cx('inline-flex h-9 items-center rounded-control border px-3.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-link pointer-coarse:h-11', x === e ? 'border-ink bg-raised font-mid shadow-[inset_0_0_0_1px_var(--ink)]' : 'border-line-strong text-ink-2 hover:bg-hover hover:text-ink')}>
      <input type="radio" name="engine" value={x.id} checked={x === e} onChange={() => setId(x.id)} className="sr-only" />{x.label}
    </label>
  );
  return (
    <>
      <fieldset>
        <legend className="mb-2 font-mid">Which one do you want to use?</legend>
        <div className="flex flex-wrap gap-2">{(known.length ? known : others).map(pick)}</div>
        {known.length > 0 && others.length > 0 && <details className="mt-2.5" open={others.includes(e) || undefined}><summary className="w-fit rounded-control text-small text-ink-2 hover:text-ink pointer-coarse:py-3">Others, still experimental <span className="num text-ink-3">{others.length}</span></summary><div className="mt-2 flex flex-wrap gap-2">{others.map(pick)}</div></details>}
      </fieldset>
      <ol className="mt-6 flex max-w-xl flex-col gap-5">
        <Do n={1} title={`Install ${e.label}`}>{way && 'command' in way ? <><p className="mb-2">Run this in a terminal, on the computer where Crewline runs.</p><Command text={way.command} /></> : way ? <p>Its makers explain <Out href={way.page}>how to install it</Out>.</p> : <p>{e.probe?.problems[0]?.message ?? 'Its makers explain how to install it.'}</p>}</Do>
        <Do n={2} title="Sign in">{e.setup.signIn ? <><p className="mb-2">In its own program, with your own plan or key. Crewline never sees either.</p><Command text={e.setup.signIn} /></> : <p>Start it once and follow what it says. Some of these work with <Link href={to.settings('keys')} className={LINK}>a key you give Crewline</Link> instead.</p>}</Do>
        <Do n={3} title="Come back here"><p>As soon as it is found, you go on to choose your project.</p></Do>
      </ol>
      <p className="mt-5 text-small text-ink-3">Do you run models yourself? <Link href={to.crew('model-server')} className={LINK}>Use a model server</Link> instead.</p>
    </>
  );
}
const Do = ({ n, title, children }: { n: number; title: string; children: ReactNode }) => <li className="flex gap-3"><span aria-hidden className="num w-4 shrink-0 text-right text-ink-3">{n}</span><div className="min-w-0 flex-1"><h2 className="font-mid">{title}</h2><div className="mt-0.5 text-ink-2">{children}</div></div></li>;
