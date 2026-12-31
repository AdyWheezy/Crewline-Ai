import { IconRefresh } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { Button } from '../../ui/Button.tsx';
import { isReady, sortEngines } from '../crew/engines.ts';
import { EngineRow } from '../crew/EngineRow.tsx';
import { Command, LINK } from '../settings/parts.tsx';
import { Head } from './Head.tsx';

/** What can do the work on this computer, and how to get one going when nothing can. */
export function Engines({ onNext }: { onNext: () => void }) {
  const engines = useApp((s) => s.data.engine), demo = useApp((s) => s.demo), { found, missing } = sortEngines(Object.values(engines), demo), ready = found.filter(isReady), [busy, setBusy] = useState(false);
  const known = missing.filter((e) => e.tier === 'supported'), shown = found.length ? found : known.length ? known : missing, rest = missing.filter((e) => !shown.includes(e));
  const again = async (): Promise<void> => { setBusy(true); await Promise.all([...found, ...missing].filter((e) => e.enabled && !isReady(e)).map((e) => act('engine.check', { engine: e.engine }, { quiet: true }))); setBusy(false); };
  return (
    <>
      <Head title={ready.length ? 'Your agents can start' : found.length ? 'One thing is left before agents can work' : 'First, an engine'}>
        {ready.length ? 'Crewline found what it needs. These programs do the work, with your own plan or key.' : found.length ? 'The program is here, but it isn’t ready yet.' : 'Crewline directs coding agents, and an engine is the program that runs them. None was found where Crewline runs. One is enough.'}
      </Head>
      <ul aria-label="Engines" className="border-b">{shown.map((e) => <EngineRow key={e.id} engine={e} brief />)}</ul>
      {rest.length > 0 && <details className="mt-3"><summary className="w-fit rounded-control text-ink-2 hover:text-ink pointer-coarse:py-3">{found.length ? 'Add another one' : 'Others Crewline can use'} <span className="num text-ink-3">{rest.length}</span></summary><ul className="mt-2 border-b">{rest.map((e) => <EngineRow key={e.id} engine={e} brief />)}</ul></details>}
      <p className="mt-3 text-small text-ink-3">You can also use <Link href={to.crew('model-server')} className={LINK}>models on your own computer</Link>.</p>
      <div className="mt-6 flex flex-wrap items-center gap-2">
        {ready.length > 0 ? <Button look="main" onClick={onNext}>Go on</Button> : <><Button look="main" busy={busy} icon={<IconRefresh size={16} />} onClick={() => void again()}>Look again</Button><Button look="quiet" onClick={onNext}>Add a project first</Button></>}
      </div>
      {!ready.length && !demo && <div className="mt-10 max-w-xl border-t pt-4"><h2 className="font-mid">Only want to look around?</h2><p className="mt-1 mb-2 text-ink-2">The demo plays a whole job with made-up agents. It needs no engine and costs nothing.</p><Command text="crewline demo" /></div>}
    </>
  );
}
