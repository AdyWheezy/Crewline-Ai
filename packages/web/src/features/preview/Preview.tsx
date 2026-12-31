import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { setBackend } from '../../lib/api.ts';
import { sample, SAMPLES, type SampleName } from '../../lib/sample.ts';
import { sampleBackend } from '../../lib/sampleServer.ts';
import { app, load, signedOut } from '../../state/store.ts';

const KEY = 'crewline.preview';
const GATES = { setup: 'Nobody owns this server yet', 'setup-team': 'The same, with email and password', password: 'Team sign-in', link: 'Signed out of a solo server' } as const;

/** Fills the app with sample data: /preview?state=busy&to=/jobs. It stays on until /preview?state=off. */
export default function Preview() {
  const [, go] = useLocation();
  const [pick, setPick] = useState(false);
  useEffect(() => {
    const here = location.pathname === '/preview', q = new URLSearchParams(location.search);
    const state = here ? q.get('state') : sessionStorage.getItem(KEY);
    if (!state) { setPick(true); return; }
    if (state === 'off') { sessionStorage.removeItem(KEY); location.replace('/'); return; }
    sessionStorage.setItem(KEY, state);
    if (state in GATES) { signedOut({ next: state === 'setup-team' ? 'setup' : (state as 'setup'), edition: state === 'setup-team' || state === 'password' ? 'team' : 'solo' }); return; }
    setBackend(sampleBackend);
    load(sample(state in SAMPLES ? (state as SampleName) : 'busy'));
    app.setState(state === 'lost' ? { link: 'lost', lostAt: Date.now() - 60_000 } : { link: 'live', lostAt: null });
    if (here) go(q.get('to') ?? '/', { replace: true });
  }, [go]);
  if (!pick) return null;
  const open = (state: string): void => location.assign(`/preview?state=${state}`);
  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-title font-strong">Preview</h1>
      <p className="mt-1 text-ink-2">Sample data, no server. Add <code>&amp;to=/jobs</code> to open a page.</p>
      <ul className="mt-6">
        {Object.entries({ ...SAMPLES, ...GATES }).map(([state, about]) => (
          <li key={state} className="border-t py-2"><Link href={`/preview?state=${state}`} onClick={(e) => { e.preventDefault(); open(state); }} className="text-link underline underline-offset-2">{state}</Link> <span className="text-ink-3">{about}</span></li>
        ))}
      </ul>
    </main>
  );
}
