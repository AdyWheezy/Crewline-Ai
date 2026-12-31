import type { Project } from '@crewline/protocol';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { list } from '../../lib/format.ts';
import { to } from '../../routes.ts';
import { useApp, useAsk } from '../../state/hooks.ts';
import { setPrefs } from '../../state/prefs.ts';
import { crew, engineName } from '../../state/select.ts';
import { app } from '../../state/store.ts';
import { AskBox } from '../ask/AskBox.tsx';
import { isReady } from '../crew/engines.ts';
import { LINK } from '../settings/parts.tsx';
import { Head } from './Head.tsx';

const TRY = ['Add a test for something that has none', 'Fix a typo or an outdated line in the README', 'Remove code that nothing uses any more'];

/** The first job. What an agent can reach is said here, before one runs. */
export function FirstAsk({ project }: { project: Project }) {
  const [, go] = useLocation(), [start, setStart] = useState(''), had = useRef(new Set(Object.keys(app.getState().truth.job)));
  const made = useApp((s) => Object.values(s.truth.job).find((j) => j.projectId === project.id && !had.current.has(j.id) && j.ownerId === s.me?.id)?.id), data = useApp((s) => s.data);
  const reach = useAsk('system.doctor', {}).data?.items.find((i) => i.id === 'isolation'), ready = Object.values(data.engine).some(isReady), team = crew(data);
  const proven = project.checkWith.preset !== 'everything' && project.checks.some((c) => c.required && c.approvedBy);
  // The box below asks in the project that is chosen in the top bar.
  useEffect(() => setPrefs({ projectId: project.id }), [project.id]);
  useEffect(() => { if (made) go(to.job(made)); }, [made, go]);
  return (
    <>
      <Head title="Ask for something small">Say it the way you would to a colleague. {proven ? <>Small, safe work that passes its checks merges by itself, and the rest waits for you. You can <Link href={to.project(project.id, 'asking')} className={LINK}>change that</Link>.</> : 'Nothing merges until you say so.'}</Head>
      {reach && <div className="mb-5 max-w-xl border-l-2 border-line-strong pl-3 text-ink-2"><p className="font-mid text-ink">{reach.detail}</p>{reach.fix && <p>{reach.fix}</p>}</div>}
      <div className="max-w-2xl"><AskBox large start={start} /></div>
      <ul aria-label="Ideas" className="mt-4 flex flex-col items-start gap-1">{TRY.map((t) => <li key={t}><button type="button" onClick={() => setStart(t)} className="rounded-control py-1 text-left text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink pointer-coarse:min-h-11">{t}</button></li>)}</ul>
      <p className="mt-6 max-w-xl text-small text-ink-3">
        {!ready ? <>No engine is ready, so it will wait. <Link href={to.start('engines')} className={LINK}>Get one going</Link>.</>
          : team.length ? <>Your crew: {list(team.slice(0, 4).map((a) => `${a.name} on ${engineName(data, a.engine)}`))}. <Link href={to.crew()} className={LINK}>Change it</Link> at any time.</> : <>Nobody is on the crew yet. <Link href={to.crew('new')} className={LINK}>Add a builder</Link>.</>}
      </p>
    </>
  );
}
